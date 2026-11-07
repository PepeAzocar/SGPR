import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { LegalParameterResolverService } from '../legal-parameters/legal-parameter-resolver.service.js';
import { todayDay } from '../portal/services/vacation.service.js';
import { addDays, chronologyErrors, closedPeriodsIn, type Day, dayOf, fmt, overlapping, parseDay, recordIssues, toDate } from './afp-rules.js';
import type { AnnulEmployeeAfpDto, CorrectEmployeeAfpDto, CreateEmployeeAfpDto } from './dto/create-employee-afp.dto.js';

type Tx = Prisma.TransactionClient;
type Row = Prisma.EmployeeAfpGetPayload<object>;
const VALID: Array<'ACTIVE' | 'FINISHED'> = ['ACTIVE', 'FINISHED'];

/** Vista de un registro con sus fechas como días civiles (lo mismo que se ingresó). */
const snapshot = (r: Row) => ({
  afpId: r.afpId, affiliationDate: dayOf(r.affiliationDate), afpJoinDate: dayOf(r.afpJoinDate), effectiveFrom: dayOf(r.effectiveFrom),
  effectiveTo: r.effectiveTo ? dayOf(r.effectiveTo) : null, status: r.status, fundType: r.fundType,
  mandatoryContributionPct: r.mandatoryContributionPct === null ? null : Number(r.mandatoryContributionPct),
  afpCommissionPct: r.afpCommissionPct === null ? null : Number(r.afpCommissionPct),
  additionalContributionPct: r.additionalContributionPct === null ? null : Number(r.additionalContributionPct),
  heavyWork: r.heavyWork, heavyWorkPct: r.heavyWorkPct === null ? null : Number(r.heavyWorkPct), notes: r.notes,
});

/**
 * Historial de afiliación AFP del colaborador.
 *
 * - Fechas civiles exactas (sin horas ni zona horaria) y orden cronológico validado.
 * - Una sola afiliación válida por colaborador en cada fecha (validación aquí y restricción EXCLUDE en la base).
 * - Al registrar un cambio, la afiliación anterior se cierra el día previo a la nueva vigencia.
 * - Correcciones y anulaciones solo con motivo, en bitácora inmutable (afp_auditoria), y nunca sobre
 *   vigencias usadas por liquidaciones cerradas. No se elimina ningún registro ni se recalcula la nómina.
 * - Cotización obligatoria y comisión: instantánea de los parámetros legales versionados a la fecha de
 *   vigencia (la nómina vuelve a resolverlos en cada período).
 */
@Injectable()
export class EmployeeAfpService {
  constructor(private prisma: PrismaService, private outbox: IntegrationOutboxService, private legal: LegalParameterResolverService) {}

  /** Evento de integración (B5) en la misma transacción que el cambio. */
  private emit(tx: Tx, row: { id: string; employeeId: string; effectiveFrom: Date; effectiveTo: Date | null; updatedAt?: Date }, operation: 'CREATE' | 'UPDATE' | 'DELETE', from?: Date) {
    return this.outbox.record(tx, {
      aggregateId: row.employeeId, sourceType: 'EMPLOYEE_AFP', sourceTable: 'EmployeeAfp', sourceId: row.id, operation,
      effectiveFrom: from && from < row.effectiveFrom ? from : row.effectiveFrom, effectiveTo: row.effectiveTo, version: row.updatedAt ?? null,
    });
  }

  private audit(tx: Tx, r: { id: string; employeeId: string }, action: 'ALTA' | 'CIERRE_AUTOMATICO' | 'CORRECCION' | 'ANULACION', by: string, before: unknown, after: unknown, reason: string | null) {
    return tx.employeeAfpAudit.create({ data: { id: randomUUID(), employeeAfpId: r.id, employeeId: r.employeeId, action, before: (before ?? undefined) as Prisma.InputJsonValue, after: (after ?? undefined) as Prisma.InputJsonValue, reason, performedBy: by } });
  }

  private lock(tx: Tx, employeeId: string) {
    return tx.$executeRaw`select pg_advisory_xact_lock(hashtext(${`afp:${employeeId}`}))`;
  }

  /** Períodos con liquidación cerrada (definitiva) del colaborador. */
  private async closedPeriods(db: Tx | PrismaService, employeeId: string) {
    const rows = await db.payrollResult.findMany({ where: { employeeId, status: 'FINAL' }, select: { payrollPeriod: { select: { year: true, month: true } } }, distinct: ['payrollPeriodId'] });
    return rows.map((r) => r.payrollPeriod);
  }

  /** Contrato del colaborador vigente después de la fecha (fin nulo o centinela 9999 = indefinido). */
  private openContractAfter(db: Tx, employeeId: string, day: Day) {
    return db.contract.findFirst({ where: { employeeId, isActive: true, OR: [{ endDate: null }, { endDate: { gt: toDate(day) } }] }, select: { contractNumber: true } });
  }

  /** Tasas legales vigentes a la fecha (parámetros versionados); null si no hay versión aprobada. */
  async rates(afpId: string, on: Day) {
    const date = toDate(on);
    const one = async (code: string, scope?: string) => {
      try {
        const r = await this.legal.resolveNumber(code, date, scope);
        return { value: Number(r.value), version: r.version, effectiveFrom: dayOf(r.effectiveFrom), source: r.sourceName ?? null };
      } catch { return null; }
    };
    const [mandatory, commission] = await Promise.all([one('AFP_COTIZACION_OBLIGATORIA_PCT'), one('AFP_COMISION_PCT', afpId)]);
    const warnings: string[] = [];
    if (!mandatory) warnings.push(`No hay parámetro aprobado de cotización obligatoria vigente al ${fmt(on)}: queda sin valor (la nómina lo resuelve en cada período).`);
    if (!commission) warnings.push(`No hay comisión aprobada para esta AFP vigente al ${fmt(on)}: queda sin valor (la nómina la resuelve en cada período).`);
    return { on, mandatory, commission, warnings };
  }

  private static mapError(e: unknown): never {
    const err = e as { code?: string; message?: string; meta?: unknown };
    const text = `${err.message ?? ''} ${JSON.stringify(err.meta ?? '')}`;
    if (/EmployeeAfp_sin_traslape/.test(text)) throw new ConflictException('La vigencia se superpone con otra afiliación AFP del colaborador');
    if (/EmployeeAfp_vigencia_ordenada/.test(text)) throw new BadRequestException('«Vigente hasta» no puede ser anterior a «Vigente desde»');
    if (err.code === 'P2003') throw new BadRequestException('La AFP o el colaborador indicado no existe');
    if (err.code === 'P2025') throw new NotFoundException('Afiliación AFP no encontrada');
    throw e;
  }

  async create(dto: CreateEmployeeAfpDto, by: string) {
    const d = { affiliationDate: parseDay(dto.affiliationDate, 'Fecha afiliación al sistema'), afpJoinDate: parseDay(dto.afpJoinDate, 'Fecha incorporación a esta AFP'), effectiveFrom: parseDay(dto.effectiveFrom, 'Vigente desde'), effectiveTo: null };
    const errs = chronologyErrors(d, todayDay());
    if (errs.length) throw new BadRequestException(errs);
    if (dto.heavyWork && dto.heavyWorkPct === undefined) throw new BadRequestException('Indique el porcentaje de trabajo pesado');
    const [afp, employee] = await Promise.all([this.prisma.afpEntity.findUnique({ where: { id: dto.afpId } }), this.prisma.employee.findUnique({ where: { id: dto.employeeId }, select: { id: true } })]);
    if (!afp) throw new BadRequestException('La AFP indicada no existe');
    if (!employee) throw new BadRequestException('El colaborador indicado no existe');
    const rates = await this.rates(dto.afpId, d.effectiveFrom);
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, dto.employeeId);
        const rows = await tx.employeeAfp.findMany({ where: { employeeId: dto.employeeId, status: { in: VALID } }, orderBy: { effectiveFrom: 'asc' } });
        const later = rows.find((r) => dayOf(r.effectiveFrom) >= d.effectiveFrom);
        if (later) throw new ConflictException(`Ya existe una afiliación que rige desde el ${fmt(dayOf(later.effectiveFrom))}. Un cambio con fecha igual o anterior debe registrarse con «Corregir» (con motivo).`);
        const prev = rows.find((r) => dayOf(r.effectiveFrom) < d.effectiveFrom && (!r.effectiveTo || dayOf(r.effectiveTo) >= d.effectiveFrom)) ?? null;
        if (prev && prev.afpId === dto.afpId && (prev.fundType ?? null) === (dto.fundType ?? null) && prev.heavyWork === dto.heavyWork && Number(prev.additionalContributionPct ?? 0) === Number(dto.additionalContributionPct ?? 0)) {
          throw new ConflictException(`Registro duplicado: el colaborador ya está afiliado a ${afp.name} con las mismas condiciones desde el ${fmt(dayOf(prev.effectiveFrom))}`);
        }
        const closed = closedPeriodsIn({ from: d.effectiveFrom, to: null }, await this.closedPeriods(tx, dto.employeeId));
        if (closed.length) throw new ConflictException(`La nueva vigencia (${fmt(d.effectiveFrom)}) alcanza períodos con liquidación cerrada (${closed.join(', ')}). Registre el cambio desde el primer período abierto.`);
        if (prev) {
          const closeDay = addDays(d.effectiveFrom, -1);
          const before = snapshot(prev);
          const upd = await tx.employeeAfp.update({ where: { id: prev.id }, data: { effectiveTo: toDate(closeDay), status: 'FINISHED' } });
          await this.audit(tx, prev, 'CIERRE_AUTOMATICO', by, before, snapshot(upd), `Cambio de AFP con vigencia desde ${fmt(d.effectiveFrom)}`);
          await this.emit(tx, upd, 'UPDATE');
        }
        const created = await tx.employeeAfp.create({
          data: {
            employeeId: dto.employeeId, afpId: dto.afpId, affiliationDate: toDate(d.affiliationDate), afpJoinDate: toDate(d.afpJoinDate), effectiveFrom: toDate(d.effectiveFrom),
            status: 'ACTIVE', fundType: dto.fundType ?? null, mandatoryContributionPct: rates.mandatory?.value ?? null, afpCommissionPct: rates.commission?.value ?? null,
            additionalContributionPct: dto.additionalContributionPct ?? null, heavyWork: dto.heavyWork, heavyWorkPct: dto.heavyWork ? dto.heavyWorkPct ?? null : null, notes: dto.notes ?? null,
          },
        });
        await this.audit(tx, created, 'ALTA', by, null, { ...snapshot(created), parametros: { cotizacion: rates.mandatory, comision: rates.commission } }, null);
        await this.emit(tx, created, 'CREATE');
        return { ...this.present(created, afp.name), closedPrevious: prev ? { id: prev.id, effectiveTo: addDays(d.effectiveFrom, -1) } : null, warnings: rates.warnings };
      });
    } catch (e) { EmployeeAfpService.mapError(e); }
  }

  private present(r: Row & { afp?: { name: string } | null }, afpName?: string) {
    return { id: r.id, employeeId: r.employeeId, afp: { id: r.afpId, name: afpName ?? r.afp?.name ?? '' }, ...snapshot(r), createdAt: r.createdAt, updatedAt: r.updatedAt };
  }

  /** Historial cronológico (más antiguo primero), con fechas civiles y marca de protección. */
  async findAll(employeeId?: string) {
    const rows = await this.prisma.employeeAfp.findMany({ where: { employeeId }, include: { afp: { select: { name: true } }, _count: { select: { audits: true } } }, orderBy: [{ effectiveFrom: 'asc' }, { createdAt: 'asc' }] });
    const closedBy = new Map<string, Array<{ year: number; month: number }>>();
    for (const id of [...new Set(rows.map((r) => r.employeeId))]) closedBy.set(id, await this.closedPeriods(this.prisma, id));
    return rows.map((r) => {
      const s = snapshot(r);
      const closed = r.status === 'ANNULLED' ? [] : closedPeriodsIn({ from: s.effectiveFrom, to: s.effectiveTo }, closedBy.get(r.employeeId) ?? []);
      return { ...this.present(r), afp: { id: r.afpId, name: r.afp.name }, auditCount: r._count.audits, protectedPeriods: closed };
    });
  }

  async findOne(id: string) {
    const r = await this.prisma.employeeAfp.findUnique({ where: { id }, include: { afp: { select: { name: true } } } });
    if (!r) throw new NotFoundException('Afiliación AFP no encontrada');
    return this.present(r);
  }

  async auditTrail(id: string) {
    await this.findOne(id);
    return this.prisma.employeeAfpAudit.findMany({ where: { employeeAfpId: id }, orderBy: { performedAt: 'asc' } });
  }

  /** Corrección autorizada: motivo obligatorio, validaciones completas y bitácora con valores anteriores y nuevos. */
  async correct(id: string, dto: CorrectEmployeeAfpDto, by: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const cur = await tx.employeeAfp.findUnique({ where: { id } });
        if (!cur) throw new NotFoundException('Afiliación AFP no encontrada');
        await this.lock(tx, cur.employeeId);
        if (cur.status === 'ANNULLED') throw new ConflictException('La afiliación está anulada: no se corrige');
        const before = snapshot(cur);
        const next = {
          afpId: dto.afpId ?? cur.afpId,
          affiliationDate: dto.affiliationDate !== undefined ? parseDay(dto.affiliationDate, 'Fecha afiliación al sistema') : before.affiliationDate,
          afpJoinDate: dto.afpJoinDate !== undefined ? parseDay(dto.afpJoinDate, 'Fecha incorporación a esta AFP') : before.afpJoinDate,
          effectiveFrom: dto.effectiveFrom !== undefined ? parseDay(dto.effectiveFrom, 'Vigente desde') : before.effectiveFrom,
          effectiveTo: dto.effectiveTo === null ? null : dto.effectiveTo !== undefined ? parseDay(dto.effectiveTo, 'Vigente hasta') : before.effectiveTo,
          fundType: dto.fundType !== undefined ? dto.fundType : cur.fundType,
          additionalContributionPct: dto.additionalContributionPct !== undefined ? dto.additionalContributionPct : before.additionalContributionPct,
          heavyWork: dto.heavyWork ?? cur.heavyWork,
          heavyWorkPct: dto.heavyWorkPct !== undefined ? dto.heavyWorkPct : before.heavyWorkPct,
          notes: dto.notes !== undefined ? dto.notes : cur.notes,
        };
        if (dto.afpId && !(await tx.afpEntity.findUnique({ where: { id: dto.afpId } }))) throw new BadRequestException('La AFP indicada no existe');
        const errs = chronologyErrors(next, todayDay());
        if (errs.length) throw new BadRequestException(errs);
        const material = ['afpId', 'affiliationDate', 'afpJoinDate', 'effectiveFrom', 'effectiveTo', 'fundType', 'additionalContributionPct', 'heavyWork', 'heavyWorkPct'] as const;
        const changed = material.filter((k) => (next as Record<string, unknown>)[k] !== (before as Record<string, unknown>)[k]);
        if (!changed.length && next.notes === cur.notes) throw new BadRequestException('No hay cambios que corregir');
        if (changed.length) {
          const closedList = await this.closedPeriods(tx, cur.employeeId);
          const hit = [...new Set([...closedPeriodsIn({ from: before.effectiveFrom, to: before.effectiveTo }, closedList), ...closedPeriodsIn({ from: next.effectiveFrom, to: next.effectiveTo }, closedList)])];
          if (hit.length) throw new ConflictException(`La afiliación se usó en liquidaciones cerradas (${hit.join(', ')}): solo se pueden corregir sus observaciones`);
        }
        const others = (await tx.employeeAfp.findMany({ where: { employeeId: cur.employeeId, status: { in: VALID }, id: { not: id } } })).map((r) => ({ id: r.id, from: dayOf(r.effectiveFrom), to: r.effectiveTo ? dayOf(r.effectiveTo) : null }));
        const clash = overlapping({ id, from: next.effectiveFrom, to: next.effectiveTo }, others);
        if (clash.length) throw new ConflictException(`La vigencia ${fmt(next.effectiveFrom)} – ${fmt(next.effectiveTo)} se superpone con: ${clash.map((c) => `${fmt(c.from)} – ${fmt(c.to)}`).join('; ')}. Corrija primero el otro registro.`);
        // Cerrar (o adelantar el término de) una afiliación no puede dejar al colaborador sin AFP mientras
        // tiene contrato vigente: el cambio de AFP se registra con «Registrar cambio de AFP».
        if (next.effectiveTo && (before.effectiveTo === null || next.effectiveTo < before.effectiveTo)) {
          const nextDay = addDays(next.effectiveTo, 1);
          const continued = others.some((o) => o.from === nextDay);
          if (!continued) {
            const contract = await this.openContractAfter(tx, cur.employeeId, next.effectiveTo);
            if (contract) throw new ConflictException(`Si la afiliación termina el ${fmt(next.effectiveTo)}, el colaborador queda sin AFP vigente desde el ${fmt(nextDay)} y tiene el contrato N° ${contract.contractNumber} vigente. Si cambió de AFP use «Registrar cambio de AFP»; si quiso indicar la fecha de inicio, corrija «Vigente desde» y deje «Vigente hasta» vacío.`);
          }
        }
        const ratesChanged = next.afpId !== before.afpId || next.effectiveFrom !== before.effectiveFrom;
        const rates = ratesChanged ? await this.rates(next.afpId, next.effectiveFrom) : null;
        const upd = await tx.employeeAfp.update({
          where: { id },
          data: {
            afpId: next.afpId, affiliationDate: toDate(next.affiliationDate), afpJoinDate: toDate(next.afpJoinDate), effectiveFrom: toDate(next.effectiveFrom),
            effectiveTo: next.effectiveTo ? toDate(next.effectiveTo) : null, status: next.effectiveTo ? 'FINISHED' : 'ACTIVE', fundType: next.fundType,
            additionalContributionPct: next.additionalContributionPct, heavyWork: next.heavyWork, heavyWorkPct: next.heavyWork ? next.heavyWorkPct : null, notes: next.notes,
            ...(rates ? { mandatoryContributionPct: rates.mandatory?.value ?? null, afpCommissionPct: rates.commission?.value ?? null } : {}),
          },
        });
        await this.audit(tx, upd, 'CORRECCION', by, before, snapshot(upd), dto.reason.trim());
        await this.emit(tx, upd, 'UPDATE', cur.effectiveFrom);
        return { ...this.present(upd), warnings: rates?.warnings ?? [] };
      });
    } catch (e) { EmployeeAfpService.mapError(e); }
  }

  /**
   * Anulación lógica (no se elimina): el registro queda fuera de vigencias y de la nómina. Si la
   * afiliación anterior había sido cerrada automáticamente por esta, se reabre con la vigencia original.
   */
  async annul(id: string, dto: AnnulEmployeeAfpDto, by: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const cur = await tx.employeeAfp.findUnique({ where: { id } });
        if (!cur) throw new NotFoundException('Afiliación AFP no encontrada');
        await this.lock(tx, cur.employeeId);
        if (cur.status === 'ANNULLED') throw new ConflictException('La afiliación ya está anulada');
        const s = snapshot(cur);
        const hit = closedPeriodsIn({ from: s.effectiveFrom, to: s.effectiveTo }, await this.closedPeriods(tx, cur.employeeId));
        if (hit.length) throw new ConflictException(`La afiliación se usó en liquidaciones cerradas (${hit.join(', ')}): no se puede anular`);
        const upd = await tx.employeeAfp.update({ where: { id }, data: { status: 'ANNULLED' } });
        await this.audit(tx, upd, 'ANULACION', by, s, snapshot(upd), dto.reason.trim());
        await this.emit(tx, upd, 'DELETE');
        const prev = await tx.employeeAfp.findFirst({ where: { employeeId: cur.employeeId, status: 'FINISHED', effectiveTo: toDate(addDays(s.effectiveFrom, -1)) } });
        let reopened: string | null = null;
        if (prev) {
          const auto = await tx.employeeAfpAudit.findFirst({ where: { employeeAfpId: prev.id, action: 'CIERRE_AUTOMATICO' }, orderBy: { performedAt: 'desc' } });
          const original = (auto?.before as { effectiveTo?: string | null } | null)?.effectiveTo ?? null;
          const restoreTo = original ?? s.effectiveTo;
          const others = (await tx.employeeAfp.findMany({ where: { employeeId: cur.employeeId, status: { in: VALID }, id: { not: prev.id } } })).map((r) => ({ id: r.id, from: dayOf(r.effectiveFrom), to: r.effectiveTo ? dayOf(r.effectiveTo) : null }));
          if (auto && !overlapping({ id: prev.id, from: dayOf(prev.effectiveFrom), to: restoreTo }, others).length) {
            const pb = snapshot(prev);
            const r2 = await tx.employeeAfp.update({ where: { id: prev.id }, data: { effectiveTo: restoreTo ? toDate(restoreTo) : null, status: restoreTo ? 'FINISHED' : 'ACTIVE' } });
            await this.audit(tx, r2, 'CORRECCION', by, pb, snapshot(r2), `Reapertura por anulación de la afiliación desde ${fmt(s.effectiveFrom)}: ${dto.reason.trim()}`);
            await this.emit(tx, r2, 'UPDATE');
            reopened = prev.id;
          }
        }
        return { ...this.present(upd), reopenedPrevious: reopened };
      });
    } catch (e) { EmployeeAfpService.mapError(e); }
  }

  /** Informe de integridad (solo lectura): fechas con hora, años fuera de rango, cronología, estados y traslapes. */
  async integrity(employeeId?: string) {
    const today = todayDay();
    const rows = await this.prisma.employeeAfp.findMany({ where: { employeeId, status: { not: 'ANNULLED' } }, include: { afp: { select: { name: true } }, employee: { select: { rut: true, firstName: true, lastName: true } } }, orderBy: [{ employeeId: 'asc' }, { effectiveFrom: 'asc' }] });
    const out = rows.map((r) => ({ id: r.id, employeeId: r.employeeId, employee: `${r.employee.firstName} ${r.employee.lastName}`, rut: r.employee.rut, afp: r.afp.name, ...snapshot(r), issues: recordIssues(r, today) }));
    const byEmp = new Map<string, typeof out>();
    for (const r of out) byEmp.set(r.employeeId, [...(byEmp.get(r.employeeId) ?? []), r]);
    for (const list of byEmp.values()) {
      const open = list.filter((r) => !r.effectiveTo);
      if (open.length > 1) for (const r of open) r.issues.push(`Hay ${open.length} afiliaciones abiertas (sin término) para el mismo colaborador`);
      for (const r of list) {
        const clash = overlapping({ id: r.id, from: r.effectiveFrom, to: r.effectiveTo }, list.map((x) => ({ id: x.id, from: x.effectiveFrom, to: x.effectiveTo })));
        if (clash.length) r.issues.push(`Se superpone con ${clash.length} afiliación(es) del mismo colaborador`);
      }
    }
    return { generatedAt: new Date().toISOString(), total: out.length, withIssues: out.filter((r) => r.issues.length).length, records: out };
  }
}
