import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { recordMaintainerAudit } from '../common/maintainer-audit/maintainer-audit.js';
import { EMPLOYER_LEGAL_CODES, INFORMATIVE_LEGAL_CODES } from '../payroll-run/system-concepts.js';
import { buildJournal, ECONOMIC_CLASSES, OPS_BY_GROUP, groupOf, OPERATIONS, requiredLegs, resolveSide, ruleProblems, type AccountInfo, type ConceptInfo, type DetailIn, type Group, type Issue, type Operation, type ResultIn, type RuleConditions, type RuleInfo, type RuleSide } from './journal-builder.js';

/**
 * CONTAB-01/02 — Plan de Cuentas en Tránsito, asociación contable de conceptos, mapeo financiero por empleador y
 * preasientos. Solo LEE resultados de nómina: no modifica liquidaciones, procesos, conceptos ni fórmulas, y
 * ningún cambio contable provoca recálculo. La auditoría va a la bitácora común (mantenedor_auditoria).
 */
type U = { email: string };
const NATURES = ['DEUDORA', 'ACREEDORA'];
const CLASSES = ['GASTO', 'PASIVO', 'ACTIVO', 'PUENTE'];
const IMPUTATIONS = ['CENTRO_COSTO', 'EMPLEADOR', 'TRABAJADOR'];
const ROLES = ['LIQUIDO_POR_PAGAR', 'COBRO_TRABAJADOR'];
const ROLE_LABEL: Record<string, string> = { LIQUIDO_POR_PAGAR: 'Remuneraciones líquidas por pagar', COBRO_TRABAJADOR: 'Remuneraciones pagadas en exceso por recuperar' };
const ROLE_ECON: Record<string, string> = { LIQUIDO_POR_PAGAR: 'LIQUIDO_POR_PAGAR', COBRO_TRABAJADOR: 'COMPENSACION' };
const STATUSES = ['ACTIVE', 'INACTIVE'];
const JOURNAL_PROCESS_STATUSES = ['CALCULATED', 'APPROVED', 'CLOSED'];

export interface TransitAccountDto { code?: string; name?: string; description?: string | null; nature?: string; accountClass?: string; imputation?: string; economicClass?: string; systemRole?: string | null; validFrom?: string; validTo?: string | null; status?: string; reason?: string }
export interface FinancialAccountDto { legalEntityId?: string; code?: string; name?: string; description?: string | null; validFrom?: string; validTo?: string | null; status?: string; reason?: string }
export interface MappingDto { legalEntityId?: string; transitAccountId?: string; financialAccountId?: string; costCenterId?: string | null; laborRegimeId?: string | null; validFrom?: string; validTo?: string | null; status?: string; notes?: string | null; reason?: string }
export interface ConceptRuleDto { conceptId?: string; transitAccountId?: string; counterpartAccountId?: string | null; side?: string; operationType?: string; amountRule?: string; amountPercent?: number | string; priority?: number; conditions?: unknown; replacesRuleId?: string | null; validFrom?: string; validTo?: string | null; status?: string; notes?: string | null; reason?: string }

function day(v: string | null | undefined, field: string, required = false): Date | null {
  if (v === undefined || v === null || v === '') { if (required) throw new BadRequestException(`${field}: fecha obligatoria (AAAA-MM-DD)`); return null; }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new BadRequestException(`${field}: formato de fecha AAAA-MM-DD`);
  const d = new Date(`${v}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw new BadRequestException(`${field}: fecha inválida`);
  return d;
}
const iso = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
/** La vigencia de la cuenta cubre la del registro (sin término = 9999-12-31). */
const MAX_DAY = new Date('9999-12-31T00:00:00.000Z');
const covers = (a: { validFrom: Date; validTo: Date | null }, from: Date, to: Date | null) => a.validFrom <= from && (a.validTo === null || a.validTo >= (to ?? MAX_DAY));
const vigenteAt = (a: { validFrom: Date; validTo: Date | null; status: string }, on: Date) => a.status === 'ACTIVE' && a.validFrom <= on && (a.validTo === null || a.validTo >= on);
const prevDay = (d: Date) => new Date(d.getTime() - 86_400_000);
const oneOf = (v: string | undefined, list: string[], field: string) => { if (v !== undefined && !list.includes(v)) throw new BadRequestException(`${field}: valor no admitido (${list.join(', ')})`); };
const text = (v: string | null | undefined, max: number, field: string, required = false) => {
  const t = v?.trim() ?? '';
  if (required && !t) throw new BadRequestException(`${field}: obligatorio`);
  if (t.length > max) throw new BadRequestException(`${field}: máximo ${max} caracteres`);
  return t || null;
};

/** Traduce los rechazos de los disparadores contab_* (escritos para el usuario) a 409. */
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) {
    const m = String((e as Error)?.message ?? '');
    const hit = /CONTAB: ([^\n"`]+)/.exec(m);
    if (hit) throw new ConflictException(hit[1].trim());
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('Ya existe un registro con el mismo código');
    throw e;
  }
}

@Injectable()
export class PayrollAccountingService {
  constructor(private readonly prisma: PrismaService, private readonly scope: EmployerScopeService) {}

  // ── Conceptos: cuáles son contabilizables y cuáles exigen contrapartida ──────────────────────
  private static accountable(c: { code: string; isLibraryModel: boolean }) { return !c.isLibraryModel && !INFORMATIVE_LEGAL_CODES.has(c.code); }
  private static employer(c: { code: string; isEmployerContribution: boolean }) { return c.isEmployerContribution || EMPLOYER_LEGAL_CODES.has(c.code); }

  // ── 1. Cuentas en tránsito ────────────────────────────────────────────────────────────────
  async listTransit(q: { q?: string; status?: string; on?: string; accountClass?: string }) {
    const on = day(q.on, 'Vigente al');
    const rows = await this.prisma.transitAccount.findMany({
      where: {
        ...(q.status && STATUSES.includes(q.status) ? { status: q.status } : {}),
        ...(q.accountClass ? { accountClass: q.accountClass } : {}),
        ...(on ? { validFrom: { lte: on } } : {}),
        // AND explícito: el texto y la vigencia son condiciones independientes (dos OR en el mismo objeto se pisan).
        AND: [
          ...(q.q?.trim() ? [{ OR: [{ code: { contains: q.q.trim(), mode: 'insensitive' as const } }, { name: { contains: q.q.trim(), mode: 'insensitive' as const } }, { description: { contains: q.q.trim(), mode: 'insensitive' as const } }] }] : []),
          ...(on ? [{ OR: [{ validTo: null }, { validTo: { gte: on } }] }] : []),
        ],
      },
      orderBy: { code: 'asc' },
    });
    const ids = rows.map((r) => r.id);
    const [rules, maps] = await Promise.all([
      this.prisma.payrollConceptAccountRule.findMany({ where: { status: 'ACTIVE', OR: [{ transitAccountId: { in: ids } }, { counterpartAccountId: { in: ids } }] }, select: { transitAccountId: true, counterpartAccountId: true, conceptId: true, validTo: true } }),
      this.prisma.transitAccountMapping.findMany({ where: { status: 'ACTIVE', transitAccountId: { in: ids }, ...(await this.scope.where('legalEntityId')) }, select: { transitAccountId: true, legalEntityId: true } }),
    ]);
    const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z');
    return rows.map((r) => ({
      ...r, validFrom: iso(r.validFrom), validTo: iso(r.validTo),
      conceptCount: new Set(rules.filter((x) => (x.transitAccountId === r.id || x.counterpartAccountId === r.id) && (!x.validTo || x.validTo >= today)).map((x) => x.conceptId)).size,
      mappedEntities: [...new Set(maps.filter((m) => m.transitAccountId === r.id).map((m) => m.legalEntityId))],
    }));
  }

  private async assertTransitShape(dto: TransitAccountDto) {
    oneOf(dto.nature, NATURES, 'Naturaleza'); oneOf(dto.accountClass, CLASSES, 'Tipo de cuenta'); oneOf(dto.imputation, IMPUTATIONS, 'Imputación'); oneOf(dto.status, STATUSES, 'Estado');
    if (dto.systemRole !== undefined && dto.systemRole !== null && dto.systemRole !== '') oneOf(dto.systemRole, ROLES, 'Rol de sistema');
    oneOf(dto.economicClass, ECONOMIC_CLASSES, 'Clasificación económica');
  }

  /** La clasificación económica es coherente con el tipo de cuenta y con su rol de sistema. */
  private static assertEconomic(accountClass: string, economicClass: string | null, systemRole: string | null) {
    if (!economicClass) throw new BadRequestException('Indique la clasificación económica de la cuenta');
    const byClass: Record<string, string[]> = { GASTO: ['REMUNERACION', 'INDEMNIZACION', 'AJUSTE', 'APORTE_PATRONAL'], PASIVO: ['OBLIGACION_PREVISIONAL', 'OBLIGACION_TRIBUTARIA', 'OBLIGACION_TERCEROS', 'RETENCION_JUDICIAL', 'LIQUIDO_POR_PAGAR'], ACTIVO: ['ANTICIPO', 'COMPENSACION'], PUENTE: [...ECONOMIC_CLASSES] };
    if (!byClass[accountClass]?.includes(economicClass)) throw new BadRequestException(`Una cuenta de ${accountClass.toLowerCase()} no admite la clasificación ${economicClass} (admite ${byClass[accountClass]?.join(', ')})`);
    if (systemRole && ROLE_ECON[systemRole] !== economicClass) throw new BadRequestException(`El rol «${ROLE_LABEL[systemRole]}» exige la clasificación ${ROLE_ECON[systemRole]}`);
  }

  async createTransit(dto: TransitAccountDto, u: U) {
    const code = (dto.code ?? '').trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9._-]{1,29}$/.test(code)) throw new BadRequestException('Código: 2 a 30 caracteres (letras, números, punto, guion o guion bajo), sin espacios');
    const name = text(dto.name, 150, 'Denominación', true)!;
    const description = text(dto.description, 500, 'Descripción');
    if (!dto.nature || !dto.accountClass || !dto.imputation) throw new BadRequestException('Indique naturaleza contable, tipo de cuenta e imputación');
    await this.assertTransitShape(dto);
    const validFrom = day(dto.validFrom, 'Vigente desde', true)!;
    const validTo = day(dto.validTo, 'Vigente hasta');
    if (validTo && validTo < validFrom) throw new BadRequestException('La vigencia termina antes de comenzar');
    const systemRole = dto.systemRole || null;
    if (systemRole === 'LIQUIDO_POR_PAGAR' && dto.accountClass !== 'PASIVO' && dto.accountClass !== 'PUENTE') throw new BadRequestException('La cuenta de remuneraciones líquidas por pagar debe ser de pasivo o puente');
    if (systemRole === 'COBRO_TRABAJADOR' && dto.accountClass !== 'ACTIVO') throw new BadRequestException('La cuenta de remuneraciones pagadas en exceso por recuperar debe ser de activo');
    PayrollAccountingService.assertEconomic(dto.accountClass, dto.economicClass ?? null, systemRole);
    if (await this.prisma.transitAccount.findUnique({ where: { code } })) throw new ConflictException(`Ya existe la cuenta en tránsito ${code}`);
    const sameName = await this.prisma.transitAccount.findFirst({ where: { name: { equals: name, mode: 'insensitive' }, status: 'ACTIVE' } });
    if (sameName) throw new ConflictException(`Ya existe una cuenta activa con la denominación «${name}» (${sameName.code})`);
    if (systemRole && (await this.prisma.transitAccount.findFirst({ where: { systemRole, status: 'ACTIVE' } }))) throw new ConflictException(`Ya existe una cuenta activa con el rol «${ROLE_LABEL[systemRole]}»`);
    return guarded(() => this.prisma.$transaction(async (tx) => {
      const row = await tx.transitAccount.create({ data: { code, name, description, nature: dto.nature!, accountClass: dto.accountClass!, imputation: dto.imputation!, economicClass: dto.economicClass!, systemRole, validFrom, validTo, status: dto.status ?? 'ACTIVE', createdBy: u.email, updatedBy: u.email } });
      await recordMaintainerAudit(tx, { entity: 'TransitAccount', entityId: row.id, action: 'CREACION', after: row, reason: dto.reason ?? null, performedBy: u.email });
      return row;
    }));
  }

  private async transitUsage(id: string) {
    const [rules, maps, lines] = await Promise.all([
      this.prisma.payrollConceptAccountRule.count({ where: { OR: [{ transitAccountId: id }, { counterpartAccountId: id }] } }),
      this.prisma.transitAccountMapping.count({ where: { transitAccountId: id } }),
      this.prisma.payrollJournalDraftLine.count({ where: { transitAccountId: id } }),
    ]);
    return { rules, maps, lines, any: rules + maps + lines > 0 };
  }

  async updateTransit(id: string, dto: TransitAccountDto, u: U) {
    const cur = await this.prisma.transitAccount.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Cuenta en tránsito no encontrada');
    if (dto.code !== undefined && dto.code.trim().toUpperCase() !== cur.code) throw new BadRequestException('El código de una cuenta en tránsito no se modifica');
    await this.assertTransitShape(dto);
    const usage = await this.transitUsage(id);
    const structural = (['nature', 'accountClass', 'imputation'] as const).filter((k) => dto[k] !== undefined && dto[k] !== cur[k]);
    if (cur.economicClass && dto.economicClass !== undefined && dto.economicClass !== cur.economicClass) structural.push('economicClass' as never);
    if (structural.length && usage.any) throw new ConflictException(`La cuenta ${cur.code} ya tiene asociaciones, mapeos o preasientos: su naturaleza, tipo, imputación y clasificación económica no se modifican retroactivamente. Desactívela y cree una cuenta nueva`);
    const validFrom = dto.validFrom !== undefined ? day(dto.validFrom, 'Vigente desde', true)! : cur.validFrom;
    if (validFrom.getTime() !== cur.validFrom.getTime() && usage.any) throw new ConflictException('El inicio de vigencia de una cuenta con referencias no se modifica');
    const validTo = dto.validTo !== undefined ? day(dto.validTo, 'Vigente hasta') : cur.validTo;
    if (validTo && validTo < validFrom) throw new BadRequestException('La vigencia termina antes de comenzar');
    const status = dto.status ?? cur.status;
    const systemRole = dto.systemRole !== undefined ? dto.systemRole || null : cur.systemRole;
    const accountClass = dto.accountClass ?? cur.accountClass;
    if (systemRole === 'LIQUIDO_POR_PAGAR' && accountClass !== 'PASIVO' && accountClass !== 'PUENTE') throw new BadRequestException('La cuenta de remuneraciones líquidas por pagar debe ser de pasivo o puente');
    if (systemRole && status === 'ACTIVE' && (await this.prisma.transitAccount.findFirst({ where: { systemRole, status: 'ACTIVE', id: { not: id } } }))) throw new ConflictException(`Ya existe otra cuenta activa con el rol «${ROLE_LABEL[systemRole]}»`);
    const economicClass = dto.economicClass ?? cur.economicClass;
    PayrollAccountingService.assertEconomic(accountClass, economicClass, systemRole);
    // Desactivar o acortar la vigencia no puede dejar huérfanas las asociaciones o mapeos activos que la usan.
    if (status === 'INACTIVE' || (validTo && (!cur.validTo || validTo < cur.validTo))) {
      const limit = status === 'INACTIVE' ? null : validTo;
      const blocking = await this.prisma.payrollConceptAccountRule.findMany({ where: { status: 'ACTIVE', AND: [{ OR: [{ transitAccountId: id }, { counterpartAccountId: id }] }, ...(limit ? [{ OR: [{ validTo: null }, { validTo: { gt: limit } }] }] : [])] }, select: { conceptId: true } });
      const maps = await this.prisma.transitAccountMapping.count({ where: { status: 'ACTIVE', transitAccountId: id, ...(limit ? { OR: [{ validTo: null }, { validTo: { gt: limit } }] } : {}) } });
      if (blocking.length || maps) {
        const codes = (await this.prisma.payrollConcept.findMany({ where: { id: { in: blocking.map((b) => b.conceptId) } }, select: { code: true } })).map((c) => c.code);
        throw new ConflictException(`La cuenta ${cur.code} está en uso${codes.length ? ` por los conceptos ${codes.join(', ')}` : ''}${maps ? ` y por ${maps} mapeo(s) financiero(s)` : ''}: cierre esas asociaciones antes de ${status === 'INACTIVE' ? 'desactivarla' : 'acortar su vigencia'}`);
      }
    }
    const data = {
      name: dto.name !== undefined ? text(dto.name, 150, 'Denominación', true)! : cur.name,
      description: dto.description !== undefined ? text(dto.description, 500, 'Descripción') : cur.description,
      nature: dto.nature ?? cur.nature, accountClass, imputation: dto.imputation ?? cur.imputation, economicClass,
      systemRole, validFrom, validTo, status, updatedBy: u.email,
    };
    return guarded(() => this.prisma.$transaction(async (tx) => {
      const row = await tx.transitAccount.update({ where: { id }, data });
      const action = cur.status === 'ACTIVE' && row.status === 'INACTIVE' ? 'DESACTIVACION' : cur.status === 'INACTIVE' && row.status === 'ACTIVE' ? 'REACTIVACION' : 'MODIFICACION';
      await recordMaintainerAudit(tx, { entity: 'TransitAccount', entityId: id, action, before: cur, after: row, reason: dto.reason ?? null, performedBy: u.email });
      return row;
    }));
  }

  async transitDetail(id: string) {
    const row = await this.prisma.transitAccount.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Cuenta en tránsito no encontrada');
    const rules = await this.prisma.payrollConceptAccountRule.findMany({ where: { OR: [{ transitAccountId: id }, { counterpartAccountId: id }] }, orderBy: [{ conceptId: 'asc' }, { validFrom: 'desc' }] });
    const concepts = await this.prisma.payrollConcept.findMany({ where: { id: { in: rules.map((r) => r.conceptId) } }, select: { id: true, code: true, name: true } });
    const maps = await this.prisma.transitAccountMapping.findMany({ where: { transitAccountId: id, ...(await this.scope.where('legalEntityId')) }, orderBy: [{ legalEntityId: 'asc' }, { validFrom: 'desc' }] });
    return { ...row, validFrom: iso(row.validFrom), validTo: iso(row.validTo), usage: await this.transitUsage(id),
      concepts: rules.map((r) => ({ ...r, validFrom: iso(r.validFrom), validTo: iso(r.validTo), role: r.transitAccountId === id ? 'CUENTA' : 'CONTRAPARTIDA', concept: concepts.find((c) => c.id === r.conceptId) ?? null })),
      mappings: await this.decorateMappings(maps) };
  }

  // ── 2. Cuentas financieras (registro mínimo por empleador) ─────────────────────────────────
  async listFinancial(q: { legalEntityId?: string; status?: string; q?: string }) {
    if (q.legalEntityId) await this.scope.assert([q.legalEntityId]);
    const rows = await this.prisma.financialAccount.findMany({
      where: { ...(q.legalEntityId ? { legalEntityId: q.legalEntityId } : await this.scope.where('legalEntityId')), ...(q.status ? { status: q.status } : {}),
        ...(q.q?.trim() ? { OR: [{ code: { contains: q.q.trim(), mode: 'insensitive' } }, { name: { contains: q.q.trim(), mode: 'insensitive' } }] } : {}) },
      orderBy: [{ legalEntityId: 'asc' }, { code: 'asc' }],
    });
    return rows.map((r) => ({ ...r, validFrom: iso(r.validFrom), validTo: iso(r.validTo) }));
  }

  async createFinancial(dto: FinancialAccountDto, u: U) {
    if (!dto.legalEntityId) throw new BadRequestException('Indique el empleador');
    await this.scope.assert([dto.legalEntityId]);
    if (!(await this.prisma.legalEntity.findUnique({ where: { id: dto.legalEntityId } }))) throw new BadRequestException('Empleador inexistente');
    const code = text(dto.code, 40, 'Código', true)!.toUpperCase();
    if (/\s/.test(code)) throw new BadRequestException('Código: sin espacios');
    const name = text(dto.name, 150, 'Denominación', true)!;
    const validFrom = day(dto.validFrom, 'Vigente desde', true)!; const validTo = day(dto.validTo, 'Vigente hasta');
    if (validTo && validTo < validFrom) throw new BadRequestException('La vigencia termina antes de comenzar');
    oneOf(dto.status, STATUSES, 'Estado');
    if (await this.prisma.financialAccount.findFirst({ where: { legalEntityId: dto.legalEntityId, code } })) throw new ConflictException(`El empleador ya tiene la cuenta financiera ${code}`);
    return guarded(() => this.prisma.$transaction(async (tx) => {
      const row = await tx.financialAccount.create({ data: { legalEntityId: dto.legalEntityId!, code, name, description: text(dto.description, 500, 'Descripción'), validFrom, validTo, status: dto.status ?? 'ACTIVE', createdBy: u.email, updatedBy: u.email } });
      await recordMaintainerAudit(tx, { entity: 'FinancialAccount', entityId: row.id, action: 'CREACION', after: row, reason: dto.reason ?? null, performedBy: u.email });
      return row;
    }));
  }

  async updateFinancial(id: string, dto: FinancialAccountDto, u: U) {
    const cur = await this.prisma.financialAccount.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Cuenta financiera no encontrada');
    await this.scope.assert([cur.legalEntityId]);
    if ((dto.code !== undefined && dto.code.trim().toUpperCase() !== cur.code) || (dto.legalEntityId !== undefined && dto.legalEntityId !== cur.legalEntityId)) throw new BadRequestException('El código y el empleador de una cuenta financiera no se modifican');
    oneOf(dto.status, STATUSES, 'Estado');
    const validFrom = dto.validFrom !== undefined ? day(dto.validFrom, 'Vigente desde', true)! : cur.validFrom;
    const validTo = dto.validTo !== undefined ? day(dto.validTo, 'Vigente hasta') : cur.validTo;
    if (validTo && validTo < validFrom) throw new BadRequestException('La vigencia termina antes de comenzar');
    const status = dto.status ?? cur.status;
    if (status === 'INACTIVE' && cur.status === 'ACTIVE') {
      const n = await this.prisma.transitAccountMapping.count({ where: { financialAccountId: id, status: 'ACTIVE' } });
      if (n) throw new ConflictException(`La cuenta financiera ${cur.code} tiene ${n} mapeo(s) activo(s): ciérrelos antes de desactivarla`);
    }
    return guarded(() => this.prisma.$transaction(async (tx) => {
      const row = await tx.financialAccount.update({ where: { id }, data: { name: dto.name !== undefined ? text(dto.name, 150, 'Denominación', true)! : cur.name, description: dto.description !== undefined ? text(dto.description, 500, 'Descripción') : cur.description, validFrom, validTo, status, updatedBy: u.email } });
      await recordMaintainerAudit(tx, { entity: 'FinancialAccount', entityId: id, action: cur.status !== row.status ? (row.status === 'INACTIVE' ? 'DESACTIVACION' : 'REACTIVACION') : 'MODIFICACION', before: cur, after: row, reason: dto.reason ?? null, performedBy: u.email });
      return row;
    }));
  }

  // ── 3. Mapeo cuenta en tránsito → cuenta financiera por empleador ──────────────────────────
  private async decorateMappings(rows: Array<Awaited<ReturnType<PrismaService['transitAccountMapping']['findMany']>>[number]>) {
    const [fins, tas, ccs, regs, les] = await Promise.all([
      this.prisma.financialAccount.findMany({ where: { id: { in: rows.map((r) => r.financialAccountId) } }, select: { id: true, code: true, name: true, status: true } }),
      this.prisma.transitAccount.findMany({ where: { id: { in: rows.map((r) => r.transitAccountId) } }, select: { id: true, code: true, name: true } }),
      this.prisma.costCenter.findMany({ where: { id: { in: rows.map((r) => r.costCenterId).filter((x): x is string => !!x) } }, select: { id: true, code: true, name: true } }),
      this.prisma.laborRegime.findMany({ where: { id: { in: rows.map((r) => r.laborRegimeId).filter((x): x is string => !!x) } }, select: { id: true, code: true, name: true } }),
      this.prisma.legalEntity.findMany({ where: { id: { in: rows.map((r) => r.legalEntityId) } }, select: { id: true, code: true, name: true } }),
    ]);
    return rows.map((r) => ({ ...r, validFrom: iso(r.validFrom), validTo: iso(r.validTo), financialAccount: fins.find((f) => f.id === r.financialAccountId) ?? null, transitAccount: tas.find((t) => t.id === r.transitAccountId) ?? null,
      costCenter: ccs.find((c) => c.id === r.costCenterId) ?? null, laborRegime: regs.find((g) => g.id === r.laborRegimeId) ?? null, legalEntity: les.find((l) => l.id === r.legalEntityId) ?? null }));
  }

  async listMappings(q: { legalEntityId?: string; transitAccountId?: string; status?: string }) {
    if (q.legalEntityId) await this.scope.assert([q.legalEntityId]);
    const rows = await this.prisma.transitAccountMapping.findMany({
      where: { ...(q.legalEntityId ? { legalEntityId: q.legalEntityId } : await this.scope.where('legalEntityId')), ...(q.transitAccountId ? { transitAccountId: q.transitAccountId } : {}), ...(q.status ? { status: q.status } : {}) },
      orderBy: [{ legalEntityId: 'asc' }, { transitAccountId: 'asc' }, { validFrom: 'desc' }],
    });
    return this.decorateMappings(rows);
  }

  /** Estado de mapeo de cada cuenta en tránsito activa para un empleador a una fecha: VINCULADA o PENDIENTE. */
  async mappingStatus(legalEntityId: string, on?: string) {
    if (!legalEntityId) throw new BadRequestException('Indique el empleador');
    await this.scope.assert([legalEntityId]);
    const at = day(on, 'Fecha') ?? new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z');
    const [accounts, maps] = await Promise.all([
      this.prisma.transitAccount.findMany({ where: { status: 'ACTIVE' }, orderBy: { code: 'asc' } }),
      this.prisma.transitAccountMapping.findMany({ where: { legalEntityId, status: 'ACTIVE', validFrom: { lte: at }, OR: [{ validTo: null }, { validTo: { gte: at } }] } }),
    ]);
    const fins = await this.prisma.financialAccount.findMany({ where: { id: { in: maps.map((m) => m.financialAccountId) } }, select: { id: true, code: true, name: true } });
    return accounts.filter((a) => vigenteAt(a, at)).map((a) => {
      const mine = maps.filter((m) => m.transitAccountId === a.id);
      const general = mine.find((m) => !m.costCenterId && !m.laborRegimeId);
      return { id: a.id, code: a.code, name: a.name, accountClass: a.accountClass, imputation: a.imputation, systemRole: a.systemRole,
        status: general ? 'VINCULADA' : mine.length ? 'PARCIAL' : 'PENDIENTE',
        general: general ? fins.find((f) => f.id === general.financialAccountId) ?? null : null, dimensions: mine.filter((m) => m.costCenterId || m.laborRegimeId).length };
    });
  }

  async createMapping(dto: MappingDto, u: U) {
    if (!dto.legalEntityId || !dto.transitAccountId || !dto.financialAccountId) throw new BadRequestException('Indique empleador, cuenta en tránsito y cuenta financiera');
    await this.scope.assert([dto.legalEntityId]);
    const validFrom = day(dto.validFrom, 'Vigente desde', true)!; const validTo = day(dto.validTo, 'Vigente hasta');
    if (validTo && validTo < validFrom) throw new BadRequestException('La vigencia termina antes de comenzar');
    const [ta, fa] = await Promise.all([this.prisma.transitAccount.findUnique({ where: { id: dto.transitAccountId } }), this.prisma.financialAccount.findUnique({ where: { id: dto.financialAccountId } })]);
    if (!ta || ta.status !== 'ACTIVE') throw new BadRequestException('La cuenta en tránsito no existe o está inactiva');
    if (!fa || fa.status !== 'ACTIVE') throw new BadRequestException('La cuenta financiera no existe o está inactiva');
    if (fa.legalEntityId !== dto.legalEntityId) throw new BadRequestException('La cuenta financiera pertenece a otro empleador');
    if (!covers(ta, validFrom, validTo)) throw new BadRequestException(`La vigencia del mapeo excede la de la cuenta en tránsito ${ta.code} (${iso(ta.validFrom)} → ${iso(ta.validTo) ?? 'sin término'})`);
    if (!covers(fa, validFrom, validTo)) throw new BadRequestException(`La vigencia del mapeo excede la de la cuenta financiera ${fa.code}`);
    if (dto.costCenterId) {
      const cc = await this.prisma.costCenter.findUnique({ where: { id: dto.costCenterId } });
      if (!cc) throw new BadRequestException('Centro de costo inexistente');
      if (cc.legalEntityId && cc.legalEntityId !== dto.legalEntityId) throw new BadRequestException('El centro de costo pertenece a otro empleador');
      if (ta.imputation !== 'CENTRO_COSTO') throw new BadRequestException(`La cuenta ${ta.code} no se imputa por centro de costo: mapéela sin centro de costo`);
    }
    if (dto.laborRegimeId && !(await this.prisma.laborRegime.findUnique({ where: { id: dto.laborRegimeId } }))) throw new BadRequestException('Régimen inexistente');
    const costCenterId = dto.costCenterId || null, laborRegimeId = dto.laborRegimeId || null;
    return guarded(() => this.prisma.$transaction(async (tx) => {
      // Nueva versión: cierra la versión abierta anterior de la misma combinación el día previo.
      const prev = await tx.transitAccountMapping.findFirst({ where: { legalEntityId: dto.legalEntityId, transitAccountId: ta.id, costCenterId, laborRegimeId, status: 'ACTIVE', validFrom: { lt: validFrom }, OR: [{ validTo: null }, { validTo: { gte: validFrom } }] } });
      if (prev) {
        await this.assertNotUsedAfter(tx, { legalEntityId: prev.legalEntityId, transitAccountId: prev.transitAccountId, financialAccountId: prev.financialAccountId }, prevDay(validFrom));
        const closed = await tx.transitAccountMapping.update({ where: { id: prev.id }, data: { validTo: prevDay(validFrom), updatedBy: u.email } });
        await recordMaintainerAudit(tx, { entity: 'TransitAccountMapping', entityId: prev.id, action: 'CIERRE_VERSION', before: prev, after: closed, reason: 'Nueva versión del mapeo', performedBy: u.email });
      }
      const row = await tx.transitAccountMapping.create({ data: { legalEntityId: dto.legalEntityId!, transitAccountId: ta.id, financialAccountId: fa.id, costCenterId, laborRegimeId, validFrom, validTo, status: 'ACTIVE', notes: text(dto.notes, 300, 'Notas'), createdBy: u.email, updatedBy: u.email } });
      await recordMaintainerAudit(tx, { entity: 'TransitAccountMapping', entityId: row.id, action: 'CREACION', after: row, reason: dto.reason ?? null, performedBy: u.email });
      return row;
    }));
  }

  /** Ningún preasiento VALIDADO posterior a `after` debe depender del mapeo o regla que se cierra. */
  private async assertNotUsedAfter(tx: Prisma.TransactionClient, m: { legalEntityId: string; transitAccountId: string; financialAccountId: string } | { ruleId: string }, after: Date) {
    const drafts = await tx.payrollJournalDraft.findMany({ where: { status: 'VALIDADO', referenceDate: { gt: after }, ...('legalEntityId' in m ? { legalEntityId: m.legalEntityId } : {}) }, select: { id: true, referenceDate: true, version: true } });
    if (!drafts.length) return;
    const used = await tx.payrollJournalDraftLine.findFirst({ where: { draftId: { in: drafts.map((d) => d.id) }, ...('ruleId' in m ? { ruleIds: { has: m.ruleId } } : { transitAccountId: m.transitAccountId, financialAccountId: m.financialAccountId }) } });
    if (used) throw new ConflictException('Hay preasientos validados posteriores que dependen de esta asociación: no se modifica retroactivamente');
  }

  async updateMapping(id: string, dto: MappingDto, u: U) {
    const cur = await this.prisma.transitAccountMapping.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Mapeo no encontrado');
    await this.scope.assert([cur.legalEntityId]);
    const fixed = (['legalEntityId', 'transitAccountId', 'financialAccountId', 'costCenterId', 'laborRegimeId'] as const).filter((k) => dto[k] !== undefined && (dto[k] || null) !== cur[k]);
    if (fixed.length || (dto.validFrom !== undefined && dto.validFrom !== iso(cur.validFrom))) throw new BadRequestException('Un mapeo no se modifica retroactivamente: ciérrelo (vigencia hasta) y registre una nueva versión');
    oneOf(dto.status, STATUSES, 'Estado');
    const validTo = dto.validTo !== undefined ? day(dto.validTo, 'Vigente hasta') : cur.validTo;
    if (validTo && validTo < cur.validFrom) throw new BadRequestException('La vigencia termina antes de comenzar');
    const status = dto.status ?? cur.status;
    return guarded(() => this.prisma.$transaction(async (tx) => {
      if (status === 'INACTIVE' && cur.status === 'ACTIVE') await this.assertNotUsedAfter(tx, cur, new Date('0001-01-01T00:00:00Z'));
      else if (validTo && (!cur.validTo || validTo < cur.validTo)) await this.assertNotUsedAfter(tx, cur, validTo);
      const row = await tx.transitAccountMapping.update({ where: { id }, data: { validTo, status, notes: dto.notes !== undefined ? text(dto.notes, 300, 'Notas') : cur.notes, updatedBy: u.email } });
      await recordMaintainerAudit(tx, { entity: 'TransitAccountMapping', entityId: id, action: cur.status !== row.status ? (row.status === 'INACTIVE' ? 'DESACTIVACION' : 'REACTIVACION') : 'MODIFICACION', before: cur, after: row, reason: dto.reason ?? null, performedBy: u.email });
      return row;
    }));
  }

  // ── 4. Reglas de contabilización de conceptos (CONTAB-02) ─────────────────────────────────
  /** Conceptos revisados que se mantienen PENDIENTES por ambigüedad real: la decisión que falta y su motivo. */
  static readonly PENDING_DECISIONS: Record<string, string> = {
    HAB_F09_REEMBOLSO_GASTOS: 'No es remuneración: reembolsa un gasto documentado del trabajador. Su cuenta depende de la naturaleza del gasto reembolsado (viáticos, herramientas, traslados), que fija la política del empleador. Decisión pendiente: cuenta de gasto por naturaleza o cuenta transitoria de gastos por rendir.',
  };
  /** Informativos que el motor emite marcados como tales (ya incluidos en otros conceptos): nunca se contabilizan. */
  private static readonly NON_ACCOUNTING = new Set(['LICENCIA_MEDICA_APORTE_EMPLEADOR']);
  private static accountableCode(c: { code: string; isLibraryModel: boolean }) { return PayrollAccountingService.accountable(c) && !PayrollAccountingService.NON_ACCOUNTING.has(c.code); }
  private static groupOfConcept(c: { code: string; type: 'EARNING' | 'DEDUCTION'; category: string; isEmployerContribution: boolean }): Group {
    return groupOf(c, { conceptType: c.type, employerCost: PayrollAccountingService.employer(c) });
  }
  private static toRule(r: { id: string; conceptId: string; transitAccountId: string; counterpartAccountId: string | null; side: string; operationType: string | null; amountPercent: Prisma.Decimal | number; priority: number; conditions: unknown }): RuleInfo {
    return { id: r.id, conceptId: r.conceptId, transitAccountId: r.transitAccountId, counterpartAccountId: r.counterpartAccountId, side: r.side as RuleSide, operationType: (r.operationType as Operation) ?? null, percent: Number(r.amountPercent), priority: r.priority, conditions: (r.conditions ?? {}) as RuleConditions };
  }
  /** Cobertura de las reglas generales (sin condiciones) de mayor precedencia, por lado natural. */
  private static coverage(group: Group, rules: RuleInfo[]) {
    const general = rules.filter((r) => !Object.keys(r.conditions ?? {}).length);
    const tier = general.length ? Math.min(...general.map((r) => r.priority)) : null;
    const applied = tier === null ? [] : general.filter((r) => r.priority === tier);
    const cov = { DEBE: 0, HABER: 0 };
    for (const r of applied) { const s = resolveSide(r, group); cov[s] += r.percent; if (r.counterpartAccountId) cov[s === 'DEBE' ? 'HABER' : 'DEBE'] += r.percent; }
    const need = requiredLegs(group);
    const complete = applied.length > 0 && (['DEBE', 'HABER'] as const).every((s) => Math.abs(cov[s] - (need.includes(s) ? 100 : 0)) < 1e-9);
    return { cov, complete, conditional: rules.length - general.length };
  }

  /** Estado contable de cada concepto a una fecha. */
  async conceptStatus(on?: string) {
    const at = day(on, 'Fecha') ?? new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z');
    const [concepts, rules, accounts] = await Promise.all([
      this.prisma.payrollConcept.findMany({ select: { id: true, code: true, name: true, type: true, category: true, isSystem: true, isActive: true, isLibraryModel: true, isEmployerContribution: true, debitAccount: true, creditAccount: true, clearingAccount: true }, orderBy: { code: 'asc' } }),
      this.prisma.payrollConceptAccountRule.findMany({ where: { status: 'ACTIVE' }, orderBy: [{ priority: 'asc' }, { validFrom: 'desc' }] }),
      this.prisma.transitAccount.findMany({ select: { id: true, code: true, name: true, status: true, economicClass: true } }),
    ]);
    const acc = (id: string | null) => (id ? accounts.find((a) => a.id === id) ?? null : null);
    return concepts.map((c) => {
      const accountable = PayrollAccountingService.accountableCode(c);
      const group = PayrollAccountingService.groupOfConcept(c);
      const mine = rules.filter((r) => r.conceptId === c.id && vigenteAt(r, at));
      const info = mine.map(PayrollAccountingService.toRule);
      const cov = PayrollAccountingService.coverage(group, info);
      const problems = info.flatMap((r) => ruleProblems(group, r, acc(r.transitAccountId), acc(r.counterpartAccountId)));
      const accountingStatus = !accountable ? 'NO_CONTABILIZABLE' : !mine.length ? 'PENDIENTE' : problems.length || (!cov.complete && !cov.conditional) ? 'INCOMPLETO' : cov.complete ? 'CONFIGURADO' : 'CONDICIONADO';
      return { ...c, accountable, group, employerContribution: PayrollAccountingService.employer(c), accountingStatus, coverage: cov.cov, problems,
        pendingDecision: PayrollAccountingService.PENDING_DECISIONS[c.code] ?? null,
        rules: mine.map((r) => ({ id: r.id, side: r.side, operationType: r.operationType, amountRule: r.amountRule, amountPercent: Number(r.amountPercent), priority: r.priority, conditions: r.conditions, validFrom: iso(r.validFrom), validTo: iso(r.validTo), transitAccount: acc(r.transitAccountId), counterpartAccount: acc(r.counterpartAccountId) })),
        rule: mine[0] ? { validFrom: iso(mine[0].validFrom), validTo: iso(mine[0].validTo), transitAccount: acc(mine[0].transitAccountId), counterpartAccount: acc(mine[0].counterpartAccountId) } : null };
    });
  }

  async conceptRules(conceptId: string) {
    const c = await this.prisma.payrollConcept.findUnique({ where: { id: conceptId }, select: { id: true, code: true, name: true, type: true, category: true, isLibraryModel: true, isEmployerContribution: true, debitAccount: true, creditAccount: true, clearingAccount: true } });
    if (!c) throw new NotFoundException('Concepto no encontrado');
    const rules = await this.prisma.payrollConceptAccountRule.findMany({ where: { conceptId }, orderBy: [{ status: 'asc' }, { priority: 'asc' }, { validFrom: 'desc' }] });
    const accounts = await this.prisma.transitAccount.findMany({ where: { id: { in: rules.flatMap((r) => [r.transitAccountId, r.counterpartAccountId]).filter((x): x is string => !!x) } }, select: { id: true, code: true, name: true, economicClass: true } });
    const liquid = await this.prisma.transitAccount.findFirst({ where: { systemRole: 'LIQUIDO_POR_PAGAR', status: 'ACTIVE' }, select: { id: true, code: true, name: true } });
    const employer = PayrollAccountingService.employer(c);
    const group = PayrollAccountingService.groupOfConcept(c);
    const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z');
    const current = rules.filter((r) => vigenteAt(r, today)).map(PayrollAccountingService.toRule);
    const cov = PayrollAccountingService.coverage(group, current);
    return { concept: c, accountable: PayrollAccountingService.accountableCode(c), employerContribution: employer, group, requiredLegs: requiredLegs(group),
      ownSide: group === 'APORTE_EMPLEADOR' || group.startsWith('HABER') ? 'DEBE' : 'HABER', allowedOperations: OPS_BY_GROUP[group] ?? [],
      defaultCounterpart: employer ? null : liquid, coverage: cov.cov, complete: cov.complete, pendingDecision: PayrollAccountingService.PENDING_DECISIONS[c.code] ?? null,
      legacy: { debitAccount: c.debitAccount, creditAccount: c.creditAccount, clearingAccount: c.clearingAccount },
      rules: rules.map((r) => ({ ...r, amountPercent: Number(r.amountPercent), validFrom: iso(r.validFrom), validTo: iso(r.validTo), transitAccount: accounts.find((a) => a.id === r.transitAccountId) ?? null, counterpartAccount: accounts.find((a) => a.id === r.counterpartAccountId) ?? null })) };
  }

  private async normalizeConditions(raw: unknown): Promise<RuleConditions> {
    if (raw === undefined || raw === null) return {};
    if (typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException('Condiciones: objeto { laborRegimeIds, legalEntityIds, processTypes, sign }');
    const r = raw as Record<string, unknown>;
    const extra = Object.keys(r).filter((k) => !['laborRegimeIds', 'legalEntityIds', 'processTypes', 'sign'].includes(k));
    if (extra.length) throw new BadRequestException(`Condiciones no admitidas: ${extra.join(', ')}`);
    const list = (k: string) => { const v = r[k]; if (v === undefined || v === null) return undefined; if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new BadRequestException(`Condiciones.${k}: lista de identificadores`); return [...new Set(v as string[])].sort(); };
    const out: RuleConditions = {};
    const regs = list('laborRegimeIds'); const les = list('legalEntityIds'); const types = list('processTypes');
    if (regs?.length) { if ((await this.prisma.laborRegime.count({ where: { id: { in: regs } } })) !== regs.length) throw new BadRequestException('Condiciones: régimen inexistente'); out.laborRegimeIds = regs; }
    if (les?.length) { if ((await this.prisma.legalEntity.count({ where: { id: { in: les } } })) !== les.length) throw new BadRequestException('Condiciones: empleador inexistente'); await this.scope.assert(les); out.legalEntityIds = les; }
    if (types?.length) { if (types.some((t) => !['REGULAR', 'CORRECTION'].includes(t))) throw new BadRequestException('Condiciones.processTypes: REGULAR o CORRECTION'); out.processTypes = types; }
    if (r.sign !== undefined && r.sign !== null && r.sign !== '') { if (r.sign !== 'POSITIVO' && r.sign !== 'NEGATIVO') throw new BadRequestException('Condiciones.sign: POSITIVO o NEGATIVO'); out.sign = r.sign; }
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b))) as RuleConditions;
  }

  async createRule(dto: ConceptRuleDto, u: U) {
    if (!dto.conceptId || !dto.transitAccountId) throw new BadRequestException('Indique el concepto y la cuenta en tránsito');
    const c = await this.prisma.payrollConcept.findUnique({ where: { id: dto.conceptId } });
    if (!c) throw new BadRequestException('Concepto inexistente');
    if (!PayrollAccountingService.accountableCode(c)) throw new BadRequestException(`${c.code} no es contabilizable (línea informativa o modelo de la biblioteca)`);
    const group = PayrollAccountingService.groupOfConcept(c);
    const side = (dto.side ?? 'SEGUN_OPERACION') as RuleSide;
    oneOf(side, ['DEBE', 'HABER', 'SEGUN_OPERACION'], 'Lado de imputación contable');
    const operationType = (dto.operationType ?? OPS_BY_GROUP[group]?.[0]) as Operation;
    oneOf(operationType, OPERATIONS, 'Tipo de operación económica');
    const amountRule = dto.amountRule ?? 'TOTAL';
    oneOf(amountRule, ['TOTAL', 'PORCENTAJE'], 'Regla de importe');
    const amountPercent = amountRule === 'TOTAL' ? 100 : Number(dto.amountPercent);
    if (!(amountPercent > 0 && amountPercent <= 100)) throw new BadRequestException('Porcentaje del importe: mayor que 0 y hasta 100');
    const priority = dto.priority ?? 100;
    if (!Number.isInteger(priority) || priority < 1 || priority > 999) throw new BadRequestException('Prioridad: entero entre 1 y 999 (menor número, mayor precedencia)');
    const conditions = await this.normalizeConditions(dto.conditions);
    const validFrom = day(dto.validFrom, 'Vigente desde', true)!; const validTo = day(dto.validTo, 'Vigente hasta');
    if (validTo && validTo < validFrom) throw new BadRequestException('La vigencia termina antes de comenzar');
    const own = await this.prisma.transitAccount.findUnique({ where: { id: dto.transitAccountId } });
    if (!own || own.status !== 'ACTIVE') throw new BadRequestException('La cuenta en tránsito no existe o está inactiva');
    if (!covers(own, validFrom, validTo)) throw new BadRequestException(`La vigencia de la regla excede la de la cuenta ${own.code} (${iso(own.validFrom)} → ${iso(own.validTo) ?? 'sin término'})`);
    const counterpartId = dto.counterpartAccountId || null;
    let counter: typeof own | null = null;
    if (counterpartId) {
      if (counterpartId === own.id) throw new BadRequestException('La contrapartida debe ser distinta de la cuenta de la regla');
      counter = await this.prisma.transitAccount.findUnique({ where: { id: counterpartId } });
      if (!counter || counter.status !== 'ACTIVE') throw new BadRequestException('La cuenta de contrapartida no existe o está inactiva');
      if (!covers(counter, validFrom, validTo)) throw new BadRequestException(`La vigencia de la regla excede la de la contrapartida ${counter.code}`);
    }
    const problems = ruleProblems(group, { side, operationType, counterpartAccountId: counterpartId }, own, counter);
    if (problems.length) throw new BadRequestException(`${c.code}: ${problems.join('; ')}`);
    const replaced = dto.replacesRuleId ? await this.prisma.payrollConceptAccountRule.findUnique({ where: { id: dto.replacesRuleId } }) : null;
    if (dto.replacesRuleId && (!replaced || replaced.conceptId !== c.id || replaced.status !== 'ACTIVE')) throw new BadRequestException('La regla que se reemplaza no existe, no es de este concepto o no está activa');
    if (replaced && validFrom <= replaced.validFrom) throw new BadRequestException(`La nueva versión debe comenzar después del ${iso(replaced.validFrom)} (inicio de la regla que reemplaza)`);
    // Ningún lado del concepto puede quedar contabilizado más de una vez en el mismo nivel de prioridad y condiciones.
    const mineSide = resolveSide({ side }, group);
    const peers = (await this.prisma.payrollConceptAccountRule.findMany({ where: { conceptId: c.id, status: 'ACTIVE', priority, ...(replaced ? { id: { not: replaced.id } } : {}), OR: [{ validTo: null }, { validTo: { gte: validFrom } }], ...(validTo ? { validFrom: { lte: validTo } } : {}) } }))
      .map(PayrollAccountingService.toRule).filter((r) => JSON.stringify(r.conditions) === JSON.stringify(conditions));
    for (const leg of ['DEBE', 'HABER'] as const) {
      const used = peers.reduce((s, r) => { const rs = resolveSide(r, group); return s + (rs === leg ? r.percent : 0) + (r.counterpartAccountId && rs !== leg ? r.percent : 0); }, 0);
      const add = (mineSide === leg ? amountPercent : 0) + (counterpartId && mineSide !== leg ? amountPercent : 0);
      if (add && used + add > 100 + 1e-9) throw new ConflictException(`${c.code}: el ${leg === 'DEBE' ? 'Debe' : 'Haber'} quedaría cubierto ${used + add}% con la misma prioridad y condiciones (máximo 100%: cada concepto se contabiliza una sola vez)`);
    }
    return guarded(() => this.prisma.$transaction(async (tx) => {
      if (replaced) {
        await this.assertNotUsedAfter(tx, { ruleId: replaced.id }, prevDay(validFrom));
        const closed = await tx.payrollConceptAccountRule.update({ where: { id: replaced.id }, data: { validTo: prevDay(validFrom), updatedBy: u.email } });
        await recordMaintainerAudit(tx, { entity: 'PayrollConceptAccountRule', entityId: replaced.id, action: 'CIERRE_VERSION', before: replaced, after: closed, reason: 'Nueva versión de la regla', performedBy: u.email });
      }
      const row = await tx.payrollConceptAccountRule.create({ data: { conceptId: c.id, transitAccountId: own.id, counterpartAccountId: counterpartId, side, operationType, amountRule, amountPercent, priority, conditions: conditions as Prisma.InputJsonValue, replacesRuleId: replaced?.id ?? null, validFrom, validTo, status: 'ACTIVE', notes: text(dto.notes, 300, 'Notas'), createdBy: u.email, updatedBy: u.email } });
      await recordMaintainerAudit(tx, { entity: 'PayrollConceptAccountRule', entityId: row.id, action: 'CREACION', after: { ...row, conceptCode: c.code, transitAccountCode: own.code, counterpartAccountCode: counter?.code ?? null }, reason: dto.reason ?? null, performedBy: u.email });
      return row;
    }));
  }

  async updateRule(id: string, dto: ConceptRuleDto, u: U) {
    const cur = await this.prisma.payrollConceptAccountRule.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Regla no encontrada');
    const fixed = (['conceptId', 'transitAccountId', 'counterpartAccountId', 'side', 'operationType', 'amountRule', 'priority'] as const).filter((k) => dto[k] !== undefined && (dto[k] ?? null) !== (cur[k] ?? null));
    if (fixed.length || (dto.validFrom !== undefined && dto.validFrom !== iso(cur.validFrom)) || dto.conditions !== undefined || (dto.amountPercent !== undefined && Number(dto.amountPercent) !== Number(cur.amountPercent))) throw new BadRequestException('Una regla contable no se modifica retroactivamente: ciérrela (vigencia hasta) o registre una nueva versión que la reemplace');
    oneOf(dto.status, STATUSES, 'Estado');
    const validTo = dto.validTo !== undefined ? day(dto.validTo, 'Vigente hasta') : cur.validTo;
    if (validTo && validTo < cur.validFrom) throw new BadRequestException('La vigencia termina antes de comenzar');
    const status = dto.status ?? cur.status;
    return guarded(() => this.prisma.$transaction(async (tx) => {
      if (status === 'INACTIVE' && cur.status === 'ACTIVE') await this.assertNotUsedAfter(tx, { ruleId: id }, new Date('0001-01-01T00:00:00Z'));
      else if (validTo && (!cur.validTo || validTo < cur.validTo)) await this.assertNotUsedAfter(tx, { ruleId: id }, validTo);
      const row = await tx.payrollConceptAccountRule.update({ where: { id }, data: { validTo, status, notes: dto.notes !== undefined ? text(dto.notes, 300, 'Notas') : cur.notes, updatedBy: u.email } });
      await recordMaintainerAudit(tx, { entity: 'PayrollConceptAccountRule', entityId: id, action: cur.status !== row.status ? (row.status === 'INACTIVE' ? 'DESACTIVACION' : 'REACTIVACION') : 'MODIFICACION', before: cur, after: row, reason: dto.reason ?? null, performedBy: u.email });
      return row;
    }));
  }

  // ── 5. Preasientos ─────────────────────────────────────────────────────────────────────────
  async processes(legalEntityId?: string) {
    if (legalEntityId) await this.scope.assert([legalEntityId]);
    const rows = await this.prisma.payrollProcess.findMany({
      where: { status: { in: JOURNAL_PROCESS_STATUSES as Prisma.EnumPayrollProcessStatusFilter['in'] }, ...(legalEntityId ? { legalEntityId } : await this.scope.where('legalEntityId')) },
      include: { legalEntity: { select: { code: true, name: true } }, payrollPeriod: { select: { code: true, year: true, month: true } }, laborRegime: { select: { code: true, name: true } } },
      orderBy: [{ createdAt: 'desc' }], take: 200,
    });
    const drafts = await this.prisma.payrollJournalDraft.findMany({ where: { processId: { in: rows.map((r) => r.id) }, status: { not: 'REEMPLAZADO' } }, orderBy: { version: 'desc' }, select: { processId: true, id: true, version: true, status: true, readyForPosting: true, journalType: true } });
    return rows.map((p) => ({ id: p.id, type: p.type, status: p.status, correctionNumber: p.correctionNumber, legalEntityId: p.legalEntityId, legalEntity: p.legalEntity, period: p.payrollPeriod, laborRegime: p.laborRegime,
      journal: drafts.find((d) => d.processId === p.id && d.journalType === 'NORMAL') ?? null, reversal: drafts.find((d) => d.processId === p.id && d.journalType === 'REVERSA') ?? null }));
  }

  private async assemble(processId: string) {
    const p = await this.prisma.payrollProcess.findUnique({ where: { id: processId }, include: { payrollPeriod: true } });
    if (!p) throw new NotFoundException('Proceso de nómina no encontrado');
    await this.scope.assert([p.legalEntityId]);
    if (!JOURNAL_PROCESS_STATUSES.includes(p.status)) throw new BadRequestException(`El proceso está en estado ${p.status}: los preasientos se preparan desde procesos calculados, aprobados o cerrados`);
    const ref = p.payrollPeriod.referenceDate ?? new Date(Date.UTC(p.payrollPeriod.year, p.payrollPeriod.month, 0));
    const refDay = new Date(ref.toISOString().slice(0, 10) + 'T00:00:00.000Z');
    const periodCode = p.payrollPeriod.code ?? `${p.payrollPeriod.year}-${String(p.payrollPeriod.month).padStart(2, '0')}`;
    const results = await this.prisma.payrollResult.findMany({
      where: { processId: p.id, isCurrent: true, status: { not: 'CANCELLED' } },
      include: { details: true, contracts: { select: { contractId: true, costCenterId: true, isPrimary: true } }, parent: { include: { details: true, contracts: { select: { contractId: true, costCenterId: true, isPrimary: true } } } } },
      orderBy: { id: 'asc' },
    });
    const fallbackCc = await this.prisma.contract.findMany({ where: { id: { in: results.map((r) => r.contractId) } }, select: { id: true, costCenterId: true } });
    const receivables = new Set((await this.prisma.payrollReceivable.findMany({ where: { payrollResultId: { in: results.map((r) => r.id) } }, select: { payrollResultId: true } })).map((x) => x.payrollResultId));
    const toDetail = (d: (typeof results)[number]['details'][number]): DetailIn => ({ conceptId: d.conceptId, conceptType: d.conceptType, amount: Number(d.amount), employerCost: d.employerCost, informative: d.informative, contractId: d.contractId });
    const input: ResultIn[] = results.map((r) => ({
      id: r.id, employeeId: r.employeeId, netAmount: Number(r.netAmount), receivable: receivables.has(r.id),
      contracts: r.contracts.length ? r.contracts : [{ contractId: r.contractId, costCenterId: fallbackCc.find((k) => k.id === r.contractId)?.costCenterId ?? null, isPrimary: true }],
      details: r.details.map(toDetail),
      // Solo una corrección en modo COMPLETO resta la liquidación reemplazada; en modo DIFERENCIA (asistente de
      // correcciones y regularizaciones) las líneas ya son la diferencia y se contabilizan tal cual.
      parent: r.resultType === 'CORRECTION' && r.calculationMode === 'FULL' && r.parent && r.parent.processId !== r.processId
        ? { netAmount: Number(r.parent.netAmount), contracts: r.parent.contracts, details: r.parent.details.map(toDetail) } : null,
    }));
    const conceptIds = [...new Set(results.flatMap((r) => [...r.details, ...(r.parent?.details ?? [])].map((d) => d.conceptId)))];
    const ccIds = [...new Set(input.flatMap((r) => [...r.contracts, ...(r.parent?.contracts ?? [])].map((c) => c.costCenterId)).filter((x): x is string => !!x))];
    const [conceptRows, rules, accounts, maps, ccs, rjOrders] = await Promise.all([
      this.prisma.payrollConcept.findMany({ where: { id: { in: conceptIds } }, select: { id: true, code: true, type: true, category: true, isLibraryModel: true } }),
      this.prisma.payrollConceptAccountRule.findMany({ where: { conceptId: { in: conceptIds }, status: 'ACTIVE', validFrom: { lte: refDay }, OR: [{ validTo: null }, { validTo: { gte: refDay } }] } }),
      this.prisma.transitAccount.findMany(),
      this.prisma.transitAccountMapping.findMany({ where: { legalEntityId: p.legalEntityId, status: 'ACTIVE', validFrom: { lte: refDay }, OR: [{ validTo: null }, { validTo: { gte: refDay } }] } }),
      this.prisma.costCenter.findMany({ where: { id: { in: ccIds } }, select: { id: true, legalEntityId: true } }),
      this.prisma.rjOrder.findMany({ where: { legalEntityId: p.legalEntityId, employeeId: { in: results.map((r) => r.employeeId) } }, select: { id: true } }),
    ]);
    const rjAccruals = rjOrders.length ? await this.prisma.rjAccrual.count({ where: { orderId: { in: rjOrders.map((o) => o.id) }, periodKey: periodCode } }) : 0;
    const fins = await this.prisma.financialAccount.findMany({ where: { id: { in: maps.map((m) => m.financialAccountId) } } });
    const concepts = new Map<string, ConceptInfo>(conceptRows.map((c) => [c.id, { id: c.id, code: c.code, type: c.type, category: c.category, accountable: PayrollAccountingService.accountableCode(c) }]));
    const accMap = new Map<string, AccountInfo>(accounts.filter((a) => vigenteAt(a, refDay)).map((a) => [a.id, { id: a.id, code: a.code, imputation: a.imputation as AccountInfo['imputation'], economicClass: a.economicClass }]));
    const ruleList = rules.filter((r) => accMap.has(r.transitAccountId) && (!r.counterpartAccountId || accMap.has(r.counterpartAccountId))).map(PayrollAccountingService.toRule);
    const liquid = accounts.find((a) => a.systemRole === 'LIQUIDO_POR_PAGAR' && vigenteAt(a, refDay)) ?? null;
    const collect = accounts.find((a) => a.systemRole === 'COBRO_TRABAJADOR' && vigenteAt(a, refDay)) ?? null;
    const resolveFinancial = (transitAccountId: string, costCenterId: string | null) => {
      const cands = maps.filter((m) => m.transitAccountId === transitAccountId && (m.costCenterId === null || m.costCenterId === costCenterId) && (m.laborRegimeId === null || m.laborRegimeId === p.laborRegimeId));
      const score = (m: (typeof cands)[number]) => (m.costCenterId ? 2 : 0) + (m.laborRegimeId ? 1 : 0);
      const best = cands.sort((a, b) => score(b) - score(a))[0];
      const fa = best ? fins.find((f) => f.id === best.financialAccountId) : null;
      return fa && vigenteAt(fa, refDay) ? { id: fa.id, code: fa.code } : null;
    };
    const extraIssues: Issue[] = rjAccruals ? [{ code: 'RJ_DEVENGO_MODULO', severity: 'ADVIERTE', message: `El módulo de Retenciones Judiciales registra ${rjAccruals} devengo(s) del período ${periodCode} para este empleador: es un registro de control del submódulo; el movimiento contable de la retención es la línea de este preasiento (no contabilizar ambos)` }] : [];
    const out = buildJournal({ context: { legalEntityId: p.legalEntityId, laborRegimeId: p.laborRegimeId, processType: p.type }, results: input, concepts, accounts: accMap, rules: ruleList, liquidAccountId: liquid?.id ?? null, collectAccountId: collect?.id ?? null, resolveFinancial, costCenterEntity: new Map(ccs.map((c) => [c.id, c.legalEntityId])), extraIssues });
    return { process: p, refDay, periodCode, out, resultCount: results.length };
  }

  /** Vista previa sin registrar (no escribe nada). */
  async preview(processId: string) {
    const { process, refDay, periodCode, out, resultCount } = await this.assemble(processId);
    return { processId: process.id, legalEntityId: process.legalEntityId, referenceDate: iso(refDay), periodCode, resultCount, ...out };
  }

  /** Genera (o reutiliza, si nada cambió) la versión vigente del preasiento del proceso. Idempotente. */
  async generate(processId: string, u: U) {
    const { process: p, refDay, periodCode, out, resultCount } = await this.assemble(processId);
    return guarded(() => this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'contab:' + p.id}))`;
      const all = await tx.payrollJournalDraft.findMany({ where: { processId: p.id }, orderBy: { version: 'desc' } });
      const last = all.find((d) => d.journalType === 'NORMAL');
      if (last && ['BORRADOR', 'REVISADO', 'VALIDADO'].includes(last.status) && last.fingerprint === out.fingerprint) return { draft: last, unchanged: true };
      if (last?.status === 'VALIDADO') throw new ConflictException(`El preasiento v${last.version} está validado y los resultados o la configuración cambiaron: genere y valide su reversa antes de preparar una nueva versión`);
      if (last && ['BORRADOR', 'REVISADO'].includes(last.status)) await tx.payrollJournalDraft.update({ where: { id: last.id }, data: { status: 'REEMPLAZADO', supersededAt: new Date() } });
      const draft = await tx.payrollJournalDraft.create({ data: {
        processId: p.id, legalEntityId: p.legalEntityId, payrollPeriodId: p.payrollPeriodId, laborRegimeId: p.laborRegimeId, processType: p.type, correctionNumber: p.correctionNumber, referenceDate: refDay, periodCode,
        version: (all[0]?.version ?? 0) + 1, status: 'BORRADOR', journalType: 'NORMAL', fingerprint: out.fingerprint, resultCount, totalDebit: out.totalDebit, totalCredit: out.totalCredit, netFromResults: out.netFromResults, netFromJournal: out.netFromJournal,
        isBalanced: out.isBalanced, pendingConcepts: out.pendingConcepts.length, pendingTransitLines: out.pendingTransitLines, pendingFinancialLines: out.pendingFinancialLines, readyForPosting: out.readyForPosting,
        issues: out.issues as unknown as Prisma.InputJsonValue, generatedBy: u.email,
      } });
      if (out.lines.length) await tx.payrollJournalDraftLine.createMany({ data: out.lines.map((l) => ({ draftId: draft.id, ...l })) });
      await recordMaintainerAudit(tx, { entity: 'PayrollJournalDraft', entityId: draft.id, action: 'GENERACION', after: { processId: p.id, version: draft.version, totalDebit: out.totalDebit, totalCredit: out.totalCredit, readyForPosting: out.readyForPosting, issues: out.issues.map((i) => i.code), replaced: last && ['BORRADOR', 'REVISADO'].includes(last.status) ? last.id : null }, performedBy: u.email });
      return { draft, unchanged: false };
    }));
  }

  /** Reversa de un preasiento VALIDADO: nuevo preasiento con los lados invertidos, que sigue revisión y validación. */
  async reverse(id: string, u: U, reason?: string) {
    const src = await this.prisma.payrollJournalDraft.findUnique({ where: { id } });
    if (!src) throw new NotFoundException('Preasiento no encontrado');
    await this.scope.assert([src.legalEntityId]);
    if (src.journalType !== 'NORMAL' || src.status !== 'VALIDADO') throw new ConflictException('Solo se reversa un preasiento validado (no una reversa)');
    if (!reason?.trim() || reason.trim().length < 5) throw new BadRequestException('Indique el motivo de la reversa (mínimo 5 caracteres)');
    const lines = await this.prisma.payrollJournalDraftLine.findMany({ where: { draftId: id }, orderBy: { lineNo: 'asc' } });
    return guarded(() => this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'contab:' + src.processId}))`;
      const open = await tx.payrollJournalDraft.findFirst({ where: { reversesDraftId: id, status: { not: 'REEMPLAZADO' } } });
      if (open) return { draft: open, unchanged: true };
      const max = await tx.payrollJournalDraft.aggregate({ where: { processId: src.processId }, _max: { version: true } });
      const draft = await tx.payrollJournalDraft.create({ data: {
        processId: src.processId, legalEntityId: src.legalEntityId, payrollPeriodId: src.payrollPeriodId, laborRegimeId: src.laborRegimeId, processType: src.processType, correctionNumber: src.correctionNumber, referenceDate: src.referenceDate, periodCode: src.periodCode,
        version: (max._max.version ?? 0) + 1, status: 'BORRADOR', journalType: 'REVERSA', reversesDraftId: src.id,
        fingerprint: createHash('sha256').update(`REVERSA:${src.id}:${src.fingerprint}`).digest('hex'), resultCount: src.resultCount,
        totalDebit: src.totalCredit, totalCredit: src.totalDebit, netFromResults: src.netFromResults.negated(), netFromJournal: src.netFromJournal ? src.netFromJournal.negated() : null,
        isBalanced: src.isBalanced, pendingConcepts: 0, pendingTransitLines: 0, pendingFinancialLines: 0, readyForPosting: src.readyForPosting,
        issues: [{ code: 'REVERSA', severity: 'ADVIERTE', message: `Reversa del preasiento v${src.version}: ${reason.trim().slice(0, 250)}` }] as unknown as Prisma.InputJsonValue, generatedBy: u.email,
      } });
      await tx.payrollJournalDraftLine.createMany({ data: lines.map(({ id: _i, draftId: _d, ...l }) => ({ ...l, side: l.side === 'DEBE' ? 'HABER' : 'DEBE', draftId: draft.id })) });
      await recordMaintainerAudit(tx, { entity: 'PayrollJournalDraft', entityId: draft.id, action: 'REVERSA', after: { reverses: src.id, version: draft.version }, reason: reason.trim(), performedBy: u.email });
      return { draft, unchanged: false };
    }));
  }

  async listJournals(q: { legalEntityId?: string; processId?: string; all?: string }) {
    if (q.legalEntityId) await this.scope.assert([q.legalEntityId]);
    return this.prisma.payrollJournalDraft.findMany({
      where: { ...(q.legalEntityId ? { legalEntityId: q.legalEntityId } : await this.scope.where('legalEntityId')), ...(q.processId ? { processId: q.processId } : {}), ...(q.all === 'true' ? {} : { status: { not: 'REEMPLAZADO' } }) },
      orderBy: [{ generatedAt: 'desc' }], take: 200,
    });
  }

  async journal(id: string) {
    const d = await this.prisma.payrollJournalDraft.findUnique({ where: { id } });
    if (!d) throw new NotFoundException('Preasiento no encontrado');
    await this.scope.assert([d.legalEntityId]);
    const lines = await this.prisma.payrollJournalDraftLine.findMany({ where: { draftId: id }, orderBy: { lineNo: 'asc' } });
    const [ccs, emps, tas, le, proc] = await Promise.all([
      this.prisma.costCenter.findMany({ where: { id: { in: lines.map((l) => l.costCenterId).filter((x): x is string => !!x) } }, select: { id: true, code: true, name: true } }),
      this.prisma.employee.findMany({ where: { id: { in: lines.map((l) => l.employeeId).filter((x): x is string => !!x) } }, select: { id: true, rut: true, firstName: true, lastName: true } }),
      this.prisma.transitAccount.findMany({ where: { id: { in: lines.map((l) => l.transitAccountId).filter((x): x is string => !!x) } }, select: { id: true, code: true, name: true, economicClass: true } }),
      this.prisma.legalEntity.findUnique({ where: { id: d.legalEntityId }, select: { code: true, name: true } }),
      this.prisma.payrollProcess.findUnique({ where: { id: d.processId }, select: { type: true, status: true, correctionNumber: true } }),
    ]);
    const byAccount = new Map<string, { code: string | null; name: string | null; economicClass: string | null; debit: number; credit: number; pending: boolean }>();
    for (const l of lines) {
      const k = l.transitAccountId ?? `—${l.pendingReason}`;
      const t = tas.find((x) => x.id === l.transitAccountId);
      const cur = byAccount.get(k) ?? { code: l.transitAccountCode, name: t?.name ?? 'Pendiente', economicClass: t?.economicClass ?? null, debit: 0, credit: 0, pending: false };
      if (l.side === 'DEBE') cur.debit += Number(l.amount); else cur.credit += Number(l.amount);
      if (l.pendingReason) cur.pending = true;
      byAccount.set(k, cur);
    }
    return { ...d, referenceDate: iso(d.referenceDate), legalEntity: le, process: proc,
      lines: lines.map((l) => ({ ...l, costCenter: ccs.find((c) => c.id === l.costCenterId) ?? null, employee: emps.find((e) => e.id === l.employeeId) ?? null, transitAccountName: tas.find((t) => t.id === l.transitAccountId)?.name ?? null })),
      summary: [...byAccount.values()].map((s) => ({ ...s, debit: Math.round(s.debit * 100) / 100, credit: Math.round(s.credit * 100) / 100 })) };
  }

  /** El preasiento normal debe seguir reflejando los resultados y la configuración actuales. */
  private async assertCurrent(d: { journalType: string; processId: string; fingerprint: string }) {
    if (d.journalType !== 'NORMAL') return;
    const now = await this.assemble(d.processId);
    if (now.out.fingerprint !== d.fingerprint) throw new ConflictException('Los resultados o la configuración contable cambiaron desde que se preparó: prepare una nueva versión');
  }

  /** Revisión: otra persona confirma clasificación, cuadratura y conciliación. Exige un preasiento sin inconsistencias. */
  async review(id: string, u: U) {
    const d = await this.prisma.payrollJournalDraft.findUnique({ where: { id } });
    if (!d) throw new NotFoundException('Preasiento no encontrado');
    await this.scope.assert([d.legalEntityId]);
    if (d.status !== 'BORRADOR') throw new ConflictException(`El preasiento está ${d.status}: solo se revisa un borrador vigente`);
    if (d.generatedBy === u.email) throw new ForbiddenException('Segregación de funciones: quien preparó el preasiento no puede revisarlo');
    if (!d.isBalanced || !d.readyForPosting) throw new ConflictException(`No se puede revisar: ${((d.issues as unknown as Issue[]) ?? []).filter((i) => i.severity === 'BLOQUEA').map((i) => i.message).join(' · ') || 'el preasiento tiene pendientes'}`);
    await this.assertCurrent(d);
    return guarded(() => this.prisma.$transaction(async (tx) => {
      const row = await tx.payrollJournalDraft.update({ where: { id }, data: { status: 'REVISADO', reviewedBy: u.email, reviewedAt: new Date() } });
      await recordMaintainerAudit(tx, { entity: 'PayrollJournalDraft', entityId: id, action: 'REVISION', before: { status: d.status }, after: { status: row.status }, performedBy: u.email });
      return row;
    }));
  }

  /** «Listo para contabilizar» (validación): persona distinta de quien preparó y de quien revisó. NO contabiliza. */
  async validate(id: string, u: U) {
    const d = await this.prisma.payrollJournalDraft.findUnique({ where: { id } });
    if (!d) throw new NotFoundException('Preasiento no encontrado');
    await this.scope.assert([d.legalEntityId]);
    if (d.status !== 'REVISADO') throw new ConflictException(`El preasiento está ${d.status}: se valida un preasiento revisado`);
    if (d.generatedBy === u.email || d.reviewedBy === u.email) throw new ForbiddenException('Segregación de funciones: valida una persona distinta de quien preparó y de quien revisó');
    if (!d.isBalanced || !d.readyForPosting) throw new ConflictException('No se puede validar: el preasiento tiene inconsistencias');
    await this.assertCurrent(d);
    return guarded(() => this.prisma.$transaction(async (tx) => {
      const row = await tx.payrollJournalDraft.update({ where: { id }, data: { status: 'VALIDADO', validatedBy: u.email, validatedAt: new Date() } });
      if (d.journalType === 'REVERSA' && d.reversesDraftId) await tx.payrollJournalDraft.update({ where: { id: d.reversesDraftId }, data: { status: 'REVERSADO', supersededAt: new Date() } });
      await recordMaintainerAudit(tx, { entity: 'PayrollJournalDraft', entityId: id, action: 'VALIDACION', before: { status: d.status }, after: { status: row.status, reverses: d.reversesDraftId ?? null }, performedBy: u.email });
      return row;
    }));
  }

  // ── Historial ──────────────────────────────────────────────────────────────────────────────
  async history(entity: string, id: string) {
    const allowed = ['TransitAccount', 'FinancialAccount', 'TransitAccountMapping', 'PayrollConceptAccountRule', 'PayrollJournalDraft'];
    if (!allowed.includes(entity)) throw new BadRequestException('Entidad sin historial contable');
    if (entity === 'FinancialAccount' || entity === 'TransitAccountMapping' || entity === 'PayrollJournalDraft') {
      const row = entity === 'FinancialAccount' ? await this.prisma.financialAccount.findUnique({ where: { id } }) : entity === 'TransitAccountMapping' ? await this.prisma.transitAccountMapping.findUnique({ where: { id } }) : await this.prisma.payrollJournalDraft.findUnique({ where: { id } });
      if (!row) throw new NotFoundException('Registro no encontrado');
      await this.scope.assert([row.legalEntityId]);
    }
    return this.prisma.maintainerAudit.findMany({ where: { entity, entityId: id }, orderBy: { performedAt: 'desc' } });
  }
}
