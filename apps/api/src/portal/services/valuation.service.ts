import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { DocumentManagementService } from '../../document-management/document-management.service.js';
import { businessToCalendar } from '../engine/calendar.js';
import { addDays, type Day, round2 } from '../engine/days.js';
import { canonical, PortalAuditService } from './portal-audit.service.js';
import { sha256Hex } from '../security/portal-crypto.js';
import { todayDay, VacationService } from './vacation.service.js';
import type { Actor } from './absence-requests.service.js';

/**
 * Valorización del feriado al término del contrato (art. 73 inc. 3 y art. 71 CT). Servicio de cálculo
 * y consulta interna, reutilizable por el módulo de finiquitos: no modifica la nómina ni el secuenciador.
 * Siempre es una ESTIMACIÓN; el cálculo definitivo corresponde al finiquito.
 */
@Injectable()
export class VacationValuationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vac: VacationService,
    private readonly gd: DocumentManagementService,
    private readonly audit: PortalAuditService,
  ) {}

  /** Días (sin montos) — lo que el trabajador puede consultar en el portal. */
  async daysOnly(employeeId: string, terminationDate: Day = todayDay()) {
    const v = await this.compute(employeeId, null, terminationDate, false);
    return { terminationDate, regimeSupported: v.regimeSupported, pendingLegalDays: v.days?.pendingLegalDays ?? null, proportionalDays: v.days?.proportionalDays ?? null, progressiveIncluded: v.days?.progressivePendingDays ?? null, totalBusinessDays: v.days?.totalBusinessDays ?? null, calendarDays: v.days?.calendarDays ?? null, compensatoryDays: v.compensatory.pendingDays, notice: 'Referencia informativa en días: el cálculo definitivo se realiza en el finiquito.' };
  }

  async compute(employeeId: string, legalEntityId: string | null, terminationDate: Day, withMoney = true) {
    const ctx = await this.vac.context(employeeId, legalEntityId, terminationDate);
    const notes: string[] = [];
    const termination = ctx.chainEnd && ctx.chainEnd < terminationDate ? ctx.chainEnd : terminationDate;
    if (termination !== terminationDate) notes.push(`La relación laboral terminó el ${termination}; se valoriza a esa fecha.`);
    let days: null | { acquired: number; used: number; pendingLegalDays: number; progressivePendingDays: number; proportionalDays: number; anticipatedNotEarned: number; totalBusinessDays: number; calendarDays: number; lastDay: Day | null } = null;
    let holidaysWarn: string[] = [];
    if (ctx.regimeSupported) {
      const { balance, normsUsed } = await this.vac.vacationBalance({ ...ctx, chainEnd: termination }, termination);
      const used = round2(balance.enjoyed + balance.committed);
      const pending = round2(Math.max(balance.acquired - used, 0));
      const progressivePending = round2(balance.annualities.filter((a) => a.status === 'ADQUIRIDA').reduce((s, a) => s + Math.min(a.remainingDays, a.progressiveDays), 0));
      const anticipated = round2(Math.max(used - balance.acquired, 0));
      const proportional = round2(Math.max(balance.accrued - anticipated, 0));
      const total = round2(pending + proportional);
      const holidays = await this.vac.holidays(addDays(termination, 1), addDays(termination, 200));
      const cal = businessToCalendar(termination, total, holidays);
      const status = await this.vac.calendarStatus(addDays(termination, 1), addDays(termination, Math.ceil(cal.calendarDays) + 1));
      holidaysWarn = status.filter((s) => s.status !== 'VALIDADO').map((s) => `Calendario ${s.year} no validado: la conversión a días corridos puede variar.`);
      if (anticipated > 0) notes.push(`Hay ${anticipated} días anticipados no devengados: se descuentan del feriado proporcional; el saldo negativo, si queda, debe revisarse en el finiquito.`);
      if (balance.inRequest > 0) notes.push(`Hay ${balance.inRequest} días en solicitudes no resueltas: no se consideran usados.`);
      days = { acquired: balance.acquired, used, pendingLegalDays: pending, progressivePendingDays: progressivePending, proportionalDays: proportional, anticipatedNotEarned: anticipated, totalBusinessDays: total, calendarDays: cal.calendarDays, lastDay: cal.lastDay };
      for (const n of normsUsed.filter((x) => x.status !== 'VIGENTE')) notes.push(`Norma ${n.code} v${n.version} en estado ${n.status}.`);
    } else notes.push(ctx.regimeNotice!);

    // Descanso compensatorio pendiente (horas extraordinarias): se paga como horas extraordinarias.
    const comp = await this.vac.compensatoryBalance(ctx);
    const pendingRestMinutes = comp.availableMinutes + comp.pendingMinutes + Math.round(comp.expiredDays * comp.dailyMinutes);
    const company = await this.vac.companyDaysBalance(employeeId, ctx.legalEntity.id);
    const compensatory = { pendingRestMinutes, pendingDays: round2(pendingRestMinutes / comp.dailyMinutes), overtimeHoursEquivalent: null as number | null, amount: null as number | null, rule: null as string | null };
    const result: Record<string, unknown> = {
      kind: 'ESTIMADA', employee: ctx.employee.fullName, legalEntity: ctx.legalEntity.name, contract: ctx.contract.number, contractType: ctx.contract.typeName,
      referenceDate: ctx.referenceDate, terminationDate: termination, regimeSupported: ctx.regimeSupported, days, compensatory,
      companyDays: { available: company.available, treatment: 'SEGUN_FUNDAMENTO', note: 'Solo se compensa si el contrato, el reglamento o un instrumento colectivo lo establece; no se valoriza automáticamente.' },
      notes: [...notes, ...holidaysWarn], disclaimer: 'Valorización ESTIMADA durante la relación laboral. No constituye el cálculo definitivo del finiquito.',
    };
    if (withMoney) {
      // Art. 71: remuneración íntegra. Componente fijo: sueldo base del contrato. Componente variable:
      // promedio de los últimos tres meses trabajados, solo desde liquidaciones cerradas.
      const fixed = ctx.contract.baseSalary;
      const finals = await this.prisma.payrollResult.findMany({ where: { employeeId, isCurrent: true, status: 'FINAL', isBlocked: false, contract: { legalEntityId: ctx.legalEntity.id } }, include: { payrollPeriod: { select: { year: true, month: true } } }, orderBy: [{ payrollPeriod: { year: 'desc' } }, { payrollPeriod: { month: 'desc' } }], take: 12 });
      const variableNote = finals.length < 3
        ? `Componente variable no determinado: hay ${finals.length} liquidaciones cerradas (se requieren las de los últimos tres meses trabajados y la clasificación de los conceptos variables).`
        : 'Componente variable no determinado automáticamente: falta la clasificación de conceptos variables en el maestro de conceptos. Debe incorporarse en el finiquito.';
      const daily = round2(fixed / 30);
      const legalAmount = days ? Math.round(days.calendarDays * daily) : null;
      if (pendingRestMinutes > 0) {
        const { norms } = await this.vac.compensatoryNorms(termination);
        const hours = round2(pendingRestMinutes / norms.factor / 60);
        compensatory.overtimeHoursEquivalent = hours;
        const rule = (await this.prisma.$queryRaw<Array<{ id: string; name: string; monthlyDivisor: unknown; surchargePercent: unknown }>>`
          SELECT id, name, "monthlyDivisor", "surchargePercent" FROM "OvertimeValuationRule"
          WHERE "isActive" = true AND "effectiveFrom" <= ${new Date(`${termination}T00:00:00Z`)} AND ("effectiveTo" IS NULL OR "effectiveTo" >= ${new Date(`${termination}T00:00:00Z`)})
            AND ("laborRegimeId" IS NULL OR "laborRegimeId" = ${ctx.contract.laborRegimeId}) AND ("legalEntityId" IS NULL OR "legalEntityId" = ${ctx.legalEntity.id})
            AND ("weeklyHours" IS NULL OR "weeklyHours" = ${ctx.contract.weeklyHours})
          ORDER BY (CASE WHEN "laborRegimeId" IS NULL THEN 0 ELSE 1 END + CASE WHEN "legalEntityId" IS NULL THEN 0 ELSE 1 END + CASE WHEN "weeklyHours" IS NULL THEN 0 ELSE 1 END) DESC, "effectiveFrom" DESC LIMIT 1`)[0];
        if (rule) {
          const unit = (fixed / Number(rule.monthlyDivisor)) * (1 + Number(rule.surchargePercent) / 100);
          compensatory.amount = Math.round(unit * hours);
          compensatory.rule = rule.name;
        } else (result.notes as string[]).push('No hay una regla vigente de valorización de horas extraordinarias para este contrato: el descanso pendiente no se valoriza.');
      }
      result.money = {
        fixedMonthly: fixed, dailyValue: daily, basis: 'Sueldo base del contrato / 30 (art. 71, componente fijo)', variableComponent: null, variableNote,
        legalAmount, compensatoryAmount: compensatory.amount, totalEstimated: (legalAmount ?? 0) + (compensatory.amount ?? 0), currency: 'CLP',
      };
    }
    return result as { regimeSupported: boolean; days: typeof days; compensatory: typeof compensatory } & Record<string, unknown>;
  }

  /** Guarda una instantánea inmutable (con SHA-256) para la trazabilidad del cálculo consultado. */
  async snapshot(employeeId: string, legalEntityId: string | null, terminationDate: Day, actor: Actor) {
    const r = await this.compute(employeeId, legalEntityId, terminationDate, true);
    const ctx = await this.vac.context(employeeId, legalEntityId, terminationDate);
    await this.gd.assertScope({ userId: actor.userId, role: actor.role ?? 'EMPLOYEE' } as never, ctx.legalEntity.id);
    const sha = sha256Hex(canonical(r));
    const id = randomUUID();
    await this.prisma.vacationValuation.create({ data: { id, employeeId, legalEntityId: ctx.legalEntity.id, terminationDate: new Date(`${terminationDate}T00:00:00Z`), kind: 'ESTIMADA', result: r as Prisma.InputJsonValue, sha256: sha, createdBy: actor.email } });
    await this.audit.record({ channel: 'ADMIN', actorUserId: actor.userId, actorEmail: actor.email, employeeId, legalEntityId: ctx.legalEntity.id, eventType: 'VALORIZACION_FERIADO_REGISTRADA', entity: 'vac_valorizacion', entityId: id, detail: { sha256: sha, terminationDate } });
    return { id, sha256: sha, result: r };
  }
}
