import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { recordMaintainerAudit } from '../common/maintainer-audit/maintainer-audit.js';
import { describeLocks, LOCK_RESULT_SELECT, toLocks } from '../common/maintainer-audit/payroll-locks.js';
import { addDays, dayOf, fmt, overlapping, parseDay, toDate } from '../employee-afp/afp-rules.js';
import { RegularPayrollService } from '../payroll-run/regular-payroll.service.js';
import type { Outcome } from '../payroll-run/calculation-types.js';
import type { CorrectEmployeePensionSavingDto, CreateEmployeePensionSavingDto, ReasonDto, SimulateRegimeDto, StatusChangeDto } from './dto/create-employee-pension-saving.dto.js';

type Tx = Prisma.TransactionClient;
type Row = Prisma.EmployeePensionSavingGetPayload<object>;
type Db = Tx | PrismaService;
const ENTITY = 'EmployeePensionSaving';
const VALID: Array<'ACTIVE' | 'SUSPENDED' | 'FINISHED'> = ['ACTIVE', 'SUSPENDED', 'FINISHED'];
const N = (v: unknown) => (v === null || v === undefined ? null : Number(v));

const snapshot = (r: Row) => ({
  productType: r.productType, institutionId: r.institutionId, taxRegime: r.taxRegime, contributionMode: r.contributionMode, amount: N(r.amount), percentage: N(r.percentage),
  currency: r.currency, fundType: r.fundType, effectiveFrom: dayOf(r.effectiveFrom), effectiveTo: r.effectiveTo ? dayOf(r.effectiveTo) : null, status: r.status,
  payrollDeduction: r.payrollDeduction, contractNumber: r.contractNumber, notes: r.notes,
});
const MATERIAL = ['institutionId', 'taxRegime', 'contributionMode', 'amount', 'percentage', 'currency', 'fundType', 'effectiveFrom', 'effectiveTo', 'payrollDeduction'] as const;
const interval = (r: Row) => ({ id: r.id, from: dayOf(r.effectiveFrom), to: r.effectiveTo ? dayOf(r.effectiveTo) : null });
const counts = (r: Row) => !(r.status === 'FINISHED' && r.effectiveTo?.getTime() === r.effectiveFrom.getTime());

interface Terms { productType: string; taxRegime: string | null; contributionMode: string; amount: number | null; percentage: number | null }

/** Reglas de coherencia del producto: las mismas que luego exige CT-07. */
export function termsErrors(t: Terms): string[] {
  const e: string[] = [];
  if ((t.productType === 'APV' || t.productType === 'COTIZACION_VOLUNTARIA') && t.taxRegime !== 'A' && t.taxRegime !== 'B') e.push('Indique el régimen tributario (A o B): sin él la nómina queda bloqueada');
  if (t.contributionMode === 'MONTO' && !(Number(t.amount) > 0)) e.push('Indique un monto mayor a cero');
  if (t.contributionMode === 'PORCENTAJE' && !(Number(t.percentage) > 0)) e.push('Indique un porcentaje mayor a cero');
  return e;
}

/** Primer y último período (AAAA-MM) de un día civil, para comparar contra los usos en nómina. */
const monthOf = (d: string) => d.slice(0, 7);

/**
 * Productos de ahorro previsional voluntario. Un producto usado en una liquidación cerrada o en un
 * proceso aprobado no cambia sus términos; suspender y reactivar crean tramos para no reescribir el
 * pasado. Toda operación queda en la bitácora común con usuario, valores y motivo.
 */
@Injectable()
export class EmployeePensionSavingsService {
  constructor(
    private prisma: PrismaService,
    private outbox: IntegrationOutboxService,
    private payroll: RegularPayrollService,
    private scope: EmployerScopeService,
  ) {}

  private emit(tx: Tx, row: { id: string; employeeId: string; effectiveFrom: Date; effectiveTo: Date | null; updatedAt?: Date }, operation: 'CREATE' | 'UPDATE' | 'DELETE', from?: Date) {
    return this.outbox.record(tx, {
      aggregateId: row.employeeId, sourceType: 'PENSION_SAVING', sourceTable: ENTITY, sourceId: row.id, operation,
      effectiveFrom: from && from < row.effectiveFrom ? from : row.effectiveFrom, effectiveTo: row.effectiveTo, version: row.updatedAt ?? null,
    });
  }

  private audit(tx: Tx, r: { id: string; employeeId: string }, action: string, by: string, before: unknown, after: unknown, reason: string | null) {
    return recordMaintainerAudit(tx, { entity: ENTITY, entityId: r.id, employeeId: r.employeeId, action, before, after, reason, performedBy: by });
  }

  private lock(tx: Tx, employeeId: string) {
    return tx.$executeRaw`select pg_advisory_xact_lock(hashtext(${`apv:${employeeId}`}))`;
  }

  /** Tramos creados por una regularización que sigue en curso: no se tocan hasta concluirla. */
  private async regularizationHolds(ids: string[]) {
    // Tolera una base aún sin la migración de regularización: sin esa tabla no hay tramos retenidos.
    return this.prisma.payrollRegularization.findMany({ where: { newRecordIds: { hasSome: ids }, status: { in: ['APLICADA', 'EN_CORRECCION', 'EN_CONCILIACION'] } }, select: { number: true, newRecordIds: true } }).catch(() => []);
  }

  private async assertNotHeld(id: string) {
    const [h] = await this.regularizationHolds([id]);
    if (h) throw new ConflictException(`Este tramo pertenece a la Regularización N° ${h.number}, que sigue en curso: no se modifica hasta concluirla`);
  }

  /** Uso real del producto en la nómina: líneas calculadas cuyo origen es este registro. */
  private async usage(db: Db, id: string) {
    const lines = await db.payrollResultDetail.findMany({
      where: { sourceRecordId: id, payrollResult: { OR: [{ status: 'FINAL' }, { isCurrent: true }] } },
      select: { payrollResult: { select: LOCK_RESULT_SELECT } },
    });
    const label = (p: { year: number; month: number }) => `${p.year}-${String(p.month).padStart(2, '0')}`;
    const closed = new Set<string>(), approved = new Set<string>(), usedMonths = new Set<string>();
    for (const { payrollResult: r } of lines) {
      const m = label(r.payrollPeriod);
      usedMonths.add(m);
      if (r.status === 'FINAL' || r.process?.status === 'CLOSED') closed.add(m);
      else if (r.process?.status === 'APPROVED' || r.process?.paymentLockedAt) approved.add(r.process?.type === 'CORRECTION' ? `${m} (Corrección N° ${r.process.correctionNumber})` : m);
    }
    const locks = toLocks(lines.map((l) => l.payrollResult));
    return { used: lines.length > 0, usedMonths: [...usedMonths], closed: [...closed], approved: [...approved], locks };
  }

  private static mapError(e: unknown): never {
    const err = e as { code?: string; message?: string; meta?: unknown };
    const text = `${err.message ?? ''} ${JSON.stringify(err.meta ?? '')}`;
    if (/EmployeePensionSaving_sin_traslape/.test(text)) throw new ConflictException('La vigencia se superpone con otro producto del mismo tipo');
    if (/EmployeePensionSaving_vigencia_ordenada/.test(text)) throw new BadRequestException('«Vigente hasta» no puede ser anterior a «Vigente desde»');
    if (err.code === 'P2003') throw new BadRequestException('La institución o el colaborador indicado no existe');
    if (err.code === 'P2025') throw new NotFoundException('Producto de ahorro previsional no encontrado');
    throw e;
  }

  private present(r: Row & { institution?: { id: string; name: string } | null }) {
    return { id: r.id, employeeId: r.employeeId, institution: r.institution ? { id: r.institution.id, name: r.institution.name } : null, ...snapshot(r), createdAt: r.createdAt, updatedAt: r.updatedAt };
  }

  private static normalize<T extends Terms & { currency?: string | null }>(t: T): T {
    return { ...t, taxRegime: t.productType === 'APV' || t.productType === 'COTIZACION_VOLUNTARIA' ? t.taxRegime : null, amount: t.contributionMode === 'MONTO' ? t.amount : null, percentage: t.contributionMode === 'PORCENTAJE' ? t.percentage : null };
  }

  async create(dto: CreateEmployeePensionSavingDto, by: string) {
    const from = parseDay(dto.effectiveFrom, 'Vigente desde');
    const terms = EmployeePensionSavingsService.normalize({ productType: dto.productType, taxRegime: dto.taxRegime ?? null, contributionMode: dto.contributionMode, amount: dto.amount ?? null, percentage: dto.percentage ?? null });
    const errs = termsErrors(terms);
    if (errs.length) throw new BadRequestException(errs);
    const institution = await this.prisma.afpEntity.findUnique({ where: { id: dto.institutionId } });
    if (!institution) throw new BadRequestException('La institución indicada no existe');
    if (!institution.isActive) throw new ConflictException(`La institución ${institution.name} está desactivada`);
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, dto.employeeId);
        const rows = (await tx.employeePensionSaving.findMany({ where: { employeeId: dto.employeeId, productType: dto.productType, status: { in: VALID } }, orderBy: { effectiveFrom: 'asc' } })).filter(counts);
        const later = rows.find((r) => dayOf(r.effectiveFrom) >= from);
        if (later) throw new ConflictException(`Ya existe un producto ${dto.productType} que rige desde el ${fmt(dayOf(later.effectiveFrom))}. Un cambio con fecha igual o anterior debe registrarse con «Editar» (con motivo).`);
        const prev = rows.find((r) => !r.effectiveTo || dayOf(r.effectiveTo) >= from) ?? null;
        if (prev && prev.institutionId === dto.institutionId && prev.taxRegime === terms.taxRegime && prev.contributionMode === terms.contributionMode && N(prev.amount) === terms.amount && N(prev.percentage) === terms.percentage) {
          throw new ConflictException(`Registro duplicado: el producto ya existe con las mismas condiciones desde el ${fmt(dayOf(prev.effectiveFrom))}`);
        }
        if (prev) {
          const before = snapshot(prev);
          const upd = await tx.employeePensionSaving.update({ where: { id: prev.id }, data: { effectiveTo: toDate(addDays(from, -1)), status: 'FINISHED' } });
          await this.audit(tx, prev, 'CIERRE_AUTOMATICO', by, before, snapshot(upd), `Nuevo ${dto.productType} con vigencia desde ${fmt(from)}`);
          await this.emit(tx, upd, 'UPDATE');
        }
        const created = await tx.employeePensionSaving.create({
          data: { employeeId: dto.employeeId, productType: dto.productType, institutionId: dto.institutionId, taxRegime: terms.taxRegime, contributionMode: dto.contributionMode, amount: terms.amount, percentage: terms.percentage, currency: dto.currency ?? 'CLP', fundType: dto.fundType ?? null, effectiveFrom: toDate(from), payrollDeduction: dto.payrollDeduction ?? true, contractNumber: dto.contractNumber ?? null, notes: dto.notes ?? null },
        });
        await this.audit(tx, created, 'ALTA', by, null, snapshot(created), null);
        await this.emit(tx, created, 'CREATE');
        return { ...this.present(created), closedPrevious: prev ? { id: prev.id, effectiveTo: addDays(from, -1) } : null };
      });
    } catch (e) { EmployeePensionSavingsService.mapError(e); }
  }

  async findAll(employeeId?: string) {
    const rows = await this.prisma.employeePensionSaving.findMany({ where: { employeeId }, include: { institution: { select: { id: true, name: true } } }, orderBy: [{ effectiveFrom: 'asc' }, { createdAt: 'asc' }] });
    const audits = await this.prisma.maintainerAudit.groupBy({ by: ['entityId'], where: { entity: ENTITY, entityId: { in: rows.map((r) => r.id) } }, _count: { _all: true } });
    const held = await this.regularizationHolds(rows.map((r) => r.id));
    return Promise.all(rows.map(async (r) => {
      const u = await this.usage(this.prisma, r.id);
      return { ...this.present(r), payrollLocks: r.status === 'ANNULLED' || r.status === 'REGULARIZED' ? [] : u.locks, protectedPeriods: u.closed, approvedIn: u.approved, regularizationHold: held.find((h) => h.newRecordIds.includes(r.id))?.number ?? null, usedMonths: u.usedMonths, removable: !u.used, auditCount: audits.find((a) => a.entityId === r.id)?._count._all ?? 0 };
    }));
  }

  async findOne(id: string) {
    const r = await this.prisma.employeePensionSaving.findUnique({ where: { id }, include: { institution: { select: { id: true, name: true } } } });
    if (!r) throw new NotFoundException('Producto de ahorro previsional no encontrado');
    return this.present(r);
  }

  auditTrail(id: string) {
    return this.prisma.maintainerAudit.findMany({ where: { entity: ENTITY, entityId: id }, orderBy: { performedAt: 'asc' } });
  }

  private static overlapError(id: string, next: { from: string; to: string | null }, others: Array<{ id: string; from: string; to: string | null }>) {
    const clash = overlapping({ id, ...next }, others);
    if (clash.length) throw new ConflictException(`La vigencia ${fmt(next.from)} – ${fmt(next.to)} se superpone con: ${clash.map((c) => `${fmt(c.from)} – ${fmt(c.to)}`).join('; ')}. Corrija primero el otro registro.`);
  }

  private async others(tx: Tx, cur: Row, excluded: string[]) {
    return (await tx.employeePensionSaving.findMany({ where: { employeeId: cur.employeeId, productType: cur.productType, status: { in: VALID }, id: { notIn: excluded } } })).filter(counts).map(interval);
  }

  async correct(id: string, dto: CorrectEmployeePensionSavingDto, by: string) {
    await this.assertNotHeld(id);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const cur = await tx.employeePensionSaving.findUnique({ where: { id } });
        if (!cur) throw new NotFoundException('Producto de ahorro previsional no encontrado');
        await this.lock(tx, cur.employeeId);
        if (cur.status === 'ANNULLED') throw new ConflictException('El producto está anulado: no se corrige');
        const before = snapshot(cur);
        const merged = {
          productType: cur.productType as string,
          institutionId: dto.institutionId ?? before.institutionId,
          taxRegime: dto.taxRegime !== undefined ? dto.taxRegime : before.taxRegime,
          contributionMode: (dto.contributionMode ?? before.contributionMode) as string,
          amount: dto.amount !== undefined ? dto.amount : before.amount,
          percentage: dto.percentage !== undefined ? dto.percentage : before.percentage,
          currency: dto.currency ?? before.currency,
          fundType: dto.fundType !== undefined ? dto.fundType : before.fundType,
          effectiveFrom: dto.effectiveFrom !== undefined ? parseDay(dto.effectiveFrom, 'Vigente desde') : before.effectiveFrom,
          effectiveTo: dto.effectiveTo === null ? null : dto.effectiveTo !== undefined ? parseDay(dto.effectiveTo, 'Vigente hasta') : before.effectiveTo,
          payrollDeduction: dto.payrollDeduction ?? before.payrollDeduction,
        };
        const next = EmployeePensionSavingsService.normalize(merged);
        const contractNumber = dto.contractNumber !== undefined ? dto.contractNumber : cur.contractNumber;
        const notes = dto.notes !== undefined ? dto.notes : cur.notes;
        if (next.effectiveTo && next.effectiveTo < next.effectiveFrom) throw new BadRequestException(`«Vigente hasta» (${fmt(next.effectiveTo)}) no puede ser anterior a «Vigente desde» (${fmt(next.effectiveFrom)})`);
        const errs = termsErrors(next);
        if (errs.length) throw new BadRequestException(errs);
        if (dto.institutionId && dto.institutionId !== before.institutionId) {
          const inst = await tx.afpEntity.findUnique({ where: { id: dto.institutionId } });
          if (!inst) throw new BadRequestException('La institución indicada no existe');
          if (!inst.isActive) throw new ConflictException(`La institución ${inst.name} está desactivada`);
        }
        const changed = MATERIAL.filter((k) => next[k] !== before[k]);
        if (!changed.length && contractNumber === cur.contractNumber && notes === cur.notes) throw new BadRequestException('No hay cambios que corregir');
        if (changed.length) {
          const u = await this.usage(tx, id);
          if (u.closed.length) throw new ConflictException(`El producto está protegido por: ${describeLocks(u.locks.filter((l) => l.state === 'CLOSED'))}. Solo se pueden corregir sus observaciones. Un cambio futuro se registra como producto nuevo desde el primer período abierto.`);
          if (u.approved.length) throw new ConflictException(`El producto se usó en una nómina aprobada (${u.approved.join(', ')}): cambiarlo la dejaría desalineada, y una nómina aprobada solo puede cerrarse: no admite anulación ni vuelta a revisión. Use «Simular régimen» para evaluar el efecto; para cambiarlo a futuro, agregue un producto nuevo desde el primer período abierto.`);
        }
        EmployeePensionSavingsService.overlapError(id, { from: next.effectiveFrom, to: next.effectiveTo }, await this.others(tx, cur, [id]));
        const status = next.effectiveTo ? 'FINISHED' : cur.status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE';
        const upd = await tx.employeePensionSaving.update({
          where: { id },
          data: { institutionId: next.institutionId, taxRegime: next.taxRegime, contributionMode: next.contributionMode as Row['contributionMode'], amount: next.amount, percentage: next.percentage, currency: next.currency, fundType: next.fundType, effectiveFrom: toDate(next.effectiveFrom), effectiveTo: next.effectiveTo ? toDate(next.effectiveTo) : null, payrollDeduction: next.payrollDeduction, contractNumber, notes, status },
        });
        await this.audit(tx, upd, 'CORRECCION', by, before, snapshot(upd), dto.reason.trim());
        await this.emit(tx, upd, 'UPDATE', cur.effectiveFrom);
        return this.present(upd);
      });
    } catch (e) { EmployeePensionSavingsService.mapError(e); }
  }

  /**
   * Suspende o reactiva desde una fecha. Si hay días previos, el tramo actual se cierra el día anterior y
   * se abre uno nuevo con el estado pedido; así los períodos ya calculados conservan el descuento original.
   */
  async changeStatus(id: string, target: 'ACTIVE' | 'SUSPENDED', dto: StatusChangeDto, by: string) {
    const from = parseDay(dto.from, target === 'SUSPENDED' ? 'Suspender desde' : 'Reactivar desde');
    await this.assertNotHeld(id);
    const reason = dto.reason.trim();
    const action = target === 'SUSPENDED' ? 'SUSPENSION' : 'REACTIVACION';
    try {
      return await this.prisma.$transaction(async (tx) => {
        const cur = await tx.employeePensionSaving.findUnique({ where: { id } });
        if (!cur) throw new NotFoundException('Producto de ahorro previsional no encontrado');
        await this.lock(tx, cur.employeeId);
        const required = target === 'SUSPENDED' ? 'ACTIVE' : 'SUSPENDED';
        if (cur.status !== required || cur.effectiveTo) throw new ConflictException(target === 'SUSPENDED' ? 'Solo se suspende un producto vigente' : 'Solo se reactiva un producto suspendido y sin término');
        const s = snapshot(cur);
        if (from < s.effectiveFrom) throw new BadRequestException(`La fecha no puede ser anterior al inicio del tramo (${fmt(s.effectiveFrom)})`);
        const u = await this.usage(tx, id);
        const reached = [...u.closed, ...u.approved].filter((m) => monthOf(m) >= monthOf(from));
        if (reached.length) throw new ConflictException(`La fecha alcanza nóminas cerradas o aprobadas (${reached.join(', ')}): indique una fecha desde el primer período abierto`);
        if (from === s.effectiveFrom) {
          const upd = await tx.employeePensionSaving.update({ where: { id }, data: { status: target } });
          await this.audit(tx, upd, action, by, s, snapshot(upd), reason);
          await this.emit(tx, upd, 'UPDATE');
          return this.present(upd);
        }
        const closed = await tx.employeePensionSaving.update({ where: { id }, data: { effectiveTo: toDate(addDays(from, -1)), status: 'FINISHED' } });
        await this.audit(tx, closed, 'CIERRE_AUTOMATICO', by, s, snapshot(closed), `${action} desde ${fmt(from)}: ${reason}`);
        await this.emit(tx, closed, 'UPDATE');
        const { id: _i, createdAt: _c, updatedAt: _u, effectiveFrom: _f, effectiveTo: _t, status: _s, ...rest } = cur;
        const created = await tx.employeePensionSaving.create({ data: { ...rest, effectiveFrom: toDate(from), status: target } });
        await this.audit(tx, created, action, by, null, snapshot(created), reason);
        await this.emit(tx, created, 'CREATE');
        return this.present(created);
      });
    } catch (e) { EmployeePensionSavingsService.mapError(e); }
  }

  async remove(id: string, dto: ReasonDto, by: string) {
    await this.assertNotHeld(id);
    const reason = dto.reason.trim();
    try {
      return await this.prisma.$transaction(async (tx) => {
        const cur = await tx.employeePensionSaving.findUnique({ where: { id } });
        if (!cur) throw new NotFoundException('Producto de ahorro previsional no encontrado');
        await this.lock(tx, cur.employeeId);
        if (cur.status === 'ANNULLED') throw new ConflictException('El producto ya está anulado');
        const u = await this.usage(tx, id);
        if (u.closed.length || u.approved.length) throw new ConflictException(`El producto se usó en nóminas cerradas o aprobadas (${[...u.closed, ...u.approved].join(', ')}): no se puede eliminar ni anular. Termine su vigencia desde el primer período abierto.`);
        const s = snapshot(cur);
        await this.emit(tx, cur, 'DELETE');
        if (u.used) {
          const upd = await tx.employeePensionSaving.update({ where: { id }, data: { status: 'ANNULLED' } });
          await this.audit(tx, upd, 'ANULACION', by, s, snapshot(upd), reason);
        } else {
          await this.audit(tx, cur, 'ELIMINACION', by, s, null, reason);
          await tx.employeePensionSaving.delete({ where: { id } });
        }
        return { id, mode: u.used ? 'ANULADO' : 'ELIMINADO', reopenedPrevious: await this.reopenPrevious(tx, cur, s, reason, by) };
      });
    } catch (e) { EmployeePensionSavingsService.mapError(e); }
  }

  private async reopenPrevious(tx: Tx, cur: Row, s: ReturnType<typeof snapshot>, reason: string, by: string) {
    // El inmediatamente anterior, aunque el inicio de este se haya corregido después del cierre automático.
    const prev = await tx.employeePensionSaving.findFirst({ where: { employeeId: cur.employeeId, productType: cur.productType, status: 'FINISHED', effectiveTo: { lt: toDate(s.effectiveFrom) } }, orderBy: { effectiveTo: 'desc' } });
    if (!prev?.effectiveTo) return null;
    const auto = await tx.maintainerAudit.findFirst({ where: { entity: ENTITY, entityId: prev.id, action: 'CIERRE_AUTOMATICO' }, orderBy: { performedAt: 'desc' } });
    if (!auto || (auto.after as { effectiveTo?: string } | null)?.effectiveTo !== dayOf(prev.effectiveTo)) return null;
    const original = auto.before as { effectiveTo?: string | null; status?: Row['status'] } | null;
    const restoreTo = original?.effectiveTo ?? s.effectiveTo;
    if (overlapping({ id: prev.id, from: dayOf(prev.effectiveFrom), to: restoreTo }, await this.others(tx, cur, [prev.id, cur.id])).length) return null;
    const before = snapshot(prev);
    const upd = await tx.employeePensionSaving.update({ where: { id: prev.id }, data: { effectiveTo: restoreTo ? toDate(restoreTo) : null, status: restoreTo ? 'FINISHED' : (original?.status ?? 'ACTIVE') } });
    await this.audit(tx, upd, 'CORRECCION', by, before, snapshot(upd), `Reapertura por baja del producto desde ${fmt(s.effectiveFrom)}: ${reason}`);
    await this.emit(tx, upd, 'UPDATE');
    return prev.id;
  }

  /**
   * Simulación aislada: ejecuta el motor real dos veces (régimen vigente y régimen propuesto) sobre el
   * proceso regular del período, sin persistir. No modifica el producto, los antecedentes, la nómina
   * regular ni las correcciones; solo deja constancia en la bitácora de que se consultó el escenario.
   */
  async simulateRegime(id: string, dto: SimulateRegimeDto, by: string) {
    const row = await this.prisma.employeePensionSaving.findUnique({ where: { id }, include: { institution: { select: { name: true } } } });
    if (!row) throw new NotFoundException('Producto de ahorro previsional no encontrado');
    if (row.productType !== 'APV' && row.productType !== 'COTIZACION_VOLUNTARIA') throw new BadRequestException('Solo APV y cotización voluntaria tienen régimen tributario');
    const [year, month] = dto.period.split('-').map(Number);
    const results = await this.prisma.payrollResult.findMany({
      where: { employeeId: row.employeeId, payrollPeriod: { year, month }, OR: [{ status: 'FINAL' }, { isCurrent: true }] },
      include: { process: true, details: { select: { conceptCode: true, amount: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const regular = results.find((r) => r.resultType === 'REGULAR' && r.processId);
    if (!regular?.processId) throw new NotFoundException(`No hay nómina regular de ${dto.period} para este colaborador`);
    await this.scope.assert([regular.process!.legalEntityId]);
    const correction = results.find((r) => r.resultType === 'CORRECTION');
    const loaded = await this.payroll.loadProcess(regular.processId);
    const asOf = new Date();
    const req = { employeeIds: [row.employeeId] };
    const [current] = await this.payroll.calculateScope(loaded, req, asOf);
    const [simulated] = await this.payroll.calculateScope(loaded, req, asOf, undefined, { apvRegime: { [id]: dto.taxRegime as 'A' | 'B' } });
    const read = (o: Outcome | undefined) => {
      if (o?.kind !== 'CALCULATED') throw new ConflictException(`El escenario no se pudo calcular: ${o && 'message' in o ? o.message : 'colaborador fuera del proceso'}`);
      const sum = (code: string) => o.lines.filter((l) => l.conceptCode === code).reduce((t, l) => t + Number(l.amount), 0);
      return { baseTributable: Number(o.totals.totalTaxable), impuestoUnico: sum('IMPUESTO_UNICO'), liquido: Number(o.totals.netAmount), apvA: sum('APV_A'), apvB: sum('APV_B'), blocks: o.blocks ?? [] };
    };
    const c = read(current?.outcome), s = read(simulated?.outcome);
    const official = (r: (typeof results)[number] | undefined) => r ? {
      tipo: r.resultType, estado: r.status, proceso: r.process?.status ?? null, baseTributable: Number(r.totalTaxable), liquido: Number(r.netAmount),
      impuestoUnico: r.details.filter((d) => d.conceptCode === 'IMPUESTO_UNICO').reduce((t, d) => t + Number(d.amount), 0),
      apv: r.details.filter((d) => d.conceptCode.startsWith('APV_')).reduce((t, d) => t + Number(d.amount), 0),
    } : null;
    const out = {
      persisted: false, period: dto.period, product: { id, institution: row.institution.name, regimenVigente: row.taxRegime, regimenSimulado: dto.taxRegime },
      oficial: { regular: official(regular), correccion: official(correction) }, vigente: c, simulado: s,
      diferencia: { baseTributable: s.baseTributable - c.baseTributable, impuestoUnico: s.impuestoUnico - c.impuestoUnico, liquido: s.liquido - c.liquido },
    };
    await recordMaintainerAudit(this.prisma, { entity: ENTITY, entityId: id, employeeId: row.employeeId, action: 'SIMULACION', before: { taxRegime: row.taxRegime, ...c }, after: { taxRegime: dto.taxRegime, ...s }, reason: `Simulación aislada ${dto.period}; sin efecto en la nómina`, performedBy: by });
    return out;
  }
}
