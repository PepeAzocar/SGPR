import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { recordMaintainerAudit } from '../common/maintainer-audit/maintainer-audit.js';
import { EMPLOYER_LEGAL_CODES, INFORMATIVE_LEGAL_CODES } from '../payroll-run/system-concepts.js';
import { buildJournal, type AccountInfo, type ConceptInfo, type DetailIn, type ResultIn, type RuleInfo } from './journal-builder.js';

/**
 * CONTAB-01 — Plan de Cuentas en Tránsito, asociación contable de conceptos, mapeo financiero por empleador y
 * preasientos. Solo LEE resultados de nómina: no modifica liquidaciones, procesos, conceptos ni fórmulas, y
 * ningún cambio contable provoca recálculo. La auditoría va a la bitácora común (mantenedor_auditoria).
 */
type U = { email: string };
const NATURES = ['DEUDORA', 'ACREEDORA'];
const CLASSES = ['GASTO', 'PASIVO', 'ACTIVO', 'PUENTE'];
const IMPUTATIONS = ['CENTRO_COSTO', 'EMPLEADOR', 'TRABAJADOR'];
const ROLES = ['LIQUIDO_POR_PAGAR'];
const STATUSES = ['ACTIVE', 'INACTIVE'];
const JOURNAL_PROCESS_STATUSES = ['CALCULATED', 'APPROVED', 'CLOSED'];

export interface TransitAccountDto { code?: string; name?: string; description?: string | null; nature?: string; accountClass?: string; imputation?: string; systemRole?: string | null; validFrom?: string; validTo?: string | null; status?: string; reason?: string }
export interface FinancialAccountDto { legalEntityId?: string; code?: string; name?: string; description?: string | null; validFrom?: string; validTo?: string | null; status?: string; reason?: string }
export interface MappingDto { legalEntityId?: string; transitAccountId?: string; financialAccountId?: string; costCenterId?: string | null; laborRegimeId?: string | null; validFrom?: string; validTo?: string | null; status?: string; notes?: string | null; reason?: string }
export interface ConceptRuleDto { conceptId?: string; transitAccountId?: string; counterpartAccountId?: string | null; validFrom?: string; validTo?: string | null; status?: string; notes?: string | null; reason?: string }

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
        ...(q.q?.trim() ? { OR: [{ code: { contains: q.q.trim(), mode: 'insensitive' } }, { name: { contains: q.q.trim(), mode: 'insensitive' } }, { description: { contains: q.q.trim(), mode: 'insensitive' } }] } : {}),
        ...(on ? { validFrom: { lte: on }, OR: [{ validTo: null }, { validTo: { gte: on } }] } : {}),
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
    if (await this.prisma.transitAccount.findUnique({ where: { code } })) throw new ConflictException(`Ya existe la cuenta en tránsito ${code}`);
    const sameName = await this.prisma.transitAccount.findFirst({ where: { name: { equals: name, mode: 'insensitive' }, status: 'ACTIVE' } });
    if (sameName) throw new ConflictException(`Ya existe una cuenta activa con la denominación «${name}» (${sameName.code})`);
    if (systemRole && (await this.prisma.transitAccount.findFirst({ where: { systemRole, status: 'ACTIVE' } }))) throw new ConflictException('Ya existe una cuenta activa con el rol «Remuneraciones líquidas por pagar»');
    return guarded(() => this.prisma.$transaction(async (tx) => {
      const row = await tx.transitAccount.create({ data: { code, name, description, nature: dto.nature!, accountClass: dto.accountClass!, imputation: dto.imputation!, systemRole, validFrom, validTo, status: dto.status ?? 'ACTIVE', createdBy: u.email, updatedBy: u.email } });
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
    if (structural.length && usage.any) throw new ConflictException(`La cuenta ${cur.code} ya tiene asociaciones, mapeos o preasientos: su naturaleza, tipo e imputación no se modifican retroactivamente. Desactívela y cree una cuenta nueva`);
    const validFrom = dto.validFrom !== undefined ? day(dto.validFrom, 'Vigente desde', true)! : cur.validFrom;
    if (validFrom.getTime() !== cur.validFrom.getTime() && usage.any) throw new ConflictException('El inicio de vigencia de una cuenta con referencias no se modifica');
    const validTo = dto.validTo !== undefined ? day(dto.validTo, 'Vigente hasta') : cur.validTo;
    if (validTo && validTo < validFrom) throw new BadRequestException('La vigencia termina antes de comenzar');
    const status = dto.status ?? cur.status;
    const systemRole = dto.systemRole !== undefined ? dto.systemRole || null : cur.systemRole;
    const accountClass = dto.accountClass ?? cur.accountClass;
    if (systemRole === 'LIQUIDO_POR_PAGAR' && accountClass !== 'PASIVO' && accountClass !== 'PUENTE') throw new BadRequestException('La cuenta de remuneraciones líquidas por pagar debe ser de pasivo o puente');
    if (systemRole && status === 'ACTIVE' && (await this.prisma.transitAccount.findFirst({ where: { systemRole, status: 'ACTIVE', id: { not: id } } }))) throw new ConflictException('Ya existe otra cuenta activa con el rol «Remuneraciones líquidas por pagar»');
    // Desactivar o acortar la vigencia no puede dejar huérfanas las asociaciones o mapeos activos que la usan.
    if (status === 'INACTIVE' || (validTo && (!cur.validTo || validTo < cur.validTo))) {
      const limit = status === 'INACTIVE' ? null : validTo;
      const blocking = await this.prisma.payrollConceptAccountRule.findMany({ where: { status: 'ACTIVE', OR: [{ transitAccountId: id }, { counterpartAccountId: id }], ...(limit ? { OR: [{ validTo: null }, { validTo: { gt: limit } }] } : {}) }, select: { conceptId: true } });
      const maps = await this.prisma.transitAccountMapping.count({ where: { status: 'ACTIVE', transitAccountId: id, ...(limit ? { OR: [{ validTo: null }, { validTo: { gt: limit } }] } : {}) } });
      if (blocking.length || maps) {
        const codes = (await this.prisma.payrollConcept.findMany({ where: { id: { in: blocking.map((b) => b.conceptId) } }, select: { code: true } })).map((c) => c.code);
        throw new ConflictException(`La cuenta ${cur.code} está en uso${codes.length ? ` por los conceptos ${codes.join(', ')}` : ''}${maps ? ` y por ${maps} mapeo(s) financiero(s)` : ''}: cierre esas asociaciones antes de ${status === 'INACTIVE' ? 'desactivarla' : 'acortar su vigencia'}`);
      }
    }
    const data = {
      name: dto.name !== undefined ? text(dto.name, 150, 'Denominación', true)! : cur.name,
      description: dto.description !== undefined ? text(dto.description, 500, 'Descripción') : cur.description,
      nature: dto.nature ?? cur.nature, accountClass, imputation: dto.imputation ?? cur.imputation,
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

  // ── 4. Asociación contable de conceptos ────────────────────────────────────────────────────
  /** Estado contable de cada concepto a una fecha: CONFIGURADO, PENDIENTE (sin asociación vigente) o NO_CONTABILIZABLE. */
  async conceptStatus(on?: string) {
    const at = day(on, 'Fecha') ?? new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z');
    const [concepts, rules, accounts] = await Promise.all([
      this.prisma.payrollConcept.findMany({ select: { id: true, code: true, name: true, type: true, category: true, isSystem: true, isActive: true, isLibraryModel: true, isEmployerContribution: true, debitAccount: true, creditAccount: true, clearingAccount: true }, orderBy: { code: 'asc' } }),
      this.prisma.payrollConceptAccountRule.findMany({ where: { status: 'ACTIVE' }, orderBy: { validFrom: 'desc' } }),
      this.prisma.transitAccount.findMany({ select: { id: true, code: true, name: true, status: true } }),
    ]);
    const acc = (id: string | null) => (id ? accounts.find((a) => a.id === id) ?? null : null);
    return concepts.map((c) => {
      const accountable = PayrollAccountingService.accountable(c);
      const rule = rules.find((r) => r.conceptId === c.id && vigenteAt(r, at)) ?? null;
      const future = !rule ? rules.find((r) => r.conceptId === c.id && r.validFrom > at) ?? null : null;
      return { ...c, accountable, employerContribution: PayrollAccountingService.employer(c),
        accountingStatus: !accountable ? 'NO_CONTABILIZABLE' : rule ? 'CONFIGURADO' : 'PENDIENTE',
        rule: rule ? { ...rule, validFrom: iso(rule.validFrom), validTo: iso(rule.validTo), transitAccount: acc(rule.transitAccountId), counterpartAccount: acc(rule.counterpartAccountId) } : null,
        nextRule: future ? { id: future.id, validFrom: iso(future.validFrom) } : null };
    });
  }

  async conceptRules(conceptId: string) {
    const c = await this.prisma.payrollConcept.findUnique({ where: { id: conceptId }, select: { id: true, code: true, name: true, type: true, category: true, isLibraryModel: true, isEmployerContribution: true } });
    if (!c) throw new NotFoundException('Concepto no encontrado');
    const rules = await this.prisma.payrollConceptAccountRule.findMany({ where: { conceptId }, orderBy: { validFrom: 'desc' } });
    const accounts = await this.prisma.transitAccount.findMany({ where: { id: { in: rules.flatMap((r) => [r.transitAccountId, r.counterpartAccountId]).filter((x): x is string => !!x) } }, select: { id: true, code: true, name: true } });
    const liquid = await this.prisma.transitAccount.findFirst({ where: { systemRole: 'LIQUIDO_POR_PAGAR', status: 'ACTIVE' }, select: { id: true, code: true, name: true } });
    const employer = PayrollAccountingService.employer(c);
    return { concept: c, accountable: PayrollAccountingService.accountable(c), employerContribution: employer,
      ownSide: employer || c.type === 'EARNING' ? 'DEBE' : 'HABER', defaultCounterpart: employer ? null : liquid,
      rules: rules.map((r) => ({ ...r, validFrom: iso(r.validFrom), validTo: iso(r.validTo), transitAccount: accounts.find((a) => a.id === r.transitAccountId) ?? null, counterpartAccount: accounts.find((a) => a.id === r.counterpartAccountId) ?? null })) };
  }

  async createRule(dto: ConceptRuleDto, u: U) {
    if (!dto.conceptId || !dto.transitAccountId) throw new BadRequestException('Indique el concepto y la cuenta en tránsito');
    const c = await this.prisma.payrollConcept.findUnique({ where: { id: dto.conceptId } });
    if (!c) throw new BadRequestException('Concepto inexistente');
    if (!PayrollAccountingService.accountable(c)) throw new BadRequestException(`${c.code} no es contabilizable (línea informativa o modelo de la biblioteca)`);
    const validFrom = day(dto.validFrom, 'Vigente desde', true)!; const validTo = day(dto.validTo, 'Vigente hasta');
    if (validTo && validTo < validFrom) throw new BadRequestException('La vigencia termina antes de comenzar');
    const employer = PayrollAccountingService.employer(c);
    const own = await this.prisma.transitAccount.findUnique({ where: { id: dto.transitAccountId } });
    if (!own || own.status !== 'ACTIVE') throw new BadRequestException('La cuenta en tránsito no existe o está inactiva');
    if (!covers(own, validFrom, validTo)) throw new BadRequestException(`La vigencia de la asociación excede la de la cuenta ${own.code} (${iso(own.validFrom)} → ${iso(own.validTo) ?? 'sin término'})`);
    const counterpartId = dto.counterpartAccountId || null;
    let counter: typeof own | null = null;
    if (counterpartId) {
      if (counterpartId === own.id) throw new BadRequestException('La contrapartida debe ser distinta de la cuenta del concepto');
      counter = await this.prisma.transitAccount.findUnique({ where: { id: counterpartId } });
      if (!counter || counter.status !== 'ACTIVE') throw new BadRequestException('La cuenta de contrapartida no existe o está inactiva');
      if (!covers(counter, validFrom, validTo)) throw new BadRequestException(`La vigencia de la asociación excede la de la contrapartida ${counter.code}`);
    } else if (employer) throw new BadRequestException(`${c.code} es un aporte de cargo del empleador: indique la contrapartida (pasivo por pagar)`);
    // Coherencia de Debe y Haber con el tipo de cuenta.
    if (!employer && c.type === 'EARNING' && own.accountClass === 'PASIVO') throw new BadRequestException(`${c.code} es un haber: su cuenta (Debe) no puede ser de pasivo`);
    if (!employer && c.type === 'DEDUCTION' && own.accountClass === 'GASTO') throw new BadRequestException(`${c.code} es un descuento del trabajador: su cuenta (Haber) no puede ser de gasto`);
    if (employer && own.accountClass === 'PASIVO') throw new BadRequestException(`${c.code} es un aporte del empleador: la cuenta del concepto (Debe) es el gasto; el pasivo va en la contrapartida`);
    if (employer && counter?.accountClass === 'GASTO') throw new BadRequestException(`${c.code}: la contrapartida (Haber) de un aporte del empleador no puede ser de gasto`);
    return guarded(() => this.prisma.$transaction(async (tx) => {
      const prev = await tx.payrollConceptAccountRule.findFirst({ where: { conceptId: c.id, status: 'ACTIVE', validFrom: { lt: validFrom }, OR: [{ validTo: null }, { validTo: { gte: validFrom } }] } });
      if (prev) {
        await this.assertNotUsedAfter(tx, { ruleId: prev.id }, prevDay(validFrom));
        const closed = await tx.payrollConceptAccountRule.update({ where: { id: prev.id }, data: { validTo: prevDay(validFrom), updatedBy: u.email } });
        await recordMaintainerAudit(tx, { entity: 'PayrollConceptAccountRule', entityId: prev.id, action: 'CIERRE_VERSION', before: prev, after: closed, reason: 'Nueva versión de la asociación', performedBy: u.email });
      }
      const row = await tx.payrollConceptAccountRule.create({ data: { conceptId: c.id, transitAccountId: own.id, counterpartAccountId: counterpartId, validFrom, validTo, status: 'ACTIVE', notes: text(dto.notes, 300, 'Notas'), createdBy: u.email, updatedBy: u.email } });
      await recordMaintainerAudit(tx, { entity: 'PayrollConceptAccountRule', entityId: row.id, action: 'CREACION', after: { ...row, conceptCode: c.code, transitAccountCode: own.code, counterpartAccountCode: counter?.code ?? null }, reason: dto.reason ?? null, performedBy: u.email });
      return row;
    }));
  }

  async updateRule(id: string, dto: ConceptRuleDto, u: U) {
    const cur = await this.prisma.payrollConceptAccountRule.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Asociación no encontrada');
    const fixed = (['conceptId', 'transitAccountId', 'counterpartAccountId'] as const).filter((k) => dto[k] !== undefined && (dto[k] || null) !== cur[k]);
    if (fixed.length || (dto.validFrom !== undefined && dto.validFrom !== iso(cur.validFrom))) throw new BadRequestException('Una asociación contable no se modifica retroactivamente: ciérrela (vigencia hasta) y registre una nueva versión');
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
    const drafts = await this.prisma.payrollJournalDraft.findMany({ where: { processId: { in: rows.map((r) => r.id) }, status: { not: 'REEMPLAZADO' } }, select: { processId: true, id: true, version: true, status: true, readyForPosting: true } });
    return rows.map((p) => ({ id: p.id, type: p.type, status: p.status, correctionNumber: p.correctionNumber, legalEntityId: p.legalEntityId, legalEntity: p.legalEntity, period: p.payrollPeriod, laborRegime: p.laborRegime, journal: drafts.find((d) => d.processId === p.id) ?? null }));
  }

  private async assemble(processId: string) {
    const p = await this.prisma.payrollProcess.findUnique({ where: { id: processId }, include: { payrollPeriod: true } });
    if (!p) throw new NotFoundException('Proceso de nómina no encontrado');
    await this.scope.assert([p.legalEntityId]);
    if (!JOURNAL_PROCESS_STATUSES.includes(p.status)) throw new BadRequestException(`El proceso está en estado ${p.status}: los preasientos se preparan desde procesos calculados, aprobados o cerrados`);
    const ref = p.payrollPeriod.referenceDate ?? new Date(Date.UTC(p.payrollPeriod.year, p.payrollPeriod.month, 0));
    const refDay = new Date(ref.toISOString().slice(0, 10) + 'T00:00:00.000Z');
    const results = await this.prisma.payrollResult.findMany({
      where: { processId: p.id, isCurrent: true, status: { not: 'CANCELLED' } },
      include: { details: true, contracts: { select: { contractId: true, costCenterId: true, isPrimary: true } }, parent: { include: { details: true, contracts: { select: { contractId: true, costCenterId: true, isPrimary: true } } } } },
      orderBy: { id: 'asc' },
    });
    const fallbackCc = await this.prisma.contract.findMany({ where: { id: { in: results.map((r) => r.contractId) } }, select: { id: true, costCenterId: true } });
    const toDetail = (d: (typeof results)[number]['details'][number]): DetailIn => ({ conceptId: d.conceptId, conceptType: d.conceptType, amount: Number(d.amount), employerCost: d.employerCost, informative: d.informative, contractId: d.contractId });
    const input: ResultIn[] = results.map((r) => ({
      id: r.id, employeeId: r.employeeId, netAmount: Number(r.netAmount),
      contracts: r.contracts.length ? r.contracts : [{ contractId: r.contractId, costCenterId: fallbackCc.find((k) => k.id === r.contractId)?.costCenterId ?? null, isPrimary: true }],
      details: r.details.map(toDetail),
      // Solo una corrección calculada en modo COMPLETO necesita restar la liquidación reemplazada; en modo DIFERENCIA
      // (el del asistente de correcciones) las líneas ya son la diferencia.
      parent: r.resultType === 'CORRECTION' && r.calculationMode === 'FULL' && r.parent && r.parent.processId !== r.processId
        ? { netAmount: Number(r.parent.netAmount), contracts: r.parent.contracts, details: r.parent.details.map(toDetail) } : null,
    }));
    const conceptIds = [...new Set(results.flatMap((r) => [...r.details, ...(r.parent?.details ?? [])].map((d) => d.conceptId)))];
    const [conceptRows, rules, accounts, maps] = await Promise.all([
      this.prisma.payrollConcept.findMany({ where: { id: { in: conceptIds } }, select: { id: true, code: true, type: true, category: true, isLibraryModel: true } }),
      this.prisma.payrollConceptAccountRule.findMany({ where: { conceptId: { in: conceptIds }, status: 'ACTIVE', validFrom: { lte: refDay }, OR: [{ validTo: null }, { validTo: { gte: refDay } }] } }),
      this.prisma.transitAccount.findMany(),
      this.prisma.transitAccountMapping.findMany({ where: { legalEntityId: p.legalEntityId, status: 'ACTIVE', validFrom: { lte: refDay }, OR: [{ validTo: null }, { validTo: { gte: refDay } }] } }),
    ]);
    const fins = await this.prisma.financialAccount.findMany({ where: { id: { in: maps.map((m) => m.financialAccountId) } } });
    const concepts = new Map<string, ConceptInfo>(conceptRows.map((c) => [c.id, { id: c.id, code: c.code, type: c.type, category: c.category, accountable: PayrollAccountingService.accountable(c) }]));
    const accMap = new Map<string, AccountInfo>(accounts.filter((a) => vigenteAt(a, refDay)).map((a) => [a.id, { id: a.id, code: a.code, imputation: a.imputation as AccountInfo['imputation'], usable: true }]));
    const ruleMap = new Map<string, RuleInfo>();
    for (const r of rules) {
      // Una regla cuya cuenta ya no está vigente a la fecha del período no se aplica (queda pendiente).
      if (!accMap.has(r.transitAccountId) || (r.counterpartAccountId && !accMap.has(r.counterpartAccountId))) continue;
      ruleMap.set(r.conceptId, { id: r.id, conceptId: r.conceptId, transitAccountId: r.transitAccountId, counterpartAccountId: r.counterpartAccountId });
    }
    const liquid = accounts.find((a) => a.systemRole === 'LIQUIDO_POR_PAGAR' && vigenteAt(a, refDay)) ?? null;
    const resolveFinancial = (transitAccountId: string, costCenterId: string | null) => {
      const cands = maps.filter((m) => m.transitAccountId === transitAccountId && (m.costCenterId === null || m.costCenterId === costCenterId) && (m.laborRegimeId === null || m.laborRegimeId === p.laborRegimeId));
      // Precedencia: centro de costo + régimen > centro de costo > régimen > general.
      const score = (m: (typeof cands)[number]) => (m.costCenterId ? 2 : 0) + (m.laborRegimeId ? 1 : 0);
      const best = cands.sort((a, b) => score(b) - score(a))[0];
      const fa = best ? fins.find((f) => f.id === best.financialAccountId) : null;
      return fa && vigenteAt(fa, refDay) ? { id: fa.id, code: fa.code } : null;
    };
    const out = buildJournal({ results: input, concepts, accounts: accMap, rules: ruleMap, liquidAccountId: liquid?.id ?? null, resolveFinancial });
    return { process: p, refDay, out, resultCount: results.length };
  }

  /** Vista previa sin registrar (no escribe nada). */
  async preview(processId: string) {
    const { process, refDay, out, resultCount } = await this.assemble(processId);
    return { processId: process.id, legalEntityId: process.legalEntityId, referenceDate: iso(refDay), resultCount, ...out };
  }

  /** Genera (o reutiliza, si nada cambió) la versión vigente del preasiento del proceso. Idempotente. */
  async generate(processId: string, u: U) {
    const { process: p, refDay, out, resultCount } = await this.assemble(processId);
    return guarded(() => this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'contab:' + p.id}))`;
      const last = await tx.payrollJournalDraft.findFirst({ where: { processId: p.id }, orderBy: { version: 'desc' } });
      if (last && last.status !== 'REEMPLAZADO' && last.fingerprint === out.fingerprint) return { draft: last, unchanged: true };
      if (last && last.status !== 'REEMPLAZADO') await tx.payrollJournalDraft.update({ where: { id: last.id }, data: { status: 'REEMPLAZADO', supersededAt: new Date() } });
      const draft = await tx.payrollJournalDraft.create({ data: {
        processId: p.id, legalEntityId: p.legalEntityId, payrollPeriodId: p.payrollPeriodId, laborRegimeId: p.laborRegimeId, processType: p.type, correctionNumber: p.correctionNumber, referenceDate: refDay,
        version: (last?.version ?? 0) + 1, status: 'BORRADOR', fingerprint: out.fingerprint, resultCount, totalDebit: out.totalDebit, totalCredit: out.totalCredit, netFromResults: out.netFromResults, netFromJournal: out.netFromJournal,
        isBalanced: out.isBalanced, pendingConcepts: out.pendingConcepts.length, pendingTransitLines: out.pendingTransitLines, pendingFinancialLines: out.pendingFinancialLines, readyForPosting: out.readyForPosting,
        issues: out.issues as Prisma.InputJsonValue, generatedBy: u.email,
      } });
      if (out.lines.length) await tx.payrollJournalDraftLine.createMany({ data: out.lines.map((l) => ({ draftId: draft.id, ...l })) });
      await recordMaintainerAudit(tx, { entity: 'PayrollJournalDraft', entityId: draft.id, action: 'GENERACION', after: { processId: p.id, version: draft.version, totalDebit: out.totalDebit, totalCredit: out.totalCredit, readyForPosting: out.readyForPosting, replaced: last?.status !== 'REEMPLAZADO' ? last?.id ?? null : null }, performedBy: u.email });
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
    const [ccs, emps, tas] = await Promise.all([
      this.prisma.costCenter.findMany({ where: { id: { in: lines.map((l) => l.costCenterId).filter((x): x is string => !!x) } }, select: { id: true, code: true, name: true } }),
      this.prisma.employee.findMany({ where: { id: { in: lines.map((l) => l.employeeId).filter((x): x is string => !!x) } }, select: { id: true, rut: true, firstName: true, lastName: true } }),
      this.prisma.transitAccount.findMany({ where: { id: { in: lines.map((l) => l.transitAccountId).filter((x): x is string => !!x) } }, select: { id: true, code: true, name: true } }),
    ]);
    // Agrupación por cuenta en tránsito (resumen de cuadratura).
    const byAccount = new Map<string, { code: string | null; name: string | null; debit: number; credit: number; pending: boolean }>();
    for (const l of lines) {
      const k = l.transitAccountId ?? '—';
      const cur = byAccount.get(k) ?? { code: l.transitAccountCode, name: tas.find((t) => t.id === l.transitAccountId)?.name ?? 'Pendiente de asociación', debit: 0, credit: 0, pending: false };
      if (l.side === 'DEBE') cur.debit += Number(l.amount); else cur.credit += Number(l.amount);
      if (l.pendingReason) cur.pending = true;
      byAccount.set(k, cur);
    }
    return { ...d, referenceDate: iso(d.referenceDate), lines: lines.map((l) => ({ ...l, costCenter: ccs.find((c) => c.id === l.costCenterId) ?? null, employee: emps.find((e) => e.id === l.employeeId) ?? null, transitAccountName: tas.find((t) => t.id === l.transitAccountId)?.name ?? null })),
      summary: [...byAccount.values()].map((s) => ({ ...s, debit: Math.round(s.debit * 100) / 100, credit: Math.round(s.credit * 100) / 100 })) };
  }

  /** «Listo para contabilizar»: exige cuadratura y todas las líneas con cuenta en tránsito y cuenta financiera. NO contabiliza. */
  async validate(id: string, u: U) {
    const d = await this.prisma.payrollJournalDraft.findUnique({ where: { id } });
    if (!d) throw new NotFoundException('Preasiento no encontrado');
    await this.scope.assert([d.legalEntityId]);
    if (d.status !== 'BORRADOR') throw new ConflictException(`El preasiento está ${d.status}: solo se valida un borrador vigente`);
    if (d.generatedBy === u.email) throw new ForbiddenException('Segregación de funciones: quien generó el preasiento no puede validarlo');
    if (!d.isBalanced || !d.readyForPosting) throw new ConflictException(`No se puede validar: ${(d.issues as string[]).join(' · ') || 'el preasiento tiene pendientes'}`);
    // Debe seguir reflejando los resultados y la configuración actuales (si cambiaron, se regenera primero).
    const now = await this.assemble(d.processId);
    if (now.out.fingerprint !== d.fingerprint) throw new ConflictException('Los resultados o la configuración contable cambiaron desde que se generó: genere una nueva versión antes de validar');
    return guarded(() => this.prisma.$transaction(async (tx) => {
      const row = await tx.payrollJournalDraft.update({ where: { id }, data: { status: 'VALIDADO', validatedBy: u.email, validatedAt: new Date() } });
      await recordMaintainerAudit(tx, { entity: 'PayrollJournalDraft', entityId: id, action: 'VALIDACION', before: { status: d.status }, after: { status: row.status }, performedBy: u.email });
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

