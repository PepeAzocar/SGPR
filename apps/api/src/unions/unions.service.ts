import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { dayOfDate } from '../common/utils/date-only.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';
import { workbook } from '../common/utils/xlsx.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { openFile, saveFile, validateFile } from '../medical-leaves/private-storage.js';
import type {
  AffiliationDto, AnnulDto, BenefitRequirementDto, CloseFeeDto, CorrectAffiliationDto, DisaffiliationDto, EligibilityRuleDto,
  RemittanceDto, UnionFeeDto, UnionOrganizationDto, UnionQuery, UpdateUnionOrganizationDto,
} from './dto/unions.dto.js';

type Tx = Prisma.TransactionClient;
const DAY = (s: string) => new Date(`${s}T00:00:00Z`);
const OPEN = '9999-12-31';
const addDays = (s: string, n: number) => dayOfDate(new Date(DAY(s).getTime() + n * 86_400_000));
const dbRule = (err: unknown): never => rethrowAsHttpError(err);
const TYPE_LABEL: Record<string, string> = { SINDICATO: 'Sindicato', ASOCIACION_FUNCIONARIOS: 'Asociación de funcionarios', ASOCIACION_GREMIAL: 'Asociación gremial' };

/** Meses completos y días adicionales de [from, to] (ambos inclusive), por calendario. */
export function monthsAndDays(from: string, to: string) {
  const end = DAY(addDays(to, 1));
  const a = DAY(from);
  let months = (end.getUTCFullYear() - a.getUTCFullYear()) * 12 + end.getUTCMonth() - a.getUTCMonth();
  const shifted = (m: number) => {
    const y = a.getUTCFullYear() + Math.floor((a.getUTCMonth() + m) / 12), mo = (a.getUTCMonth() + m) % 12;
    const last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
    return new Date(Date.UTC(y, mo, Math.min(a.getUTCDate(), last)));
  };
  if (shifted(months) > end) months--;
  const days = Math.round((end.getTime() - shifted(months).getTime()) / 86_400_000);
  return { months, days };
}

/** Antigüedad de afiliación a una fecha: períodos (no anulados) fusionados cuando son contiguos o se traslapan. */
export function seniorityOf(periods: { from: string; to: string }[], date: string) {
  const clipped = periods.filter((p) => p.from <= date).map((p) => ({ from: p.from, to: p.to < date ? p.to : date })).sort((x, y) => x.from.localeCompare(y.from));
  const merged: { from: string; to: string }[] = [];
  for (const p of clipped) {
    const last = merged[merged.length - 1];
    if (last && p.from <= addDays(last.to, 1)) { if (p.to > last.to) last.to = p.to; } else merged.push({ ...p });
  }
  // Acumulada: suma de meses y días de cada período (30 días = 1 mes al normalizar).
  let months = 0, days = 0;
  for (const p of merged) { const m = monthsAndDays(p.from, p.to); months += m.months; days += m.days; }
  months += Math.floor(days / 30); days %= 30;
  const current = merged.length && merged[merged.length - 1].to === date ? merged[merged.length - 1] : null;
  const continuous = current ? monthsAndDays(current.from, current.to) : { months: 0, days: 0 };
  return {
    evaluationDate: date, firstAffiliationDate: merged[0]?.from ?? null, activeAtDate: !!current, continuousSince: current?.from ?? null,
    accumulated: { months, days }, continuous, interruptions: Math.max(merged.length - 1, 0),
    gaps: merged.slice(1).map((p, i) => ({ from: addDays(merged[i].to, 1), to: addDays(p.from, -1) })), periods: merged,
  };
}

/**
 * SG-01 — Sindicatos, gremios y afiliaciones. Organizaciones con concepto de descuento propio y cuotas
 * versionadas; afiliaciones como eventos (afiliación / desafiliación) por contrato, con las reglas legales
 * en la base (exclusiones y triggers ORG_GUARD) y la matriz de elegibilidad configurable en el servicio.
 * Cada cambio emite un evento de integración: la Clase SIN alimenta la Nómina (CT-07S).
 */
@Injectable()
export class UnionsService {
  constructor(private readonly prisma: PrismaService, private readonly outbox: IntegrationOutboxService) {}

  async scope(user: AuthenticatedUser): Promise<string[] | null> {
    if (!user || user.role === 'ADMIN') return null;
    const rows = await this.prisma.userLegalEntityScope.findMany({ where: { userId: user.userId }, select: { legalEntityId: true } });
    return rows.length ? rows.map((r) => r.legalEntityId) : null;
  }
  private async assertScope(user: AuthenticatedUser, legalEntityId: string) {
    const s = await this.scope(user);
    if (s && !s.includes(legalEntityId)) throw new ForbiddenException('No tiene acceso a esta empresa');
  }
  private audit(tx: Tx, entity: string, entityId: string, action: string, user: AuthenticatedUser, detail?: Prisma.InputJsonValue) {
    return tx.unionAudit.create({ data: { entity, entityId, action, detail, performedBy: user?.email ?? null } });
  }
  /** Evento de integración: la afiliación alimenta la Clase SIN (se recalculan solo los períodos abiertos). */
  private emit(tx: Tx, a: { id: string; employeeId: string }, operation: 'CREATE' | 'UPDATE' | 'CANCEL', from: string, to: string | null) {
    return this.outbox.record(tx, {
      aggregateId: a.employeeId, sourceType: 'UNION_AFFILIATION', sourceTable: 'UnionAffiliation', sourceId: a.id, operation,
      effectiveFrom: DAY(from), effectiveTo: to && to < OPEN ? DAY(to) : null, version: new Date().toISOString(),
    });
  }

  // ── Organizaciones ─────────────────────────────────────────────────────
  async organizations(q: UnionQuery, user: AuthenticatedUser) {
    const scope = await this.scope(user);
    return this.prisma.unionOrganization.findMany({
      where: {
        ...(q.organizationType ? { organizationType: q.organizationType } : {}),
        ...(q.status ? { status: q.status as 'ACTIVE' | 'INACTIVE' } : {}),
        ...(q.legalEntityId || scope ? { entities: { some: { legalEntityId: q.legalEntityId ? q.legalEntityId : { in: scope! } } } } : {}),
      },
      include: {
        concept: { select: { id: true, code: true, name: true } }, bank: { select: { id: true, name: true } },
        entities: { include: { legalEntity: { select: { id: true, name: true } } } }, regimes: { include: { laborRegime: { select: { id: true, code: true, name: true } } } },
        fees: { orderBy: [{ feeKind: 'asc' }, { effectiveFrom: 'desc' }] }, _count: { select: { affiliations: true } },
      },
      orderBy: { code: 'asc' },
    });
  }

  async organization(id: string) {
    const o = await this.prisma.unionOrganization.findUnique({
      where: { id },
      include: { concept: true, bank: true, entities: { include: { legalEntity: true } }, regimes: { include: { laborRegime: true } }, fees: { orderBy: { effectiveFrom: 'desc' } } },
    });
    if (!o) throw new NotFoundException('Organización no encontrada');
    const history = await this.prisma.unionAudit.findMany({ where: { entity: { in: ['ORGANIZACION', 'CUOTA'] }, OR: [{ entityId: id }, { entityId: { in: o.fees.map((f) => f.id) } }] }, orderBy: { performedAt: 'desc' } });
    return { ...o, history };
  }

  /**
   * Regímenes admitidos: cada uno debe tener en la matriz una regla vigente que admita el tipo de organización.
   * Devuelve advertencias por reglas aún no validadas jurídicamente.
   */
  private async checkRegimes(tx: Tx, organizationType: string, laborRegimeIds: string[]) {
    if (!laborRegimeIds.length) return [];
    const today = DAY(dayOfDate(new Date()));
    const regimes = await tx.laborRegime.findMany({ where: { id: { in: laborRegimeIds } }, select: { id: true, code: true } });
    if (regimes.length !== new Set(laborRegimeIds).size) throw new BadRequestException('Uno de los regímenes indicados no existe');
    const rules = await tx.unionEligibilityRule.findMany({ where: { laborRegimeId: { in: laborRegimeIds }, organizationType, allowed: true, OR: [{ effectiveTo: null }, { effectiveTo: { gte: today } }] } });
    const missing = regimes.filter((r) => !rules.some((x) => x.laborRegimeId === r.id));
    if (missing.length) throw new BadRequestException(`La matriz de elegibilidad no admite ${TYPE_LABEL[organizationType].toLowerCase()} para el régimen ${missing.map((r) => r.code).join(', ')}: quítelo o registre antes la regla en la matriz`);
    const pending = regimes.filter((r) => !rules.some((x) => x.laborRegimeId === r.id && x.validated));
    return pending.length ? [`Regla de elegibilidad sin validación jurídica para ${pending.map((r) => r.code).join(', ')}`] : [];
  }

  async createOrganization(dto: UnionOrganizationDto, user: AuthenticatedUser) {
    const code = dto.code.trim().toUpperCase();
    return this.prisma.$transaction(async (tx) => {
      const warnings = await this.checkRegimes(tx, dto.organizationType, dto.laborRegimeIds ?? []);
      let conceptId = dto.conceptId;
      if (conceptId) {
        const c = await tx.payrollConcept.findUnique({ where: { id: conceptId }, include: { unionOrganization: { select: { code: true } } } });
        if (!c || c.type !== 'DEDUCTION') throw new BadRequestException('El concepto asociado debe ser un descuento existente');
        if (c.unionOrganization) throw new BadRequestException(`El concepto ${c.code} ya pertenece a la organización ${c.unionOrganization.code}`);
      } else {
        // Concepto propio: identifica la organización en la liquidación y separa sus diferencias en correcciones.
        const conceptCode = `SIN_${code}`.slice(0, 50);
        if (await tx.payrollConcept.findUnique({ where: { code: conceptCode } })) throw new BadRequestException(`Ya existe el concepto ${conceptCode}: indíquelo explícitamente`);
        conceptId = (await tx.payrollConcept.create({
          data: { code: conceptCode, name: `Cuota ${dto.name.trim()}`.slice(0, 190), type: 'DEDUCTION', category: 'OTHER_DEDUCTION', isSystem: false, dataClassCode: 'SIN', description: `Cuota ${TYPE_LABEL[dto.organizationType].toLowerCase()} ${code} (SG-01)`, periodicity: 'MENSUAL' },
        })).id;
      }
      const o = await tx.unionOrganization.create({
        data: {
          code, name: dto.name.trim(), organizationType: dto.organizationType, rut: dto.rut ?? null, effectiveFrom: DAY(dto.effectiveFrom), effectiveTo: dto.effectiveTo ? DAY(dto.effectiveTo) : null,
          conceptId, bankId: dto.bankId || null, bankAccountNumber: dto.bankAccountNumber ?? null, bankAccountHolderRut: dto.bankAccountHolderRut ?? null, notes: dto.notes ?? null,
          createdBy: user?.email ?? null, updatedBy: user?.email ?? null,
          entities: { create: (dto.legalEntityIds ?? []).map((legalEntityId) => ({ legalEntityId })) },
          regimes: { create: (dto.laborRegimeIds ?? []).map((laborRegimeId) => ({ laborRegimeId })) },
        },
      });
      await this.audit(tx, 'ORGANIZACION', o.id, 'CREACION', user, { code, conceptId, laborRegimeIds: dto.laborRegimeIds ?? [], warnings });
      return { ...o, warnings };
    }).catch(dbRule);
  }

  async updateOrganization(id: string, dto: UpdateUnionOrganizationDto, user: AuthenticatedUser) {
    const before = await this.organization(id);
    return this.prisma.$transaction(async (tx) => {
      const data: Prisma.UnionOrganizationUpdateInput = { updatedBy: user?.email ?? null };
      const changes: Record<string, unknown> = {};
      const warnings: string[] = [];
      for (const k of ['name', 'rut', 'status', 'bankAccountNumber', 'bankAccountHolderRut', 'notes'] as const) if (dto[k] !== undefined && dto[k] !== before[k]) { (data as Record<string, unknown>)[k] = dto[k]; changes[k] = { de: before[k], a: dto[k] }; }
      if (dto.bankId !== undefined && (dto.bankId || null) !== before.bankId) { data.bank = dto.bankId ? { connect: { id: dto.bankId } } : { disconnect: true }; changes.bankId = { de: before.bankId, a: dto.bankId || null }; }
      if (dto.effectiveFrom) { data.effectiveFrom = DAY(dto.effectiveFrom); changes.effectiveFrom = dto.effectiveFrom; }
      if (dto.effectiveTo !== undefined) { data.effectiveTo = dto.effectiveTo ? DAY(dto.effectiveTo) : null; changes.effectiveTo = dto.effectiveTo; }
      if (dto.legalEntityIds) {
        const removed = before.entities.map((e) => e.legalEntityId).filter((x) => !dto.legalEntityIds!.includes(x));
        if (removed.length && await tx.unionAffiliation.count({ where: { organizationId: id, legalEntityId: { in: removed }, eventType: 'AFILIACION', status: 'VIGENTE' } }))
          throw new BadRequestException('No puede quitar una empresa con afiliaciones vigentes a esta organización');
        await tx.unionOrganizationEntity.deleteMany({ where: { organizationId: id } });
        await tx.unionOrganizationEntity.createMany({ data: dto.legalEntityIds.map((legalEntityId) => ({ organizationId: id, legalEntityId })) });
        changes.legalEntityIds = dto.legalEntityIds;
      }
      if (dto.laborRegimeIds) {
        const next = [...new Set(dto.laborRegimeIds)], prev = before.regimes.map((r) => r.laborRegimeId);
        const added = next.filter((x) => !prev.includes(x)), removed = prev.filter((x) => !next.includes(x));
        if (added.length || removed.length) {
          warnings.push(...await this.checkRegimes(tx, before.organizationType, next));
          // Las afiliaciones existentes se conservan; el cambio solo rige para nuevas afiliaciones y correcciones.
          const scopeAffected = next.length ? { laborRegimeId: { notIn: next } } : { id: '' };
          const affected = await tx.unionAffiliation.findMany({
            where: { organizationId: id, eventType: 'AFILIACION', status: { not: 'ANULADA' }, ...scopeAffected },
            select: { status: true, effectiveTo: true, laborRegime: { select: { code: true } } },
          });
          const today = dayOfDate(new Date());
          const active = affected.filter((a) => a.status === 'VIGENTE' || dayOfDate(a.effectiveTo) >= today);
          if (active.length) warnings.push(`${active.length} afiliación(es) vigente(s) en régimen no admitido (${[...new Set(active.map((a) => a.laborRegime.code))].join(', ')}): se conservan y siguen descontando hasta su desafiliación`);
          if (affected.length > active.length) warnings.push(`${affected.length - active.length} afiliación(es) histórica(s) en régimen no admitido: se conservan sin cambios`);
          await tx.unionOrganizationRegime.deleteMany({ where: { organizationId: id } });
          if (next.length) await tx.unionOrganizationRegime.createMany({ data: next.map((laborRegimeId) => ({ organizationId: id, laborRegimeId })) });
          const codes = new Map((await tx.laborRegime.findMany({ where: { id: { in: [...added, ...removed] } }, select: { id: true, code: true } })).map((r) => [r.id, r.code]));
          changes.regimenes = { agregados: added.map((x) => codes.get(x)), quitados: removed.map((x) => codes.get(x)) };
        }
      }
      const o = await tx.unionOrganization.update({ where: { id }, data });
      await this.audit(tx, 'ORGANIZACION', id, dto.status && dto.status !== before.status ? (dto.status === 'INACTIVE' ? 'DESACTIVACION' : 'REACTIVACION') : 'MODIFICACION', user, { reason: dto.reason, changes, warnings } as Prisma.InputJsonValue);
      return { ...o, warnings };
    }).catch(dbRule);
  }

  /** Eliminación física solo sin afiliaciones ni descuentos (lo garantiza la base); si no, se desactiva. */
  async deleteOrganization(id: string, user: AuthenticatedUser) {
    const o = await this.organization(id);
    return this.prisma.$transaction(async (tx) => {
      if (await tx.unionFee.count({ where: { organizationId: id } })) throw new BadRequestException('La organización tiene cuotas aprobadas registradas: desactívela');
      await this.audit(tx, 'ORGANIZACION', id, 'ELIMINACION', user, { code: o.code });
      await tx.unionOrganization.delete({ where: { id } });
      return { deleted: true };
    }).catch(dbRule);
  }

  // ── Cuotas aprobadas (versionadas) ─────────────────────────────────────
  /** Afiliaciones (no anuladas) de la organización que intersectan [from, to]: se reintegran a la Clase SIN. */
  private async emitForOrganization(tx: Tx, organizationId: string, from: string, to: string | null) {
    const affs = await tx.unionAffiliation.findMany({
      where: { organizationId, eventType: 'AFILIACION', status: { not: 'ANULADA' }, effectiveTo: { gte: DAY(from) }, ...(to ? { effectiveFrom: { lte: DAY(to) } } : {}) },
      select: { id: true, employeeId: true },
    });
    for (const a of affs) await this.emit(tx, a, 'UPDATE', from, to);
    return affs.length;
  }

  async addFee(organizationId: string, dto: UnionFeeDto, user: AuthenticatedUser) {
    const org = await this.organization(organizationId);
    const kind = dto.feeKind ?? 'ORDINARIA';
    if (dto.feeType === 'PORCENTAJE' && !dto.percentageBase) throw new BadRequestException('Indique la base de cálculo del porcentaje');
    if (dto.effectiveTo && dto.effectiveTo >= OPEN) dto.effectiveTo = undefined; // 31-12-9999 = vigencia abierta
    if (dto.effectiveTo && dto.effectiveTo < dto.effectiveFrom) throw new BadRequestException('La vigencia hasta no puede ser anterior a la vigencia desde');
    if (kind === 'EXTRAORDINARIA' && !dto.effectiveTo) throw new BadRequestException('Una cuota extraordinaria requiere vigencia hasta');
    return this.prisma.$transaction(async (tx) => {
      let closed: string | null = null;
      if (kind === 'ORDINARIA') {
        // La cuota ordinaria vigente (abierta) se cierra el día anterior: su historia se conserva.
        const open = org.fees.find((f) => f.feeKind === 'ORDINARIA' && (!f.effectiveTo || dayOfDate(f.effectiveTo) >= OPEN));
        if (open && dayOfDate(open.effectiveFrom) < dto.effectiveFrom) {
          await tx.unionFee.update({ where: { id: open.id }, data: { effectiveTo: DAY(addDays(dto.effectiveFrom, -1)) } });
          await this.audit(tx, 'CUOTA', open.id, 'CIERRE_VIGENCIA', user, { effectiveTo: addDays(dto.effectiveFrom, -1), reemplazadaDesde: dto.effectiveFrom });
          closed = open.id;
        }
      }
      const fee = await tx.unionFee.create({
        data: {
          organizationId, feeKind: kind, feeType: dto.feeType, value: new Prisma.Decimal(dto.value), percentageBase: dto.feeType === 'PORCENTAJE' ? dto.percentageBase! : null,
          partialMonthRule: dto.partialMonthRule ?? 'PROPORCIONAL', ufValuationDate: dto.ufValuationDate ?? 'FIN_PERIODO',
          effectiveFrom: DAY(dto.effectiveFrom), effectiveTo: dto.effectiveTo ? DAY(dto.effectiveTo) : null, approvalReference: dto.approvalReference, notes: dto.notes ?? null, createdBy: user?.email ?? null,
        },
      });
      await this.audit(tx, 'CUOTA', fee.id, 'REGISTRO', user, { organizationId, ...dto } as Prisma.InputJsonValue);
      const affected = await this.emitForOrganization(tx, organizationId, dto.effectiveFrom, dto.effectiveTo ?? null);
      return { ...fee, closedFeeId: closed, affectedAffiliations: affected };
    }).catch(dbRule);
  }

  async closeFee(feeId: string, dto: CloseFeeDto, user: AuthenticatedUser) {
    const fee = await this.prisma.unionFee.findUnique({ where: { id: feeId } });
    if (!fee) throw new NotFoundException('Cuota no encontrada');
    return this.prisma.$transaction(async (tx) => {
      const f = await tx.unionFee.update({ where: { id: feeId }, data: { effectiveTo: DAY(dto.effectiveTo) } });
      await this.audit(tx, 'CUOTA', feeId, 'CIERRE_VIGENCIA', user, { effectiveTo: dto.effectiveTo });
      await this.emitForOrganization(tx, fee.organizationId, addDays(dto.effectiveTo, 1), null);
      return f;
    }).catch(dbRule);
  }

  // ── Matriz de elegibilidad y requisitos de antigüedad ──────────────────
  eligibilityRules() {
    return this.prisma.unionEligibilityRule.findMany({ include: { laborRegime: { select: { code: true, name: true } }, contractType: { select: { code: true, name: true } } }, orderBy: [{ laborRegimeId: 'asc' }, { organizationType: 'asc' }] });
  }
  async saveEligibilityRule(dto: EligibilityRuleDto, user: AuthenticatedUser, id?: string) {
    const data = {
      laborRegimeId: dto.laborRegimeId, organizationType: dto.organizationType, employerNature: dto.employerNature || null, contractTypeId: dto.contractTypeId || null,
      allowed: dto.allowed ?? true, singleActivePolicy: dto.singleActivePolicy ?? false, legalBasis: dto.legalBasis, validated: dto.validated ?? false,
      effectiveFrom: DAY(dto.effectiveFrom), effectiveTo: dto.effectiveTo ? DAY(dto.effectiveTo) : null, updatedBy: user?.email ?? null,
    };
    return this.prisma.$transaction(async (tx) => {
      const r = id ? await tx.unionEligibilityRule.update({ where: { id }, data }) : await tx.unionEligibilityRule.create({ data });
      await this.audit(tx, 'ELEGIBILIDAD', r.id, id ? 'MODIFICACION' : 'REGISTRO', user, { ...dto } as Prisma.InputJsonValue);
      return r;
    }).catch(dbRule);
  }

  benefitRequirements() {
    return this.prisma.unionBenefitRequirement.findMany({ include: { organization: { select: { code: true, name: true } } }, orderBy: { code: 'asc' } });
  }
  async saveBenefitRequirement(dto: BenefitRequirementDto, user: AuthenticatedUser, id?: string) {
    if (!dto.organizationId === !dto.organizationType) throw new BadRequestException('Indique la organización o el tipo de organización (uno de los dos)');
    const data = {
      code: dto.code.trim().toUpperCase(), name: dto.name, organizationId: dto.organizationId || null, organizationType: dto.organizationType || null, requiredMonths: dto.requiredMonths,
      seniorityMode: dto.seniorityMode, status: dto.status ?? 'ACTIVE', effectiveFrom: DAY(dto.effectiveFrom), effectiveTo: dto.effectiveTo ? DAY(dto.effectiveTo) : null, notes: dto.notes ?? null,
    };
    return this.prisma.$transaction(async (tx) => {
      const r = id ? await tx.unionBenefitRequirement.update({ where: { id }, data }) : await tx.unionBenefitRequirement.create({ data });
      await this.audit(tx, 'REQUISITO', r.id, id ? 'MODIFICACION' : 'REGISTRO', user, { ...dto } as Prisma.InputJsonValue);
      return r;
    }).catch(dbRule);
  }

  // ── Afiliaciones ───────────────────────────────────────────────────────
  private include = {
    employee: { select: { id: true, rut: true, firstName: true, lastName: true, secondLastName: true } },
    legalEntity: { select: { id: true, name: true } }, laborRegime: { select: { id: true, code: true, name: true } },
    contract: { select: { id: true, startDate: true, endDate: true, contractType: { select: { code: true, name: true } } } },
    organization: { select: { id: true, code: true, name: true, organizationType: true } },
  } satisfies Prisma.UnionAffiliationInclude;

  async affiliations(q: UnionQuery, user: AuthenticatedUser) {
    const scope = await this.scope(user);
    return this.prisma.unionAffiliation.findMany({
      where: {
        AND: [scope ? { legalEntityId: { in: scope } } : {}, q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}],
        ...(q.employeeId ? { employeeId: q.employeeId } : {}), ...(q.contractId ? { contractId: q.contractId } : {}),
        ...(q.organizationId ? { organizationId: q.organizationId } : {}), ...(q.organizationType ? { organizationType: q.organizationType } : {}),
        ...(q.laborRegimeId ? { laborRegimeId: q.laborRegimeId } : {}), ...(q.status ? { status: q.status } : {}), ...(q.eventType ? { eventType: q.eventType } : {}),
      },
      include: this.include, orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
    });
  }

  private async affiliationOrFail(id: string, user: AuthenticatedUser) {
    const a = await this.prisma.unionAffiliation.findUnique({ where: { id }, include: { ...this.include, disaffiliations: true } });
    if (!a) throw new NotFoundException('Evento de afiliación no encontrado');
    await this.assertScope(user, a.legalEntityId);
    return a;
  }

  async affiliation(id: string, user: AuthenticatedUser) {
    const a = await this.affiliationOrFail(id, user);
    const history = await this.prisma.unionAudit.findMany({ where: { entity: 'AFILIACION', entityId: { in: [id, ...a.disaffiliations.map((d) => d.id)] } }, orderBy: { performedAt: 'desc' } });
    return { ...a, history };
  }

  /** Validaciones de negocio de la afiliación (las legales de unicidad las garantiza la base). */
  private async validateAffiliation(tx: Tx, contractId: string, organizationId: string, from: string, to: string, ignoreId?: string) {
    const contract = await tx.contract.findUnique({ where: { id: contractId }, include: { legalEntity: { select: { id: true, employerNature: true } }, laborRegime: { select: { id: true, code: true } } } });
    if (!contract) throw new NotFoundException('Contrato no encontrado');
    const org = await tx.unionOrganization.findUnique({ where: { id: organizationId }, include: { entities: true, regimes: true, fees: true } });
    if (!org) throw new NotFoundException('Organización no encontrada');
    if (org.status !== 'ACTIVE') throw new BadRequestException(`La organización ${org.code} está inactiva`);
    if (dayOfDate(org.effectiveFrom) > from || (org.effectiveTo && dayOfDate(org.effectiveTo) < from)) throw new BadRequestException(`La organización ${org.code} no está vigente el ${from}`);
    if (!org.entities.some((e) => e.legalEntityId === contract.legalEntityId)) throw new BadRequestException(`La organización ${org.code} no está habilitada para la empresa del contrato`);
    if (org.regimes.length && !org.regimes.some((r) => r.laborRegimeId === contract.laborRegimeId)) throw new BadRequestException(`La organización ${org.code} no admite el régimen ${contract.laborRegime.code}`);
    if (from < dayOfDate(contract.startDate)) throw new BadRequestException('La afiliación no puede comenzar antes del inicio del contrato');
    if (contract.endDate && from > dayOfDate(contract.endDate)) throw new BadRequestException('La afiliación no puede comenzar después del término del contrato');
    if (to < from) throw new BadRequestException('La vigencia hasta no puede ser anterior a la fecha de afiliación');
    // Matriz: régimen × tipo × naturaleza del empleador × tipo de contrato (la regla más específica prevalece).
    const rules = (await tx.unionEligibilityRule.findMany({
      where: { laborRegimeId: contract.laborRegimeId, organizationType: org.organizationType, effectiveFrom: { lte: DAY(from) }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: DAY(from) } }] },
    })).filter((r) => (!r.employerNature || r.employerNature === contract.legalEntity.employerNature) && (!r.contractTypeId || r.contractTypeId === contract.contractTypeId))
      .sort((a, b) => (Number(!!b.employerNature) + Number(!!b.contractTypeId)) - (Number(!!a.employerNature) + Number(!!a.contractTypeId)));
    const rule = rules[0];
    if (!rule || !rule.allowed) throw new BadRequestException(`La matriz de elegibilidad no admite ${TYPE_LABEL[org.organizationType].toLowerCase()} para el régimen ${contract.laborRegime.code}${contract.legalEntity.employerNature ? ` (empleador ${contract.legalEntity.employerNature})` : ''}`);
    if (rule.singleActivePolicy) {
      const other = await tx.unionAffiliation.findFirst({
        where: { contractId, eventType: 'AFILIACION', status: { not: 'ANULADA' }, effectiveFrom: { lte: DAY(to) }, effectiveTo: { gte: DAY(from) }, ...(ignoreId ? { id: { not: ignoreId } } : {}) },
        include: { organization: { select: { code: true } } },
      });
      if (other) throw new BadRequestException(`Política configurada: una afiliación principal por relación laboral (ya vigente: ${other.organization.code})`);
    }
    return { contract, org, rule, warnings: org.fees.length ? [] : [`La organización ${org.code} no tiene cuota aprobada: no se descontará hasta registrarla`] };
  }

  async affiliate(dto: AffiliationDto, user: AuthenticatedUser) {
    const to = dto.effectiveTo ?? OPEN;
    return this.prisma.$transaction(async (tx) => {
      const { contract, org, rule, warnings } = await this.validateAffiliation(tx, dto.contractId, dto.organizationId, dto.effectiveFrom, to);
      await this.assertScope(user, contract.legalEntityId);
      const a = await tx.unionAffiliation.create({
        data: {
          eventType: 'AFILIACION', employeeId: contract.employeeId, legalEntityId: contract.legalEntityId, contractId: contract.id, laborRegimeId: contract.laborRegimeId,
          organizationId: org.id, organizationType: org.organizationType, effectiveFrom: DAY(dto.effectiveFrom), effectiveTo: DAY(to), status: to < OPEN ? 'FINALIZADA' : 'VIGENTE',
          reason: dto.reason, notes: dto.notes ?? null, createdBy: user?.email ?? null,
        },
      });
      await this.audit(tx, 'AFILIACION', a.id, 'AFILIACION', user, { organization: org.code, contractId: contract.id, effectiveFrom: dto.effectiveFrom, effectiveTo: to, rule: rule.id, ruleValidated: rule.validated });
      await this.emit(tx, a, 'CREATE', dto.effectiveFrom, to);
      return { ...a, warnings: [...warnings, ...(rule.validated ? [] : ['La regla de elegibilidad aplicada no está validada jurídicamente'])] };
    }).catch(dbRule);
  }

  /** Desafiliación: evento nuevo que cierra el período el día anterior a su fecha efectiva. */
  async disaffiliate(id: string, dto: DisaffiliationDto, user: AuthenticatedUser) {
    const a = await this.affiliationOrFail(id, user);
    if (a.eventType !== 'AFILIACION' || a.status !== 'VIGENTE') throw new BadRequestException('Solo se desafilia una afiliación vigente');
    const from = dayOfDate(a.effectiveFrom), oldTo = dayOfDate(a.effectiveTo);
    if (dto.effectiveDate <= from) throw new BadRequestException('La desafiliación debe ser posterior a la fecha de afiliación (si la afiliación no correspondía, anúlela)');
    if (dto.effectiveDate > oldTo) throw new BadRequestException('La fecha de desafiliación es posterior al término de la afiliación');
    return this.prisma.$transaction(async (tx) => {
      // El evento de desafiliación conserva el término previo (se restituye si se anula).
      const d = await tx.unionAffiliation.create({
        data: {
          eventType: 'DESAFILIACION', affiliationId: a.id, employeeId: a.employeeId, legalEntityId: a.legalEntityId, contractId: a.contractId, laborRegimeId: a.laborRegimeId,
          organizationId: a.organizationId, organizationType: a.organizationType, effectiveFrom: DAY(dto.effectiveDate), effectiveTo: DAY(oldTo), status: 'VIGENTE',
          reason: dto.reason, notes: dto.notes ?? null, createdBy: user?.email ?? null,
        },
      });
      await tx.unionAffiliation.update({ where: { id: a.id }, data: { effectiveTo: DAY(addDays(dto.effectiveDate, -1)), status: 'FINALIZADA' } });
      await this.audit(tx, 'AFILIACION', a.id, 'DESAFILIACION', user, { disaffiliationId: d.id, effectiveDate: dto.effectiveDate, previousEffectiveTo: oldTo, reason: dto.reason });
      await this.emit(tx, a, 'UPDATE', dto.effectiveDate, oldTo);
      return d;
    }).catch(dbRule);
  }

  /** Anulación controlada: la afiliación (con sus desafiliaciones) o la desafiliación (restituye la vigencia). */
  async annul(id: string, dto: AnnulDto, user: AuthenticatedUser) {
    const a = await this.affiliationOrFail(id, user);
    if (a.status === 'ANULADA') throw new BadRequestException('El evento ya está anulado');
    return this.prisma.$transaction(async (tx) => {
      if (a.eventType === 'DESAFILIACION') {
        const parent = await tx.unionAffiliation.findUniqueOrThrow({ where: { id: a.affiliationId! } });
        if (parent.status === 'ANULADA') throw new BadRequestException('La afiliación de origen está anulada');
        await tx.unionAffiliation.update({ where: { id }, data: { status: 'ANULADA', annulReason: dto.reason } });
        const to = dayOfDate(a.effectiveTo);
        await tx.unionAffiliation.update({ where: { id: parent.id }, data: { effectiveTo: a.effectiveTo, status: to < OPEN ? 'FINALIZADA' : 'VIGENTE' } });
        await this.audit(tx, 'AFILIACION', parent.id, 'ANULACION_DESAFILIACION', user, { disaffiliationId: id, restoredEffectiveTo: to, reason: dto.reason });
        await this.emit(tx, parent, 'UPDATE', dayOfDate(a.effectiveFrom), to);
      } else {
        for (const d of a.disaffiliations.filter((x) => x.status !== 'ANULADA')) await tx.unionAffiliation.update({ where: { id: d.id }, data: { status: 'ANULADA', annulReason: `Anulación de la afiliación: ${dto.reason}`.slice(0, 300) } });
        await tx.unionAffiliation.update({ where: { id }, data: { status: 'ANULADA', annulReason: dto.reason } });
        await this.emit(tx, a, 'CANCEL', dayOfDate(a.effectiveFrom), dayOfDate(a.effectiveTo));
      }
      await this.audit(tx, 'AFILIACION', id, 'ANULACION', user, { reason: dto.reason });
      return { annulled: true };
    }).catch(dbRule);
  }

  /** Corrección histórica: anula el evento y registra uno nuevo que lo referencia (correctsId), con auditoría. */
  async correct(id: string, dto: CorrectAffiliationDto, user: AuthenticatedUser) {
    const a = await this.affiliationOrFail(id, user);
    if (a.eventType !== 'AFILIACION' || a.status === 'ANULADA') throw new BadRequestException('Solo se corrige una afiliación no anulada');
    const activeDis = a.disaffiliations.find((d) => d.status !== 'ANULADA');
    const from = dto.effectiveFrom ?? dayOfDate(a.effectiveFrom);
    const to = dto.effectiveTo ?? (activeDis ? addDays(dayOfDate(activeDis.effectiveFrom), -1) : dayOfDate(a.effectiveTo));
    const organizationId = dto.organizationId ?? a.organizationId;
    return this.prisma.$transaction(async (tx) => {
      for (const d of a.disaffiliations.filter((x) => x.status !== 'ANULADA')) await tx.unionAffiliation.update({ where: { id: d.id }, data: { status: 'ANULADA', annulReason: `Corrección: ${dto.reason}`.slice(0, 300) } });
      await tx.unionAffiliation.update({ where: { id }, data: { status: 'ANULADA', annulReason: `Corrección: ${dto.reason}`.slice(0, 300) } });
      const { org } = await this.validateAffiliation(tx, a.contractId, organizationId, from, to, id);
      const n = await tx.unionAffiliation.create({
        data: {
          eventType: 'AFILIACION', correctsId: id, employeeId: a.employeeId, legalEntityId: a.legalEntityId, contractId: a.contractId, laborRegimeId: a.laborRegimeId,
          organizationId: org.id, organizationType: org.organizationType, effectiveFrom: DAY(from), effectiveTo: DAY(to), status: to < OPEN ? 'FINALIZADA' : 'VIGENTE',
          reason: dto.reason, notes: a.notes, createdBy: user?.email ?? null, documentName: a.documentName, documentKey: a.documentKey, documentSha256: a.documentSha256,
        },
      });
      // Si la afiliación corregida estaba cerrada por desafiliación, el cierre se traslada a la nueva.
      if (activeDis && to < OPEN) await tx.unionAffiliation.create({
        data: {
          eventType: 'DESAFILIACION', affiliationId: n.id, employeeId: a.employeeId, legalEntityId: a.legalEntityId, contractId: a.contractId, laborRegimeId: a.laborRegimeId,
          organizationId: org.id, organizationType: org.organizationType, effectiveFrom: DAY(addDays(to, 1)), effectiveTo: activeDis.effectiveTo, status: 'VIGENTE',
          reason: activeDis.reason, notes: `Trasladada por corrección de ${id}`, createdBy: user?.email ?? null,
        },
      });
      await this.audit(tx, 'AFILIACION', id, 'CORRECCION', user, { correctedBy: n.id, before: { organizationId: a.organizationId, from: dayOfDate(a.effectiveFrom), to: dayOfDate(a.effectiveTo) }, after: { organizationId, from, to }, reason: dto.reason });
      await this.audit(tx, 'AFILIACION', n.id, 'AFILIACION', user, { corrects: id });
      const minFrom = from < dayOfDate(a.effectiveFrom) ? from : dayOfDate(a.effectiveFrom), oldTo = dayOfDate(a.effectiveTo), maxTo = to > oldTo ? to : oldTo;
      await this.emit(tx, a, 'CANCEL', dayOfDate(a.effectiveFrom), oldTo);
      await this.emit(tx, n, 'CREATE', minFrom, maxTo);
      return n;
    }).catch(dbRule);
  }

  async uploadDocument(id: string, file: { originalname: string; size: number; buffer: Buffer } | undefined, user: AuthenticatedUser) {
    const a = await this.affiliationOrFail(id, user);
    if (a.status === 'ANULADA') throw new BadRequestException('Un evento anulado no se modifica');
    const { sha256 } = validateFile(file);
    const key = saveFile('unions', file!.buffer);
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.unionAffiliation.update({ where: { id }, data: { documentName: file!.originalname.slice(0, 255), documentKey: key, documentSha256: sha256 } });
      await this.audit(tx, 'AFILIACION', id, 'DOCUMENTO', user, { name: file!.originalname, sha256 });
      return r;
    }).catch(dbRule);
  }

  async document(id: string, user: AuthenticatedUser) {
    const a = await this.affiliationOrFail(id, user);
    if (!a.documentKey) throw new NotFoundException('El evento no tiene documento');
    return { name: a.documentName ?? 'documento', stream: openFile(a.documentKey) };
  }

  // ── Antigüedad y carencias ─────────────────────────────────────────────
  async seniority(employeeId: string, date: string | undefined, user: AuthenticatedUser) {
    const at = date ?? dayOfDate(new Date());
    const scope = await this.scope(user);
    const affs = await this.prisma.unionAffiliation.findMany({
      where: { employeeId, eventType: 'AFILIACION', status: { not: 'ANULADA' }, ...(scope ? { legalEntityId: { in: scope } } : {}) },
      include: { organization: { select: { id: true, code: true, name: true, organizationType: true } } },
    });
    const reqs = await this.prisma.unionBenefitRequirement.findMany({ where: { status: 'ACTIVE', effectiveFrom: { lte: DAY(at) }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: DAY(at) } }] } });
    const period = (a: (typeof affs)[number]) => ({ from: dayOfDate(a.effectiveFrom), to: dayOfDate(a.effectiveTo) });
    const orgs = [...new Map(affs.map((a) => [a.organizationId, a.organization])).values()];
    return {
      evaluationDate: at,
      organizations: orgs.map((o) => {
        const s = seniorityOf(affs.filter((a) => a.organizationId === o.id).map(period), at);
        const requirements = reqs.filter((r) => r.organizationId === o.id || (!r.organizationId && r.organizationType === o.organizationType)).map((r) => {
          const basis = r.seniorityMode === 'CONTINUA' ? s.continuous : s.accumulated;
          const complies = basis.months >= r.requiredMonths;
          return { code: r.code, name: r.name, requiredMonths: r.requiredMonths, seniorityMode: r.seniorityMode, months: basis.months, days: basis.days, complies, missingMonths: complies ? 0 : r.requiredMonths - basis.months };
        });
        return { organization: o, ...s, requirements };
      }),
    };
  }

  // ── Remesas ────────────────────────────────────────────────────────────
  async remittances(q: UnionQuery, user: AuthenticatedUser) {
    const scope = await this.scope(user);
    return this.prisma.unionRemittance.findMany({
      where: { AND: [scope ? { legalEntityId: { in: scope } } : {}, q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}], ...(q.organizationId ? { organizationId: q.organizationId } : {}), ...(q.year ? { periodYear: q.year } : {}), ...(q.month ? { periodMonth: q.month } : {}) },
      include: { organization: { select: { code: true, name: true } }, legalEntity: { select: { name: true } } }, orderBy: [{ periodYear: 'desc' }, { periodMonth: 'desc' }],
    });
  }
  async addRemittance(dto: RemittanceDto, user: AuthenticatedUser) {
    await this.assertScope(user, dto.legalEntityId);
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.unionRemittance.create({ data: { ...dto, amount: new Prisma.Decimal(dto.amount), transferDate: DAY(dto.transferDate), notes: dto.notes ?? null, createdBy: user?.email ?? null } });
      await this.audit(tx, 'REMESA', r.id, 'REGISTRO', user, { ...dto } as Prisma.InputJsonValue);
      return r;
    }).catch(dbRule);
  }

  // ── Reportes ───────────────────────────────────────────────────────────
  private name(e: { firstName: string; lastName: string; secondLastName: string | null }) { return [e.firstName, e.lastName, e.secondLastName].filter(Boolean).join(' '); }

  /** Descuentos en Nómina por organización: líneas vigentes (isCurrent) del concepto de cada organización (procesos no anulados; definitive = solo cerrados). */
  private async feeLines(q: UnionQuery, scope: string[] | null, definitive = false) {
    const orgs = await this.prisma.unionOrganization.findMany({ where: { ...(q.organizationId ? { id: q.organizationId } : {}), ...(q.organizationType ? { organizationType: q.organizationType } : {}) }, select: { id: true, code: true, name: true, organizationType: true, conceptId: true } });
    const byConcept = new Map(orgs.map((o) => [o.conceptId, o]));
    const details = await this.prisma.payrollResultDetail.findMany({
      where: {
        conceptId: { in: [...byConcept.keys()] },
        payrollResult: {
          isCurrent: true, ...(q.employeeId ? { employeeId: q.employeeId } : {}),
          payrollPeriod: { ...(q.year ? { year: q.year } : {}), ...(q.month ? { month: q.month } : {}) },
          process: { AND: [scope ? { legalEntityId: { in: scope } } : {}, q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}], status: definitive ? 'CLOSED' : { not: 'CANCELLED' }, ...(q.laborRegimeId ? { laborRegimeId: q.laborRegimeId } : {}) },
        },
        ...(q.contractId ? { contractId: q.contractId } : {}),
      },
      include: { payrollResult: { include: { employee: { select: { rut: true, firstName: true, lastName: true, secondLastName: true } }, payrollPeriod: { select: { year: true, month: true } }, process: { select: { legalEntityId: true, type: true, status: true, correctionNumber: true, legalEntity: { select: { name: true } } } } } } },
    });
    return details.filter((d) => (!q.minAmount || d.amount.gte(q.minAmount)) && (!q.maxAmount || d.amount.lte(q.maxAmount))).map((d) => {
      const o = byConcept.get(d.conceptId)!, r = d.payrollResult;
      return {
        periodo: `${r.payrollPeriod.year}-${String(r.payrollPeriod.month).padStart(2, '0')}`, empresa: r.process?.legalEntity.name ?? '', legalEntityId: r.process?.legalEntityId ?? '', organizacion: o.code, organizationId: o.id, nombreOrganizacion: o.name, tipo: TYPE_LABEL[o.organizationType],
        rut: r.employee.rut, colaborador: this.name(r.employee), proceso: r.process ? `${r.process.type}${r.process.correctionNumber ? ` ${r.process.correctionNumber}` : ''}` : '', estadoProceso: r.process?.status ?? '', concepto: d.conceptCode, monto: Number(d.amount), detalle: d.formula ?? '',
      };
    });
  }

  async report(q: UnionQuery, user: AuthenticatedUser): Promise<{ title: string; rows: Record<string, unknown>[] }> {
    const scope = await this.scope(user);
    const kind = q.report ?? 'AFILIADOS';
    const at = q.date ?? dayOfDate(new Date());
    const base = await this.affiliations({ ...q, status: undefined }, user);
    const row = (a: (typeof base)[number]) => ({
      rut: a.employee.rut, colaborador: this.name(a.employee), empresa: a.legalEntity.name, regimen: a.laborRegime.code, contrato: a.contract.contractType?.code ?? '', contractId: a.contractId,
      organizacion: a.organization.code, nombreOrganizacion: a.organization.name, tipo: TYPE_LABEL[a.organizationType], evento: a.eventType, desde: dayOfDate(a.effectiveFrom), hasta: dayOfDate(a.effectiveTo) === OPEN ? 'Abierta' : dayOfDate(a.effectiveTo), estado: a.status, motivo: a.reason,
    });
    const statusOk = (a: (typeof base)[number]) => !q.status || a.status === q.status;
    if (kind === 'AFILIADOS') return { title: `Afiliados vigentes al ${at}`, rows: base.filter((a) => a.eventType === 'AFILIACION' && a.status !== 'ANULADA' && dayOfDate(a.effectiveFrom) <= at && dayOfDate(a.effectiveTo) >= at).map(row) };
    if (kind === 'HISTORIAL') return { title: 'Historial de afiliaciones', rows: base.filter(statusOk).map(row) };
    if (kind === 'DESAFILIACIONES') {
      const p = q.year ? `${q.year}-${q.month ? String(q.month).padStart(2, '0') : ''}` : '';
      return { title: `Desafiliaciones${p ? ` ${p}` : ''}`, rows: base.filter((a) => a.eventType === 'DESAFILIACION' && a.status !== 'ANULADA' && dayOfDate(a.effectiveFrom).startsWith(p)).map(row) };
    }
    if (kind === 'ANTIGUEDAD') {
      const current = base.filter((a) => a.eventType === 'AFILIACION' && a.status !== 'ANULADA' && dayOfDate(a.effectiveFrom) <= at && dayOfDate(a.effectiveTo) >= at);
      const rows: Record<string, unknown>[] = [];
      for (const employeeId of [...new Set(current.map((a) => a.employeeId))]) {
        const s = await this.seniority(employeeId, at, user);
        for (const o of s.organizations.filter((x) => current.some((a) => a.employeeId === employeeId && a.organizationId === x.organization.id))) {
          const a = current.find((x) => x.employeeId === employeeId && x.organizationId === o.organization.id)!;
          if (q.minMonths !== undefined && o.accumulated.months < q.minMonths) continue;
          if (q.maxMonths !== undefined && o.accumulated.months > q.maxMonths) continue;
          const waiting = o.requirements.length ? o.requirements.every((r) => r.complies) : null;
          if (q.waiting && waiting !== (q.waiting === 'CUMPLE')) continue;
          rows.push({
            rut: a.employee.rut, colaborador: this.name(a.employee), empresa: a.legalEntity.name, organizacion: o.organization.code, primeraAfiliacion: o.firstAffiliationDate,
            acumuladaMeses: o.accumulated.months, acumuladaDias: o.accumulated.days, continuaMeses: o.continuous.months, continuaDias: o.continuous.days, interrupciones: o.interruptions,
            carencias: o.requirements.map((r) => `${r.code}: ${r.complies ? 'cumple' : `faltan ${r.missingMonths} meses`}`).join('; ') || 'Sin requisitos',
          });
        }
      }
      return { title: `Antigüedad y carencias al ${at}`, rows };
    }
    const lines = await this.feeLines(q, scope, kind !== 'CUOTAS');
    if (kind === 'CUOTAS') return { title: 'Cuotas descontadas en Nómina', rows: lines };
    const totals = new Map<string, { periodo: string; empresa: string; legalEntityId: string; organizacion: string; organizationId: string; nombreOrganizacion: string; afiliados: Set<string>; descontado: number }>();
    for (const l of lines) {
      const k = `${l.periodo}|${l.legalEntityId}|${l.organizationId}`;
      const t = totals.get(k) ?? { periodo: l.periodo, empresa: l.empresa, legalEntityId: l.legalEntityId, organizacion: l.organizacion, organizationId: l.organizationId, nombreOrganizacion: l.nombreOrganizacion, afiliados: new Set(), descontado: 0 };
      t.afiliados.add(String(l.rut)); t.descontado += l.monto; totals.set(k, t);
    }
    if (kind === 'TOTALES') return { title: 'Totales por organización (Nómina cerrada)', rows: [...totals.values()].map(({ afiliados, legalEntityId: _l, organizationId: _o, ...t }) => ({ ...t, afiliados: afiliados.size })) };
    // Conciliación: descontado en Nómina vs. remesado a la organización por empresa y período.
    const rem = await this.remittances(q, user);
    for (const r of rem) {
      const k = `${r.periodYear}-${String(r.periodMonth).padStart(2, '0')}|${r.legalEntityId}|${r.organizationId}`;
      if (!totals.has(k)) totals.set(k, { periodo: k.split('|')[0], empresa: r.legalEntity.name, legalEntityId: r.legalEntityId, organizacion: r.organization.code, organizationId: r.organizationId, nombreOrganizacion: r.organization.name, afiliados: new Set(), descontado: 0 });
    }
    return {
      title: 'Conciliación Nómina vs. remesado',
      rows: [...totals.entries()].map(([k, t]) => {
        const remesado = rem.filter((r) => `${r.periodYear}-${String(r.periodMonth).padStart(2, '0')}|${r.legalEntityId}|${r.organizationId}` === k).reduce((s, r) => s + Number(r.amount), 0);
        return { periodo: t.periodo, empresa: t.empresa, organizacion: t.organizacion, nombreOrganizacion: t.nombreOrganizacion, descontado: t.descontado, remesado, diferencia: t.descontado - remesado, estado: t.descontado === remesado ? 'CUADRA' : 'DIFERENCIA' };
      }).sort((a, b) => a.periodo.localeCompare(b.periodo) || a.organizacion.localeCompare(b.organizacion)),
    };
  }

  async exportReport(q: UnionQuery, user: AuthenticatedUser) {
    const r = await this.report(q, user);
    const cols = r.rows.length ? Object.keys(r.rows[0]).filter((c) => !['contractId'].includes(c)) : ['sinDatos'];
    const body = workbook([{ name: r.title, rows: [cols, ...r.rows.map((x) => cols.map((c) => x[c] as string | number | null))] }]);
    return { name: `sindicatos_${(q.report ?? 'AFILIADOS').toLowerCase()}.xlsx`, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body };
  }
}
