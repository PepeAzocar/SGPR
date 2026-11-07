import { GLOBAL_SCOPE } from '../common/security/employer-scope.js';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { LeavesService } from '../leaves/leaves.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { dayOfDate } from '../common/utils/date-only.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { openFile, saveFile, validateFile } from './private-storage.js';
import type { CreateMedicalLeaveDto, DeterminationQuery, ListMedicalLeavesQuery, MedicalLeaveBody, ResolvePayerDto, UpdateMedicalLeaveDto } from './dto/medical-leave.dto.js';
import { PAYER_RULESET, determinePayer, type Determination } from './payer-rules.js';

type Tx = Prisma.TransactionClient;
type Upload = { originalname: string; size: number; buffer: Buffer; mimetype: string };
const MS = 86_400_000;
const inclusiveDays = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / MS) + 1;
const listSelect = {
  id: true, legalEntityId: true, employeeId: true, contractId: true, leaveNumber: true, leaveTypeCode: true, modality: true, issueDate: true, startDate: true, endDate: true, days: true,
  adminStatus: true, financialStatus: true, payerType: true, payerName: true, payerStatus: true, processingInstitutionType: true, remunerationResponsible: true, annulledAt: true, createdAt: true,
  employee: { select: { firstName: true, lastName: true, rut: true } }, legalEntity: { select: { name: true } }, leaveType: { select: { name: true } },
  healthInstitution: { select: { name: true } }, laborRegime: { select: { name: true } }, _count: { select: { documents: { where: { status: 'ACTIVE' } } } },
} satisfies Prisma.MedicalLeaveSelect;
/** Campos auditables (valores previos y nuevos en cada modificación). */
const AUDITED = ['contractId', 'laborRegimeId', 'leaveNumber', 'leaveTypeCode', 'modality', 'issueDate', 'startDate', 'endDate', 'days', 'professionalName', 'professionalProfession', 'professionalIdentification',
  'professionalRegistry', 'healthInstitutionId', 'processingInstitutionType', 'processingInstitutionName', 'payerType', 'payerName', 'remunerationResponsible', 'payerStatus', 'resolutionNumber', 'resolutionDate', 'resolutionNotes', 'observations', 'overlapResolution', 'continuationOfId'] as const;
/** Campos de la determinación de la entidad pagadora (LM-2). */
const PAYER_AUDITED = ['contractId', 'laborRegimeId', 'healthInstitutionId', 'processingInstitutionType', 'processingInstitutionName', 'payerType', 'payerName', 'remunerationResponsible', 'payerStatus'] as const;
/** Naturaleza jurídica del empleador: la informada en la empresa o, si falta, la del perfil APS. */
const APS_NATURE: Record<string, string> = { MUNICIPALITY: 'MUNICIPALIDAD', MUNICIPAL_CORPORATION: 'CORPORACION_MUNICIPAL' };
const employerNature = (le: { employerNature: string | null; apsAdministrativeEntityProfile: { entityType: string } | null }) =>
  le.employerNature ? { employerNature: le.employerNature, employerNatureSource: 'EMPRESA' }
    : APS_NATURE[le.apsAdministrativeEntityProfile?.entityType ?? ''] ? { employerNature: APS_NATURE[le.apsAdministrativeEntityProfile!.entityType], employerNatureSource: 'PERFIL_APS' }
      : { employerNature: null, employerNatureSource: null };
const plain = (v: unknown) => (v instanceof Date ? dayOfDate(v) : v ?? null);
const diff = (keys: readonly string[], prev: object, next: object) => Object.fromEntries(keys.map((k) => [k, { prev: plain((prev as Record<string, unknown>)[k]), next: plain((next as Record<string, unknown>)[k]) }] as const).filter(([, v]) => JSON.stringify(v.prev) !== JSON.stringify(v.next)));

/**
 * LM-1 — Licencias médicas: registro, consulta, edición y anulación lógica con auditoría
 * append-only; documentos de respaldo en almacenamiento privado con acceso auditado;
 * segregación opcional por empresa (UserLegalEntityScope). No toca el módulo de Ausencias.
 * LM-2: institución de salud, tramitadora, pagadora y responsable de remuneraciones se
 * determinan desde los antecedentes de GPR; el operador no los ingresa.
 */
@Injectable()
export class MedicalLeavesService {
  constructor(private readonly prisma: PrismaService, private readonly leaves: LeavesService, private readonly outbox: IntegrationOutboxService) {}

  // ── LM-5: integración con Nómina ─────────────────────────────────────────
  /** Evento de integración: la licencia alimenta la Clase LIC (se recalculan solo los períodos abiertos). */
  emitPayroll(tx: Tx, after: { id: string; employeeId: string; startDate: Date; endDate: Date; updatedAt: Date }, operation: 'CREATE' | 'UPDATE', before?: { startDate: Date; endDate: Date } | null) {
    const from = before && before.startDate < after.startDate ? before.startDate : after.startDate;
    const to = before && before.endDate > after.endDate ? before.endDate : after.endDate;
    return this.outbox.record(tx, { aggregateId: after.employeeId, sourceType: 'MEDICAL_LEAVE', sourceTable: 'MedicalLeave', sourceId: after.id, operation, effectiveFrom: from, effectiveTo: to, version: after.updatedAt });
  }

  /** Liquidaciones definitivas que ya incorporaron la licencia (sus términos no se reescriben). */
  async usedInFinalPayroll(id: string) {
    const rows = await this.prisma.payrollResultDetail.findMany({
      where: { sourceRecordId: id, conceptCode: { startsWith: 'LICENCIA_MEDICA_' }, payrollResult: { status: 'FINAL', isCurrent: true } },
      select: { payrollResult: { select: { payrollPeriod: { select: { year: true, month: true } } } } },
    });
    return [...new Set(rows.map((r) => `${String(r.payrollResult.payrollPeriod.month).padStart(2, '0')}-${r.payrollResult.payrollPeriod.year}`))].sort();
  }

  // ── Alcance por empresa ─────────────────────────────────────────────────
  /** Empresas permitidas (null = todas: solo con el privilegio explícito payroll.scope.global). */
  async scope(user: AuthenticatedUser): Promise<string[] | null> {
    // SEG-CRIT: alcance estricto; todas las empresas solo con el privilegio explícito payroll.scope.global.
    if (!user) return null;
    if ((user.permissions ?? []).includes(GLOBAL_SCOPE)) return null;
    const rows = await this.prisma.userLegalEntityScope.findMany({ where: { userId: user.userId }, select: { legalEntityId: true } });
    return rows.map((r) => r.legalEntityId);
  }
  async assertScope(user: AuthenticatedUser, legalEntityId: string) {
    const s = await this.scope(user);
    if (s && !s.includes(legalEntityId)) throw new ForbiddenException('No tiene acceso a las licencias de esta empresa');
  }

  audit(db: Tx | PrismaService, leaveId: string | null, action: string, user: AuthenticatedUser | null, detail?: unknown, documentId?: string) {
    return db.medicalLeaveAudit.create({ data: { leaveId, action, documentId: documentId ?? null, performedBy: user?.email ?? null, detail: (detail ?? undefined) as Prisma.InputJsonValue | undefined } });
  }

  catalogs() {
    return this.prisma.medicalLeaveType.findMany({ where: { isActive: true }, orderBy: { code: 'asc' } });
  }

  // ── Consulta ────────────────────────────────────────────────────────────
  async list(q: ListMedicalLeavesQuery, user: AuthenticatedUser) {
    const scope = await this.scope(user);
    const page = q.page ?? 1, pageSize = q.pageSize ?? 20;
    const term = q.q?.trim();
    const where: Prisma.MedicalLeaveWhereInput = {
      ...(q.includeAnnulled === 'true' ? {} : { annulledAt: null }),
      ...(scope ? { legalEntityId: { in: scope } } : {}),
      ...(q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}),
      ...(q.employeeId ? { employeeId: q.employeeId } : {}),
      ...(q.healthInstitutionId ? { healthInstitutionId: q.healthInstitutionId } : {}),
      ...(q.payerType ? { payerType: q.payerType } : {}),
      ...(q.processingInstitutionType ? { processingInstitutionType: q.processingInstitutionType } : {}),
      ...(q.payerStatus ? { payerStatus: q.payerStatus } : {}),
      ...(q.adminStatus ? { adminStatus: q.adminStatus } : {}),
      ...(q.financialStatus ? { financialStatus: q.financialStatus } : {}),
      // Período: licencias cuyo reposo se superpone con el rango.
      ...(q.from ? { endDate: { gte: new Date(`${q.from}T00:00:00Z`) } } : {}),
      ...(q.to ? { startDate: { lte: new Date(`${q.to}T00:00:00Z`) } } : {}),
      ...(term ? { OR: [
        { leaveNumber: { contains: term, mode: 'insensitive' } },
        { employee: { rut: { contains: term.replace(/\./g, ''), mode: 'insensitive' } } },
        { employee: { firstName: { contains: term, mode: 'insensitive' } } },
        { employee: { lastName: { contains: term, mode: 'insensitive' } } },
        { payerName: { contains: term, mode: 'insensitive' } },
        { healthInstitution: { name: { contains: term, mode: 'insensitive' } } },
      ] } : {}),
    };
    const [total, items] = await Promise.all([
      this.prisma.medicalLeave.count({ where }),
      this.prisma.medicalLeave.findMany({ where, select: listSelect, orderBy: [{ [q.sort ?? 'startDate']: q.dir ?? 'desc' }, { id: 'asc' }], skip: (page - 1) * pageSize, take: pageSize }),
    ]);
    return { total, page, pageSize, items };
  }

  async get(id: string, user: AuthenticatedUser) {
    const r = await this.prisma.medicalLeave.findUnique({
      where: { id },
      include: {
        employee: { select: { firstName: true, lastName: true, rut: true } }, legalEntity: { select: { name: true } }, contract: { select: { contractNumber: true, startDate: true, endDate: true } },
        laborRegime: { select: { code: true, name: true } }, leaveType: true, healthInstitution: { select: { name: true, type: true } },
        leave: { select: { id: true, status: true, startDate: true, endDate: true, days: true } },
        documents: { select: { id: true, documentType: true, originalName: true, mimeType: true, sizeBytes: true, status: true, replacedById: true, notes: true, uploadedBy: true, uploadedAt: true }, orderBy: { uploadedAt: 'asc' } },
      },
    });
    if (!r) throw new NotFoundException('Licencia médica no encontrada');
    await this.assertScope(user, r.legalEntityId);
    return r;
  }

  async history(employeeId: string, user: AuthenticatedUser) {
    const scope = await this.scope(user);
    return this.prisma.medicalLeave.findMany({ where: { employeeId, ...(scope ? { legalEntityId: { in: scope } } : {}) }, select: listSelect, orderBy: { startDate: 'desc' } });
  }

  auditTrail(id: string) {
    return this.prisma.medicalLeaveAudit.findMany({ where: { leaveId: id }, orderBy: { performedAt: 'asc' } });
  }

  // ── Antecedentes y determinación de la entidad pagadora (LM-2) ──────────
  /**
   * Antecedentes vigentes al inicio del reposo, recuperados de GPR: contrato y régimen,
   * afiliación de salud del colaborador y afiliaciones del empleador (CCAF y Ley 16.744).
   */
  private async antecedents(employeeId: string, start: Date, user: AuthenticatedUser, legalEntityId?: string, contractId?: string) {
    const scope = await this.scope(user);
    if (legalEntityId && scope && !scope.includes(legalEntityId)) throw new ForbiddenException('No tiene acceso a las licencias de esta empresa');
    const contracts = await this.prisma.contract.findMany({
      where: { employeeId, ...(contractId ? { id: contractId } : {}), ...(legalEntityId ? { legalEntityId } : scope ? { legalEntityId: { in: scope } } : {}), startDate: { lte: start }, OR: [{ endDate: null }, { endDate: { gte: start } }] },
      select: {
        id: true, contractNumber: true, startDate: true, endDate: true, legalEntityId: true, weeklyHours: true,
        legalEntity: { select: { name: true, employerNature: true, apsAdministrativeEntityProfile: { select: { entityType: true } } } },
        laborRegime: { select: { id: true, code: true, name: true, engineRegime: true } }, contractType: { select: { code: true, name: true } },
        staffCategory: { select: { name: true } }, position: { select: { title: true } },
      },
      orderBy: { startDate: 'desc' },
    });
    if (contractId && !contracts.length) throw new BadRequestException('El contrato no corresponde al colaborador, no pertenece a la empresa o no está vigente al inicio del reposo');
    if (!contracts.length) throw new BadRequestException(`El colaborador no tiene contrato vigente${legalEntityId ? ' en la empresa' : ''} al inicio del reposo`);
    const contract = contracts.length === 1 ? contracts[0] : null;
    if (!contract) return { contract: null, contracts };
    const covering = { effectiveFrom: { lte: start }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: start } }] };
    const ymStart = start.getUTCFullYear() * 100 + start.getUTCMonth() + 1;
    const [health, ccaf, accident, afp, results] = await Promise.all([
      this.prisma.healthAffiliation.findFirst({ where: { employeeId, status: { in: ['ACTIVE', 'FINISHED'] }, ...covering }, include: { healthInstitution: { select: { id: true, name: true, type: true } } }, orderBy: { effectiveFrom: 'desc' } }),
      this.prisma.legalEntitySocialAffiliation.findFirst({ where: { legalEntityId: contract.legalEntityId, kind: 'CCAF', ...covering }, include: { ccaf: { select: { tradeName: true, legalName: true } } } }),
      this.prisma.legalEntitySocialAffiliation.findFirst({ where: { legalEntityId: contract.legalEntityId, kind: 'LEY_16744', ...covering }, include: { mutuality: { select: { tradeName: true, legalName: true } } } }),
      this.prisma.employeeAfp.findFirst({ where: { employeeId, status: { in: ['ACTIVE', 'FINISHED'] }, ...covering }, include: { afp: { select: { name: true } } }, orderBy: { effectiveFrom: 'desc' } }),
      // Liquidaciones definitivas vigentes del colaborador en la empresa, anteriores al mes de inicio.
      this.prisma.payrollResult.findMany({
        where: { employeeId, isCurrent: true, status: 'FINAL', contract: { legalEntityId: contract.legalEntityId } },
        select: { id: true, resultType: true, totalPensionable: true, totalHealthBase: true, totalTaxable: true, payrollPeriod: { select: { year: true, month: true } } },
      }),
    ]);
    const byPeriod = new Map<number, typeof results>();
    for (const r of results) {
      const ym = r.payrollPeriod.year * 100 + r.payrollPeriod.month;
      if (ym < ymStart) byPeriod.set(ym, [...(byPeriod.get(ym) ?? []), r]);
    }
    const payslips = [...byPeriod.entries()].sort((x, y) => y[0] - x[0]).slice(0, 3).map(([ym, rs]) => ({
      period: `${Math.floor(ym / 100)}-${String(ym % 100).padStart(2, '0')}`, results: rs.length, resultIds: rs.map((r) => r.id),
      pensionable: rs.reduce((a, r) => a + Number(r.totalPensionable), 0), healthBase: rs.reduce((a, r) => a + Number(r.totalHealthBase), 0), taxable: rs.reduce((a, r) => a + Number(r.totalTaxable), 0),
    }));
    return { contract, contracts, health, ccaf, accident, afp, payslips };
  }

  /** Determinación con la instantánea de antecedentes y reglas utilizados (trazabilidad histórica). */
  private async determination(employeeId: string, start: Date, leaveTypeCode: string | undefined, user: AuthenticatedUser, legalEntityId?: string, contractId?: string) {
    const a = await this.antecedents(employeeId, start, user, legalEntityId, contractId);
    const contracts = a.contracts.map((c) => ({ id: c.id, contractNumber: c.contractNumber, legalEntityId: c.legalEntityId, legalEntityName: c.legalEntity.name, laborRegime: c.laborRegime.name, startDate: dayOfDate(c.startDate), endDate: c.endDate ? dayOfDate(c.endDate) : null }));
    if (!a.contract) return { contract: null, contracts, snapshot: null };
    const c = a.contract;
    const span = (r: { effectiveFrom: Date; effectiveTo: Date | null }) => ({ effectiveFrom: dayOfDate(r.effectiveFrom), effectiveTo: r.effectiveTo ? dayOfDate(r.effectiveTo) : null });
    const inputs = {
      startDate: dayOfDate(start), leaveTypeCode: leaveTypeCode ?? null,
      contract: { id: c.id, contractNumber: c.contractNumber, ...span({ effectiveFrom: c.startDate, effectiveTo: c.endDate }) },
      legalEntity: { id: c.legalEntityId, name: c.legalEntity.name, ...employerNature(c.legalEntity) },
      contractType: { code: c.contractType.code, name: c.contractType.name }, staffCategory: c.staffCategory.name,
      regime: { id: c.laborRegime.id, code: c.laborRegime.code, name: c.laborRegime.name, engineRegime: c.laborRegime.engineRegime ?? null },
      health: a.health ? { affiliationId: a.health.id, institutionId: a.health.healthInstitution.id, name: a.health.healthInstitution.name, type: a.health.healthInstitution.type, ...span(a.health) } : null,
      ccaf: a.ccaf ? { affiliationId: a.ccaf.id, status: a.ccaf.status, ccafId: a.ccaf.ccafId, name: a.ccaf.ccaf ? a.ccaf.ccaf.tradeName ?? a.ccaf.ccaf.legalName : null, ...span(a.ccaf) } : null,
      accident: a.accident ? { affiliationId: a.accident.id, status: a.accident.status, mutualityId: a.accident.mutualityId, name: a.accident.mutuality ? a.accident.mutuality.tradeName ?? a.accident.mutuality.legalName : null, ...span(a.accident) } : null,
    };
    const result = leaveTypeCode ? determinePayer({
      leaveTypeCode, regime: inputs.regime, employerNature: inputs.legalEntity.employerNature,
      health: inputs.health ? { id: inputs.health.institutionId, name: inputs.health.name, type: inputs.health.type } : null,
      ccaf: inputs.ccaf ? { status: inputs.ccaf.status as 'AFILIADA' | 'SIN_AFILIACION', id: inputs.ccaf.ccafId, name: inputs.ccaf.name } : null,
      accident: inputs.accident ? { status: inputs.accident.status as 'MUTUAL' | 'ISL' | 'ADMINISTRACION_DELEGADA', id: inputs.accident.mutualityId, name: inputs.accident.name } : null,
    }) : null;
    // Ficha (no interviene en la determinación): antecedentes contractuales, previsionales y últimas tres liquidaciones definitivas.
    const record = {
      contract: { contractNumber: c.contractNumber, position: c.position.title, contractType: c.contractType.name, staffCategory: c.staffCategory.name, weeklyHours: c.weeklyHours, ...span({ effectiveFrom: c.startDate, effectiveTo: c.endDate }) },
      pension: a.afp ? { afp: a.afp.afp.name, fundType: a.afp.fundType ?? null, ...span(a.afp) } : null,
      health: inputs.health ? { name: inputs.health.name, type: inputs.health.type } : null,
      payslips: a.payslips,
    };
    return { contract: c, contracts, snapshot: { ruleset: PAYER_RULESET, computedAt: new Date().toISOString(), inputs, result }, record };
  }

  /** Vista previa para el formulario: antecedentes recuperados y entidad determinada (solo lectura). */
  async preview(q: DeterminationQuery, user: AuthenticatedUser) {
    const start = new Date(`${q.startDate}T00:00:00Z`);
    const d = await this.determination(q.employeeId, start, q.leaveTypeCode, user, q.legalEntityId, q.contractId);
    return { contracts: d.contracts, requiresContractChoice: !d.contract, ...(d.snapshot ? { inputs: d.snapshot.inputs, determination: d.snapshot.result, record: d.record } : {}) };
  }

  private payerFields(snapshot: NonNullable<Awaited<ReturnType<MedicalLeavesService['determination']>>['snapshot']>, record?: unknown) {
    const r = snapshot.result!;
    return {
      contractId: snapshot.inputs.contract.id, laborRegimeId: snapshot.inputs.regime.id, healthInstitutionId: snapshot.inputs.health?.institutionId ?? null,
      processingInstitutionType: r.processing?.type ?? null, processingInstitutionName: r.processing?.name ?? null, payerType: r.payer?.type ?? null, payerName: r.payer?.name ?? null,
      remunerationResponsible: r.remuneration?.type ?? null, payerStatus: r.status, payerRuleset: snapshot.ruleset, payerDetermination: snapshot as unknown as Prisma.InputJsonValue,
      payerResolvedBy: null, payerResolvedAt: null, payerResolutionReason: null,
      ...(record ? { payrollSnapshot: record as Prisma.InputJsonValue } : {}),
    };
  }

  // ── Registro y modificación ─────────────────────────────────────────────
  /** Superposición con otras licencias vigentes del colaborador (requiere resolución administrativa). */
  private async overlaps(employeeId: string, start: Date, end: Date, exceptId?: string) {
    return this.prisma.medicalLeave.findMany({
      where: { employeeId, annulledAt: null, id: exceptId ? { not: exceptId } : undefined, startDate: { lte: end }, endDate: { gte: start } },
      select: { id: true, leaveNumber: true, startDate: true, endDate: true },
    });
  }

  private async validate(d: { employeeId: string; leaveTypeCode: string; startDate: Date; endDate: Date; overlapResolution?: string | null; continuationOfId?: string | null }, exceptId?: string) {
    if (d.endDate < d.startDate) throw new BadRequestException('El término del reposo no puede ser anterior a su inicio');
    const type = await this.prisma.medicalLeaveType.findUnique({ where: { code: d.leaveTypeCode } });
    if (!type?.isActive) throw new BadRequestException('Tipo de licencia inexistente o inactivo');
    // LM-3b: continuación declarada (mismo diagnóstico): contigua, del mismo colaborador y no continuada por otra.
    if (d.continuationOfId) {
      const p = await this.prisma.medicalLeave.findUnique({ where: { id: d.continuationOfId }, select: { id: true, employeeId: true, endDate: true, annulledAt: true, continuedBy: { select: { id: true } } } });
      if (!p || p.employeeId !== d.employeeId || p.annulledAt || p.id === exceptId) throw new BadRequestException('La licencia continuada debe ser otra licencia vigente del mismo colaborador');
      if (p.endDate.getTime() + 86_400_000 !== d.startDate.getTime()) throw new BadRequestException('Una continuación comienza el día siguiente al término de la licencia anterior (sin interrupción)');
      if (p.continuedBy && p.continuedBy.id !== exceptId) throw new ConflictException('La licencia anterior ya tiene una continuación registrada');
    }
    const overlapping = await this.overlaps(d.employeeId, d.startDate, d.endDate, exceptId);
    if (overlapping.length && !d.overlapResolution?.trim()) {
      throw new ConflictException(`El reposo se superpone con la(s) licencia(s) ${overlapping.map((o) => `${o.leaveNumber} [${dayOfDate(o.startDate)} a ${dayOfDate(o.endDate)}]`).join(', ')}: registre la resolución administrativa de la superposición`);
    }
    return inclusiveDays(d.startDate, d.endDate);
  }

  private fields(d: MedicalLeaveBody) {
    const t = (v: string | undefined) => (v === undefined ? undefined : v.trim() || null);
    return {
      leaveNumber: d.leaveNumber?.trim(), leaveTypeCode: d.leaveTypeCode, modality: d.modality, issueDate: d.issueDate, startDate: d.startDate, endDate: d.endDate,
      professionalName: t(d.professionalName), professionalProfession: t(d.professionalProfession), professionalIdentification: t(d.professionalIdentification), professionalRegistry: t(d.professionalRegistry),
      resolutionNumber: t(d.resolutionNumber), resolutionDate: d.resolutionDate, resolutionNotes: t(d.resolutionNotes), observations: t(d.observations), overlapResolution: t(d.overlapResolution),
      continuationOfId: d.continuationOfId === undefined ? undefined : d.continuationOfId || null,
    };
  }

  private determinationSummary(s: { result: Determination | null } | null) {
    const r = s?.result;
    return r ? { status: r.status, rules: r.rules.map((x) => x.code), missing: r.missing, exceptions: r.exceptions } : null;
  }

  async create(dto: CreateMedicalLeaveDto, user: AuthenticatedUser) {
    if (!(await this.prisma.employee.findUnique({ where: { id: dto.employeeId }, select: { id: true } }))) throw new BadRequestException('Colaborador inexistente');
    if (dto.legalEntityId && !(await this.prisma.legalEntity.findUnique({ where: { id: dto.legalEntityId }, select: { id: true } }))) throw new BadRequestException('Empresa inexistente');
    const days = await this.validate(dto);
    const d = await this.determination(dto.employeeId, dto.startDate, dto.leaveTypeCode, user, dto.legalEntityId, dto.contractId);
    if (!d.snapshot) throw new BadRequestException(`El colaborador tiene ${d.contracts.length} contratos vigentes al inicio del reposo: indique el contrato`);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const r = await tx.medicalLeave.create({
          data: { ...this.fields(dto), ...this.payerFields(d.snapshot, d.record), legalEntityId: d.snapshot.inputs.legalEntity.id, employeeId: dto.employeeId, leaveNumber: dto.leaveNumber.trim(), leaveTypeCode: dto.leaveTypeCode, modality: dto.modality,
            issueDate: dto.issueDate, startDate: dto.startDate, endDate: dto.endDate, days, createdBy: user?.email ?? null, updatedBy: user?.email ?? null },
        });
        await this.audit(tx, r.id, 'CREATE', user, { next: Object.fromEntries(AUDITED.map((k) => [k, plain(r[k])])), determination: this.determinationSummary(d.snapshot) });
        await this.emitPayroll(tx, r, 'CREATE');
        return r;
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') throw new ConflictException(`Ya existe una licencia vigente con el número ${dto.leaveNumber}`);
      throw err;
    }
  }

  async update(id: string, dto: UpdateMedicalLeaveDto, user: AuthenticatedUser) {
    const cur = await this.prisma.medicalLeave.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Licencia médica no encontrada');
    await this.assertScope(user, cur.legalEntityId);
    if (cur.annulledAt) throw new BadRequestException('Una licencia anulada no se modifica');
    const f = this.fields(dto);
    const next = { ...cur, ...Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined)) } as typeof cur;
    const structural = next.startDate.getTime() !== cur.startDate.getTime() || next.endDate.getTime() !== cur.endDate.getTime() || next.leaveTypeCode !== cur.leaveTypeCode || (dto.contractId !== undefined && dto.contractId !== cur.contractId);
    if (structural) {
      const used = await this.usedInFinalPayroll(id);
      if (used.length) throw new ConflictException(`La licencia ya fue incorporada en liquidaciones definitivas (${used.join(', ')}): sus fechas, tipo y contrato no se modifican; corrija mediante una nómina de corrección`);
    }
    const days = await this.validate(next, id);
    // Los antecedentes se vuelven a recuperar solo si cambian el inicio, el tipo o el contrato.
    const redetermine = next.startDate.getTime() !== cur.startDate.getTime() || next.leaveTypeCode !== cur.leaveTypeCode || (dto.contractId !== undefined && dto.contractId !== cur.contractId);
    let payer: ReturnType<MedicalLeavesService['payerFields']> | Record<string, never> = {};
    let summary = null;
    if (redetermine) {
      const d = await this.determination(cur.employeeId, next.startDate, next.leaveTypeCode, user, cur.legalEntityId, dto.contractId ?? (next.startDate.getTime() === cur.startDate.getTime() ? cur.contractId ?? undefined : undefined));
      if (!d.snapshot) throw new BadRequestException(`El colaborador tiene ${d.contracts.length} contratos vigentes al inicio del reposo: indique el contrato`);
      const prevInputs = (cur.payerDetermination as { inputs?: unknown } | null)?.inputs;
      if (JSON.stringify(prevInputs) !== JSON.stringify(d.snapshot.inputs)) { payer = this.payerFields(d.snapshot, d.record); summary = this.determinationSummary(d.snapshot); }
    }
    const merged = { ...next, ...payer, days } as typeof cur;
    const changes = Object.fromEntries(AUDITED.map((k) => [k, { prev: plain(cur[k]), next: plain(merged[k]) }]).filter(([, v]) => JSON.stringify((v as { prev: unknown }).prev) !== JSON.stringify((v as { next: unknown }).next)));
    if (!Object.keys(changes).length) return cur;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const r = await tx.medicalLeave.update({ where: { id }, data: { ...f, ...payer, days, updatedBy: user?.email ?? null } });
        if (cur.leaveId && (changes.startDate || changes.endDate)) await this.syncLinkedLeave(tx, cur.leaveId, { startDate: r.startDate, endDate: r.endDate, days: r.days });
        await this.audit(tx, id, 'UPDATE', user, { reason: dto.reason, changes, ...(summary ? { determination: summary } : {}) });
        await this.emitPayroll(tx, r, 'UPDATE', cur);
        return r;
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') throw new ConflictException(`Ya existe una licencia vigente con el número ${dto.leaveNumber}`);
      throw err;
    }
  }

  /** Vuelve a determinar con los antecedentes actuales (p. ej., tras completar un antecedente faltante). */
  async redetermine(id: string, user: AuthenticatedUser) {
    const cur = await this.prisma.medicalLeave.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Licencia médica no encontrada');
    await this.assertScope(user, cur.legalEntityId);
    if (cur.annulledAt) throw new BadRequestException('Una licencia anulada no se modifica');
    const d = await this.determination(cur.employeeId, cur.startDate, cur.leaveTypeCode, user, cur.legalEntityId, cur.contractId ?? undefined);
    if (!d.snapshot) throw new BadRequestException('El contrato registrado ya no está vigente al inicio del reposo');
    const prevInputs = (cur.payerDetermination as { inputs?: unknown } | null)?.inputs;
    if (JSON.stringify(prevInputs) === JSON.stringify(d.snapshot.inputs) && cur.payerStatus !== 'REQUIERE_RESOLUCION') return cur;
    const payer = this.payerFields(d.snapshot, d.record);
    const changes = diff(PAYER_AUDITED, cur, payer);
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.medicalLeave.update({ where: { id }, data: { ...payer, updatedBy: user?.email ?? null } });
      await this.audit(tx, id, 'PAYER_REDETERMINE', user, { changes, determination: this.determinationSummary(d.snapshot) });
      await this.emitPayroll(tx, r, 'UPDATE');
      return r;
    });
  }

  /**
   * Resolución autorizada cuando faltan antecedentes o hay una excepción. Solo completa los
   * componentes no determinados: lo determinado automáticamente no se sustituye.
   */
  async resolvePayer(id: string, dto: ResolvePayerDto, user: AuthenticatedUser) {
    const cur = await this.prisma.medicalLeave.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Licencia médica no encontrada');
    await this.assertScope(user, cur.legalEntityId);
    if (cur.annulledAt) throw new BadRequestException('Una licencia anulada no se modifica');
    if (cur.payerStatus !== 'REQUIERE_RESOLUCION') throw new BadRequestException(cur.payerStatus === 'DETERMINADA' ? 'La entidad pagadora fue determinada automáticamente: no procede resolución manual' : 'La licencia ya tiene una resolución registrada');
    const det = (cur.payerDetermination as { result?: Determination | null } | null)?.result ?? null;
    const pick = (label: string, auto: { type: string; name: string } | null | undefined, type: string | undefined, name: string | undefined) => {
      if (auto) {
        if (type && type !== auto.type) throw new BadRequestException(`${label}: fue determinada automáticamente (${auto.name}) y no se sustituye`);
        return auto;
      }
      return type ? { type, name: name?.trim() || type } : null;
    };
    const processing = pick('Entidad tramitadora', det?.processing, dto.processingInstitutionType, dto.processingInstitutionName);
    const payer = pick('Entidad pagadora', det?.payer, dto.payerType, dto.payerName);
    const remuneration = pick('Responsable de remuneraciones', det?.remuneration, dto.remunerationResponsible, undefined);
    const pending = [!processing && 'entidad tramitadora', !payer && 'entidad pagadora', !remuneration && 'responsable de remuneraciones'].filter(Boolean);
    if (pending.length) throw new BadRequestException(`Complete: ${pending.join(', ')}`);
    const data = {
      processingInstitutionType: processing!.type, processingInstitutionName: processing!.name, payerType: payer!.type, payerName: payer!.name, remunerationResponsible: remuneration!.type,
      payerStatus: 'RESUELTA', payerResolvedBy: user?.email ?? null, payerResolvedAt: new Date(), payerResolutionReason: dto.reason.trim(), updatedBy: user?.email ?? null,
    };
    const changes = diff(PAYER_AUDITED, cur, { ...cur, ...data });
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.medicalLeave.update({ where: { id }, data });
      await this.audit(tx, id, 'PAYER_RESOLVE', user, { reason: dto.reason.trim(), changes, missing: det?.missing ?? [], exceptions: det?.exceptions ?? [] });
      await this.emitPayroll(tx, r, 'UPDATE');
      return r;
    });
  }

  /** Anulación lógica: conserva el registro, sus documentos y su auditoría. */
  async annul(id: string, reason: string, user: AuthenticatedUser) {
    const cur = await this.prisma.medicalLeave.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Licencia médica no encontrada');
    await this.assertScope(user, cur.legalEntityId);
    if (cur.annulledAt) throw new BadRequestException('La licencia ya está anulada');
    const used = await this.usedInFinalPayroll(id);
    if (used.length) throw new ConflictException(`La licencia ya fue incorporada en liquidaciones definitivas (${used.join(', ')}): no se anula; corrija mediante una nómina de corrección`);
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.medicalLeave.update({ where: { id }, data: { adminStatus: 'ANULADA', annulledAt: new Date(), annulledBy: user?.email ?? null, annulReason: reason.trim(), updatedBy: user?.email ?? null } });
      await this.audit(tx, id, 'ANNUL', user, { reason: reason.trim(), prevStatus: cur.adminStatus });
      await this.emitPayroll(tx, r, 'UPDATE');
      if (cur.leaveId) {
        await this.syncLinkedLeave(tx, cur.leaveId, { status: 'REJECTED' });
        await this.audit(tx, id, 'LEAVE_RELEASE', user, { leaveId: cur.leaveId, status: 'REJECTED' });
      }
      return r;
    });
  }

  // ── Vinculación con Ausencias (Leave SICK_LEAVE → clase LIC) ───────────
  private async syncLinkedLeave(tx: Tx, leaveId: string, data: Prisma.LeaveUpdateInput) {
    const before = await tx.leave.findUniqueOrThrow({ where: { id: leaveId } });
    const after = await tx.leave.update({ where: { id: leaveId }, data });
    await this.leaves.emit(tx, after, 'UPDATE', before);
    return after;
  }

  /**
   * Incorpora una licencia AUTORIZADA a Ausencias para que el motor la lea por la clase LIC.
   * Reutiliza una ausencia por licencia con las mismas fechas; si hay otra superpuesta, exige
   * regularizarla (sin duplicar días). No recalcula liquidaciones ni modifica reglas de cálculo.
   */
  async linkLeave(id: string, user: AuthenticatedUser) {
    const cur = await this.prisma.medicalLeave.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Licencia médica no encontrada');
    await this.assertScope(user, cur.legalEntityId);
    if (cur.annulledAt) throw new BadRequestException('Una licencia anulada no se incorpora a Ausencias');
    if (cur.adminStatus !== 'AUTORIZADA') throw new BadRequestException('Solo una licencia AUTORIZADA se incorpora a Ausencias (clase LIC)');
    const same = (l: { startDate: Date; endDate: Date }) => l.startDate.getTime() === cur.startDate.getTime() && l.endDate.getTime() === cur.endDate.getTime();
    return this.prisma.$transaction(async (tx) => {
      if (cur.leaveId) {
        const l = await tx.leave.findUniqueOrThrow({ where: { id: cur.leaveId } });
        if (same(l) && l.days === cur.days && l.status === 'APPROVED') return { mode: 'SIN_CAMBIOS', leaveId: l.id };
        await this.syncLinkedLeave(tx, l.id, { startDate: cur.startDate, endDate: cur.endDate, days: cur.days, status: 'APPROVED' });
        await this.audit(tx, id, 'LEAVE_LINK', user, { mode: 'ACTUALIZADA', leaveId: l.id });
        return { mode: 'ACTUALIZADA', leaveId: l.id };
      }
      const overlapping = await tx.leave.findMany({
        where: { employeeId: cur.employeeId, type: 'SICK_LEAVE', status: { not: 'REJECTED' }, startDate: { lte: cur.endDate }, endDate: { gte: cur.startDate } },
        include: { medicalLeave: { select: { leaveNumber: true } } },
      });
      const reusable = overlapping.filter((l) => !l.medicalLeave && same(l));
      if (overlapping.length > reusable.length || reusable.length > 1) {
        throw new ConflictException(`El reposo se superpone con ausencia(s) por licencia: ${overlapping.map((l) => `${dayOfDate(l.startDate)} a ${dayOfDate(l.endDate)}${l.medicalLeave ? ` (licencia ${l.medicalLeave.leaveNumber})` : ''}`).join(', ')}. Regularícelas en Ausencias antes de incorporar esta licencia`);
      }
      let leave;
      if (reusable.length) {
        const before = reusable[0];
        leave = await tx.leave.update({ where: { id: before.id }, data: { status: 'APPROVED', days: cur.days } });
        await this.leaves.emit(tx, leave, 'UPDATE', before);
      } else {
        leave = await tx.leave.create({ data: { employeeId: cur.employeeId, type: 'SICK_LEAVE', status: 'APPROVED', startDate: cur.startDate, endDate: cur.endDate, days: cur.days, reason: `Licencia médica N° ${cur.leaveNumber}` } });
        await this.leaves.emit(tx, leave, 'CREATE');
      }
      const mode = reusable.length ? 'EXISTENTE' : 'NUEVA';
      await tx.medicalLeave.update({ where: { id }, data: { leaveId: leave.id, updatedBy: user?.email ?? null } });
      await this.audit(tx, id, 'LEAVE_LINK', user, { mode, leaveId: leave.id, startDate: dayOfDate(cur.startDate), endDate: dayOfDate(cur.endDate), days: cur.days });
      return { mode, leaveId: leave.id };
    });
  }

  // ── Documentos ──────────────────────────────────────────────────────────
  async upload(id: string, file: Upload | undefined, documentType: string, notes: string | undefined, user: AuthenticatedUser, replaces?: string) {
    const leave = await this.prisma.medicalLeave.findUnique({ where: { id }, select: { id: true, legalEntityId: true, annulledAt: true } });
    if (!leave) throw new NotFoundException('Licencia médica no encontrada');
    await this.assertScope(user, leave.legalEntityId);
    if (leave.annulledAt) throw new BadRequestException('No se incorporan documentos a una licencia anulada (sus documentos se conservan)');
    const old = replaces ? await this.prisma.medicalLeaveDocument.findUnique({ where: { id: replaces } }) : null;
    if (replaces && (!old || old.leaveId !== id || old.status !== 'ACTIVE')) throw new BadRequestException('El documento a reemplazar no está vigente en esta licencia');
    const { mime, sha256 } = validateFile(file);
    if (await this.prisma.medicalLeaveDocument.findFirst({ where: { leaveId: id, sha256, status: 'ACTIVE' }, select: { id: true } })) throw new ConflictException('El mismo archivo ya está incorporado a la licencia');
    const storageKey = saveFile('medical-leaves', file!.buffer);
    return this.prisma.$transaction(async (tx) => {
      const doc = await tx.medicalLeaveDocument.create({
        data: { leaveId: id, documentType: old?.documentType ?? documentType, originalName: file!.originalname.slice(0, 255), mimeType: mime, sizeBytes: file!.size, sha256, storageKey, notes: notes?.trim() || null, uploadedBy: user?.email ?? null },
        select: { id: true, documentType: true, originalName: true, mimeType: true, sizeBytes: true, status: true, uploadedAt: true },
      });
      if (old) await tx.medicalLeaveDocument.update({ where: { id: old.id }, data: { status: 'REPLACED', replacedById: doc.id } });
      await this.audit(tx, id, old ? 'DOC_REPLACE' : 'DOC_UPLOAD', user, { documentType: doc.documentType, sizeBytes: doc.sizeBytes, sha256, ...(old ? { replaced: old.id } : {}) }, doc.id);
      return doc;
    });
  }

  /** Visualización o descarga autorizada; cada acceso queda auditado. */
  async open(documentId: string, user: AuthenticatedUser, mode: 'VIEW' | 'DOWNLOAD') {
    const doc = await this.prisma.medicalLeaveDocument.findUnique({ where: { id: documentId }, include: { leave: { select: { id: true, legalEntityId: true } } } });
    if (!doc) throw new NotFoundException('Documento no encontrado');
    await this.assertScope(user, doc.leave.legalEntityId);
    const stream = openFile(doc.storageKey);
    await this.audit(this.prisma, doc.leaveId, mode === 'VIEW' ? 'DOC_VIEW' : 'DOC_DOWNLOAD', user, { documentType: doc.documentType }, doc.id);
    return { stream, doc };
  }
}
