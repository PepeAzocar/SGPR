import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { recordMaintainerAudit } from '../common/maintainer-audit/maintainer-audit.js';
import { addDays, closedPeriodsIn, type Day, dayOf, fmt, overlapping, parseDay, toDate } from '../employee-afp/afp-rules.js';
import type { CorrectHealthAffiliationDto, CreateHealthAffiliationDto, RemoveHealthAffiliationDto } from './dto/create-health-affiliation.dto.js';

type Tx = Prisma.TransactionClient;
type Row = Prisma.HealthAffiliationGetPayload<object>;
type Db = Tx | PrismaService;
type Period = { year: number; month: number };
const ENTITY = 'HealthAffiliation';
const VALID: Array<'ACTIVE' | 'FINISHED'> = ['ACTIVE', 'FINISHED'];

const snapshot = (r: Row) => ({
  healthInstitutionId: r.healthInstitutionId, planUfValue: r.planUfValue === null ? null : Number(r.planUfValue),
  effectiveFrom: dayOf(r.effectiveFrom), effectiveTo: r.effectiveTo ? dayOf(r.effectiveTo) : null, status: r.status, notes: r.notes,
});
/** Reemplazo del mismo día ya existente: historia válida que no cuenta como traslape. */
const interval = (r: Row) => ({ id: r.id, from: dayOf(r.effectiveFrom), to: r.effectiveTo ? dayOf(r.effectiveTo) : null });
const counts = (r: Row) => !(r.status === 'FINISHED' && r.effectiveTo?.getTime() === r.effectiveFrom.getTime());

/**
 * Historial de afiliación de salud (Fonasa/Isapre), con las mismas garantías que AFP: días civiles
 * exactos, una afiliación válida por fecha, correcciones y bajas con motivo en bitácora inmutable, y
 * ningún cambio sobre períodos con liquidación cerrada o en un proceso aprobado.
 */
@Injectable()
export class HealthAffiliationsService {
  constructor(private prisma: PrismaService, private outbox: IntegrationOutboxService) {}

  private emit(tx: Tx, row: { id: string; employeeId: string; effectiveFrom: Date; effectiveTo: Date | null; updatedAt?: Date }, operation: 'CREATE' | 'UPDATE' | 'DELETE', from?: Date) {
    return this.outbox.record(tx, {
      aggregateId: row.employeeId, sourceType: 'HEALTH_AFFILIATION', sourceTable: ENTITY, sourceId: row.id, operation,
      effectiveFrom: from && from < row.effectiveFrom ? from : row.effectiveFrom, effectiveTo: row.effectiveTo, version: row.updatedAt ?? null,
    });
  }

  private audit(tx: Tx, r: { id: string; employeeId: string }, action: string, by: string, before: unknown, after: unknown, reason: string | null) {
    return recordMaintainerAudit(tx, { entity: ENTITY, entityId: r.id, employeeId: r.employeeId, action, before, after, reason, performedBy: by });
  }

  private lock(tx: Tx, employeeId: string) {
    return tx.$executeRaw`select pg_advisory_xact_lock(hashtext(${`salud:${employeeId}`}))`;
  }

  /** Períodos que no admiten cambios (liquidación FINAL o proceso aprobado) y períodos con cualquier resultado vigente. */
  private async periods(db: Db, employeeId: string) {
    const rows = await db.payrollResult.findMany({
      where: { employeeId, OR: [{ status: 'FINAL' }, { isCurrent: true }] },
      select: { status: true, payrollPeriod: { select: { year: true, month: true } }, process: { select: { status: true } } },
    });
    const locked = (r: (typeof rows)[number]) => r.status === 'FINAL' || r.process?.status === 'CLOSED' || r.process?.status === 'APPROVED';
    return { locked: rows.filter(locked).map((r) => r.payrollPeriod), used: rows.map((r) => r.payrollPeriod) as Period[] };
  }

  private openContractAfter(db: Db, employeeId: string, day: Day) {
    return db.contract.findFirst({ where: { employeeId, isActive: true, OR: [{ endDate: null }, { endDate: { gt: toDate(day) } }] }, select: { contractNumber: true } });
  }

  private present(r: Row & { healthInstitution?: { id: string; name: string; type: string } | null }) {
    return { id: r.id, employeeId: r.employeeId, healthInstitution: r.healthInstitution ?? null, ...snapshot(r), createdAt: r.createdAt, updatedAt: r.updatedAt };
  }

  private static mapError(e: unknown): never {
    const err = e as { code?: string; message?: string; meta?: unknown };
    const text = `${err.message ?? ''} ${JSON.stringify(err.meta ?? '')}`;
    if (/HealthAffiliation_sin_traslape/.test(text)) throw new ConflictException('La vigencia se superpone con otra afiliación de salud del colaborador');
    if (/HealthAffiliation_vigencia_ordenada/.test(text)) throw new BadRequestException('«Vigente hasta» no puede ser anterior a «Vigente desde»');
    if (err.code === 'P2003') throw new BadRequestException('La institución o el colaborador indicado no existe');
    if (err.code === 'P2025') throw new NotFoundException('Afiliación de salud no encontrada');
    throw e;
  }

  private async institution(db: Db, id: string, requireActive: boolean) {
    const i = await db.healthInstitution.findUnique({ where: { id } });
    if (!i) throw new BadRequestException('La institución de salud indicada no existe');
    if (requireActive && !i.isActive) throw new ConflictException(`La institución ${i.name} está desactivada`);
    return i;
  }

  async create(dto: CreateHealthAffiliationDto, by: string) {
    const from = parseDay(dto.effectiveFrom, 'Vigente desde');
    const inst = await this.institution(this.prisma, dto.healthInstitutionId, true);
    const plan = inst.type === 'ISAPRE' ? (dto.planUfValue ?? null) : null;
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, dto.employeeId);
        const rows = (await tx.healthAffiliation.findMany({ where: { employeeId: dto.employeeId, status: { in: VALID } }, orderBy: { effectiveFrom: 'asc' } })).filter(counts);
        const later = rows.find((r) => dayOf(r.effectiveFrom) >= from);
        if (later) throw new ConflictException(`Ya existe una afiliación que rige desde el ${fmt(dayOf(later.effectiveFrom))}. Un cambio con fecha igual o anterior debe registrarse con «Corregir» (con motivo).`);
        const prev = rows.find((r) => !r.effectiveTo || dayOf(r.effectiveTo) >= from) ?? null;
        if (prev && prev.healthInstitutionId === dto.healthInstitutionId && Number(prev.planUfValue ?? 0) === Number(plan ?? 0)) {
          throw new ConflictException(`Registro duplicado: el colaborador ya está en ${inst.name} con el mismo plan desde el ${fmt(dayOf(prev.effectiveFrom))}`);
        }
        const hit = closedPeriodsIn({ from, to: null }, (await this.periods(tx, dto.employeeId)).locked);
        if (hit.length) throw new ConflictException(`La nueva vigencia (${fmt(from)}) alcanza períodos con liquidación cerrada o aprobada (${[...new Set(hit)].join(', ')}). Registre el cambio desde el primer período abierto.`);
        if (prev) {
          const before = snapshot(prev);
          const upd = await tx.healthAffiliation.update({ where: { id: prev.id }, data: { effectiveTo: toDate(addDays(from, -1)), status: 'FINISHED' } });
          await this.audit(tx, prev, 'CIERRE_AUTOMATICO', by, before, snapshot(upd), `Cambio de salud con vigencia desde ${fmt(from)}`);
          await this.emit(tx, upd, 'UPDATE');
        }
        const created = await tx.healthAffiliation.create({ data: { employeeId: dto.employeeId, healthInstitutionId: dto.healthInstitutionId, planUfValue: plan, effectiveFrom: toDate(from), notes: dto.notes ?? null } });
        await this.audit(tx, created, 'ALTA', by, null, snapshot(created), null);
        await this.emit(tx, created, 'CREATE');
        return { ...this.present(created), closedPrevious: prev ? { id: prev.id, effectiveTo: addDays(from, -1) } : null };
      });
    } catch (e) { HealthAffiliationsService.mapError(e); }
  }

  async findAll(employeeId?: string) {
    const rows = await this.prisma.healthAffiliation.findMany({ where: { employeeId }, include: { healthInstitution: { select: { id: true, name: true, type: true } } }, orderBy: [{ effectiveFrom: 'asc' }, { createdAt: 'asc' }] });
    const byEmp = new Map<string, Awaited<ReturnType<HealthAffiliationsService['periods']>>>();
    for (const id of new Set(rows.map((r) => r.employeeId))) byEmp.set(id, await this.periods(this.prisma, id));
    const audits = await this.prisma.maintainerAudit.groupBy({ by: ['entityId'], where: { entity: ENTITY, entityId: { in: rows.map((r) => r.id) } }, _count: { _all: true } });
    return rows.map((r) => {
      const s = snapshot(r);
      const range = { from: s.effectiveFrom, to: s.effectiveTo };
      const p = byEmp.get(r.employeeId)!;
      const inactive = r.status === 'ANNULLED' || !counts(r);
      return { ...this.present(r), protectedPeriods: inactive ? [] : [...new Set(closedPeriodsIn(range, p.locked))], removable: !inactive && closedPeriodsIn(range, p.used).length === 0, auditCount: audits.find((a) => a.entityId === r.id)?._count._all ?? 0 };
    });
  }

  async findOne(id: string) {
    const r = await this.prisma.healthAffiliation.findUnique({ where: { id }, include: { healthInstitution: { select: { id: true, name: true, type: true } } } });
    if (!r) throw new NotFoundException('Afiliación de salud no encontrada');
    return this.present(r);
  }

  async auditTrail(id: string) {
    return this.prisma.maintainerAudit.findMany({ where: { entity: ENTITY, entityId: id }, orderBy: { performedAt: 'asc' } });
  }

  async correct(id: string, dto: CorrectHealthAffiliationDto, by: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const cur = await tx.healthAffiliation.findUnique({ where: { id } });
        if (!cur) throw new NotFoundException('Afiliación de salud no encontrada');
        await this.lock(tx, cur.employeeId);
        if (cur.status === 'ANNULLED') throw new ConflictException('La afiliación está anulada: no se corrige');
        const before = snapshot(cur);
        const instId = dto.healthInstitutionId ?? cur.healthInstitutionId;
        const inst = await this.institution(tx, instId, instId !== cur.healthInstitutionId);
        const next = {
          healthInstitutionId: instId,
          planUfValue: inst.type !== 'ISAPRE' ? null : dto.planUfValue !== undefined ? dto.planUfValue : before.planUfValue,
          effectiveFrom: dto.effectiveFrom !== undefined ? parseDay(dto.effectiveFrom, 'Vigente desde') : before.effectiveFrom,
          effectiveTo: dto.effectiveTo === null ? null : dto.effectiveTo !== undefined ? parseDay(dto.effectiveTo, 'Vigente hasta') : before.effectiveTo,
          notes: dto.notes !== undefined ? dto.notes : cur.notes,
        };
        if (next.effectiveTo && next.effectiveTo < next.effectiveFrom) throw new BadRequestException(`«Vigente hasta» (${fmt(next.effectiveTo)}) no puede ser anterior a «Vigente desde» (${fmt(next.effectiveFrom)})`);
        const material = (['healthInstitutionId', 'planUfValue', 'effectiveFrom', 'effectiveTo'] as const).filter((k) => next[k] !== before[k]);
        if (!material.length && next.notes === cur.notes) throw new BadRequestException('No hay cambios que corregir');
        if (material.length) {
          const { locked } = await this.periods(tx, cur.employeeId);
          const hit = [...new Set([...closedPeriodsIn({ from: before.effectiveFrom, to: before.effectiveTo }, locked), ...closedPeriodsIn({ from: next.effectiveFrom, to: next.effectiveTo }, locked)])];
          if (hit.length) throw new ConflictException(`La afiliación alcanza liquidaciones cerradas o aprobadas (${hit.join(', ')}): solo se pueden corregir sus observaciones`);
        }
        const others = (await tx.healthAffiliation.findMany({ where: { employeeId: cur.employeeId, status: { in: VALID }, id: { not: id } } })).filter(counts).map(interval);
        const clash = overlapping({ id, from: next.effectiveFrom, to: next.effectiveTo }, others);
        if (clash.length) throw new ConflictException(`La vigencia ${fmt(next.effectiveFrom)} – ${fmt(next.effectiveTo)} se superpone con: ${clash.map((c) => `${fmt(c.from)} – ${fmt(c.to)}`).join('; ')}. Corrija primero el otro registro.`);
        // Atrasar el inicio dejaría días sin salud respecto de la afiliación que termina justo antes.
        if (next.effectiveFrom > before.effectiveFrom && others.some((o) => o.to === addDays(before.effectiveFrom, -1))) {
          throw new ConflictException(`Atrasar el inicio al ${fmt(next.effectiveFrom)} dejaría al colaborador sin salud desde el ${fmt(before.effectiveFrom)}. Elimine esta afiliación y regístrela de nuevo con la fecha correcta: la anterior se reabre y se cierra el día previo.`);
        }
        if (next.effectiveTo && (before.effectiveTo === null || next.effectiveTo < before.effectiveTo)) {
          const nextDay = addDays(next.effectiveTo, 1);
          const contract = others.some((o) => o.from === nextDay) ? null : await this.openContractAfter(tx, cur.employeeId, next.effectiveTo);
          if (contract) throw new ConflictException(`Si la afiliación termina el ${fmt(next.effectiveTo)}, el colaborador queda sin salud vigente desde el ${fmt(nextDay)} y tiene el contrato N° ${contract.contractNumber} vigente. Si cambió de institución use «Registrar cambio de salud».`);
        }
        const upd = await tx.healthAffiliation.update({
          where: { id },
          data: { healthInstitutionId: next.healthInstitutionId, planUfValue: next.planUfValue, effectiveFrom: toDate(next.effectiveFrom), effectiveTo: next.effectiveTo ? toDate(next.effectiveTo) : null, status: next.effectiveTo ? 'FINISHED' : 'ACTIVE', notes: next.notes },
        });
        await this.audit(tx, upd, 'CORRECCION', by, before, snapshot(upd), dto.reason.trim());
        await this.emit(tx, upd, 'UPDATE', cur.effectiveFrom);
        return this.present(upd);
      });
    } catch (e) { HealthAffiliationsService.mapError(e); }
  }

  /**
   * Baja con motivo. Sin liquidaciones en su vigencia se elimina físicamente (la bitácora conserva los
   * valores); con liquidaciones abiertas se anula; con liquidaciones cerradas o aprobadas se rechaza.
   * En ambos casos reabre la afiliación que esta había cerrado automáticamente.
   */
  async remove(id: string, dto: RemoveHealthAffiliationDto, by: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const cur = await tx.healthAffiliation.findUnique({ where: { id } });
        if (!cur) throw new NotFoundException('Afiliación de salud no encontrada');
        await this.lock(tx, cur.employeeId);
        if (cur.status === 'ANNULLED') throw new ConflictException('La afiliación ya está anulada');
        const s = snapshot(cur);
        const range = { from: s.effectiveFrom, to: s.effectiveTo };
        const { locked, used } = await this.periods(tx, cur.employeeId);
        const hit = [...new Set(closedPeriodsIn(range, locked))];
        if (hit.length) throw new ConflictException(`La afiliación se usó en liquidaciones cerradas o aprobadas (${hit.join(', ')}): no se puede eliminar ni anular`);
        const physical = closedPeriodsIn(range, used).length === 0;
        await this.emit(tx, cur, 'DELETE');
        const reason = dto.reason.trim();
        if (physical) {
          await this.audit(tx, cur, 'ELIMINACION', by, s, null, reason);
          await tx.healthAffiliation.delete({ where: { id } });
        } else {
          const upd = await tx.healthAffiliation.update({ where: { id }, data: { status: 'ANNULLED' } });
          await this.audit(tx, upd, 'ANULACION', by, s, snapshot(upd), reason);
        }
        const reopened = await this.reopenPrevious(tx, cur, s, reason, by);
        return { id, mode: physical ? 'ELIMINADO' : 'ANULADO', reopenedPrevious: reopened };
      });
    } catch (e) { HealthAffiliationsService.mapError(e); }
  }

  private async reopenPrevious(tx: Tx, cur: Row, s: ReturnType<typeof snapshot>, reason: string, by: string) {
    // La inmediatamente anterior, aunque el inicio de esta se haya corregido después del cierre automático.
    const prev = await tx.healthAffiliation.findFirst({ where: { employeeId: cur.employeeId, status: 'FINISHED', effectiveTo: { lt: toDate(s.effectiveFrom) } }, orderBy: { effectiveTo: 'desc' } });
    if (!prev?.effectiveTo) return null;
    const auto = await tx.maintainerAudit.findFirst({ where: { entity: ENTITY, entityId: prev.id, action: 'CIERRE_AUTOMATICO' }, orderBy: { performedAt: 'desc' } });
    if (!auto || (auto.after as { effectiveTo?: string } | null)?.effectiveTo !== dayOf(prev.effectiveTo)) return null;
    const restoreTo = (auto.before as { effectiveTo?: string | null } | null)?.effectiveTo ?? s.effectiveTo;
    const others = (await tx.healthAffiliation.findMany({ where: { employeeId: cur.employeeId, status: { in: VALID }, id: { notIn: [prev.id, cur.id] } } })).filter(counts).map(interval);
    if (overlapping({ id: prev.id, from: dayOf(prev.effectiveFrom), to: restoreTo }, others).length) return null;
    const before = snapshot(prev);
    const upd = await tx.healthAffiliation.update({ where: { id: prev.id }, data: { effectiveTo: restoreTo ? toDate(restoreTo) : null, status: restoreTo ? 'FINISHED' : 'ACTIVE' } });
    await this.audit(tx, upd, 'CORRECCION', by, before, snapshot(upd), `Reapertura por baja de la afiliación desde ${fmt(s.effectiveFrom)}: ${reason}`);
    await this.emit(tx, upd, 'UPDATE');
    return prev.id;
  }
}
