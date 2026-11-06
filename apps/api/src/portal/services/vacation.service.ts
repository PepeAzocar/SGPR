import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { countBusinessDays, type Holiday } from '../engine/calendar.js';
import { addDays, type Day, dayOf, maxDay, round2, weekday as weekdayOf } from '../engine/days.js';
import { computeBalance, type Consumption, type VacationNorms } from '../engine/vacation-engine.js';
import { compensatoryBalance, dailyMinutesFor, type CompensatoryNorms } from '../engine/compensatory-engine.js';

export const FERIADO_TYPES = ['FERIADO_LEGAL', 'FERIADO_ANTICIPADO', 'FERIADO_COLECTIVO'];
export const LIVE_STATUSES = ['ENVIADA', 'OBSERVADA', 'APROBADA'];
const OPEN_END = '9000-01-01';

export interface NormValue { code: string; version: number; value: number | null; status: string; article: string; source: string }

export const todayDay = (): Day => {
  // Día civil de Chile continental (America/Santiago), independiente de la zona del servidor.
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return parts;
};
const endOf = (d: Date | null): Day | null => (d && dayOf(d) < OPEN_END ? dayOf(d) : null);

export interface EmploymentContext {
  employee: { id: string; rut: string | null; firstName: string; lastName: string; secondLastName: string | null; fullName: string };
  legalEntity: { id: string; name: string; legalName: string | null; rut: string | null; address: string | null; city: string | null; legalRepresentativeName: string | null };
  contract: { id: string; number: string; startDate: Day; endDate: Day | null; weeklyHours: number; type: string; typeName: string; requiresEndDate: boolean; regime: string; regimeName: string; position: string; costCenterId: string | null; baseSalary: number; laborRegimeId: string };
  contracts: Array<{ id: string; number: string; startDate: Day; endDate: Day | null; active: boolean }>;
  referenceDate: Day;
  chainEnd: Day | null;
  terminated: boolean;
  regimeSupported: boolean;
  regimeNotice: string | null;
  previousYears: number;
  config: { extremeZone: boolean; art74Applies: boolean; advanceAllowed: boolean; minNoticeDays: number };
}

/**
 * Servicio de feriados: lee los antecedentes oficiales (contratos, normas versionadas, calendario,
 * movimientos aprobados, reconocimientos y solicitudes) y deriva los saldos con el motor puro.
 */
@Injectable()
export class VacationService {
  constructor(private readonly prisma: PrismaService) {}

  // ── Normas versionadas ─────────────────────────────────────────────────────────────────────────
  async norm(code: string, on: Day): Promise<NormValue> {
    const rows = await this.prisma.legalNorm.findMany({ where: { code, status: { not: 'DEROGADA' }, effectiveFrom: { lte: new Date(`${on}T00:00:00Z`) } }, orderBy: { version: 'desc' } });
    const row = rows.find((r) => !r.effectiveTo || dayOf(r.effectiveTo) >= on);
    if (!row) throw new BadRequestException(`No existe una norma vigente ${code} al ${on}`);
    return { code, version: row.version, value: row.numericValue === null ? null : Number(row.numericValue), status: row.status, article: row.article, source: row.sourceName };
  }

  async vacationNorms(on: Day): Promise<{ norms: VacationNorms; used: NormValue[] }> {
    const codes = ['VAC_DIAS_BASE', 'VAC_DIAS_ZONA_EXTREMA', 'VAC_PROG_ANIOS_UMBRAL', 'VAC_PROG_CADA_ANIOS', 'VAC_PROG_MAX_ANIOS_PREVIOS', 'VAC_PROPORCIONAL_DIVISOR_MESES'];
    const used = await Promise.all(codes.map((c) => this.norm(c, on)));
    const v = (c: string) => Number(used.find((u) => u.code === c)!.value);
    return { used, norms: { baseDays: v('VAC_DIAS_BASE'), extremeZoneDays: v('VAC_DIAS_ZONA_EXTREMA'), progThresholdYears: v('VAC_PROG_ANIOS_UMBRAL'), progEveryYears: v('VAC_PROG_CADA_ANIOS'), progMaxPreviousYears: v('VAC_PROG_MAX_ANIOS_PREVIOS'), proportionalMonths: v('VAC_PROPORCIONAL_DIVISOR_MESES') } };
  }

  async compensatoryNorms(on: Day): Promise<{ norms: CompensatoryNorms; used: NormValue[] }> {
    const used = await Promise.all(['DC_FACTOR_DESCANSO', 'DC_MAX_DIAS_ANUALIDAD', 'DC_PLAZO_USO_MESES', 'DC_ANTICIPACION_DIAS'].map((c) => this.norm(c, on)));
    const v = (c: string) => used.find((u) => u.code === c)!.value;
    return { used, norms: { factor: Number(v('DC_FACTOR_DESCANSO')), maxDaysPerAnnuality: Number(v('DC_MAX_DIAS_ANUALIDAD')), useMonths: v('DC_PLAZO_USO_MESES'), noticeDays: v('DC_ANTICIPACION_DIAS') } };
  }

  normsCatalog() {
    return this.prisma.legalNorm.findMany({ orderBy: [{ code: 'asc' }, { version: 'desc' }] });
  }

  // ── Calendario ──────────────────────────────────────────────────────────────────────────────
  async holidays(from: Day, to: Day): Promise<Holiday[]> {
    const rows = await this.prisma.calendarHoliday.findMany({ where: { active: true, scope: 'NACIONAL', date: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) } }, orderBy: { date: 'asc' } });
    return rows.map((r) => ({ date: dayOf(r.date), name: r.name }));
  }

  async calendarStatus(from: Day, to: Day) {
    const years: number[] = [];
    for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) years.push(y);
    const rows = await this.prisma.calendarYear.findMany({ where: { year: { in: years } } });
    return years.map((y) => ({ year: y, status: rows.find((r) => r.year === y)?.status ?? 'SIN_CALENDARIO' }));
  }

  // ── Contexto laboral (vinculación colaborador ↔ empresa ↔ contrato) ──────────────────────────────
  async context(employeeId: string, legalEntityId?: string | null, asOf: Day = todayDay()): Promise<EmploymentContext> {
    const employee = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { id: true, rut: true, firstName: true, lastName: true, secondLastName: true } });
    if (!employee) throw new NotFoundException('Colaborador no encontrado');
    const all = await this.prisma.contract.findMany({
      where: { employeeId }, orderBy: { startDate: 'asc' },
      include: { laborRegime: { select: { code: true, name: true } }, contractType: { select: { code: true, name: true, requiresEndDate: true } }, legalEntity: true, position: { select: { title: true, costCenterId: true } } },
    });
    if (!all.length) throw new NotFoundException('No hay contratos registrados para este colaborador');
    const active = (c: (typeof all)[number]) => dayOf(c.startDate) <= asOf && (!endOf(c.endDate) || endOf(c.endDate)! >= asOf) && c.isActive;
    let leId = legalEntityId ?? null;
    if (leId && !all.some((c) => c.legalEntityId === leId)) throw new ForbiddenException('El colaborador no tiene contratos con esa empresa');
    if (!leId) leId = (all.filter(active).at(-1) ?? all.at(-1)!).legalEntityId;
    const inLe = all.filter((c) => c.legalEntityId === leId);
    const current = inLe.filter(active).at(-1) ?? inLe.at(-1)!;
    // Cadena continua de contratos con el mismo empleador que termina en el contrato actual (antigüedad).
    let reference = dayOf(current.startDate);
    let chainEnd: Day | null = endOf(current.endDate);
    for (const c of inLe) {
      const e = endOf(c.endDate);
      if (chainEnd !== null && (e === null || e > chainEnd)) chainEnd = e;
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const c of inLe) {
        const s = dayOf(c.startDate);
        const e = endOf(c.endDate);
        if (s < reference && (e === null || addDays(e, 1) >= reference)) { reference = s; changed = true; }
      }
    }
    const rec = await this.prisma.vacationRecognition.findMany({ where: { employeeId, legalEntityId: leId } });
    const cfg = await this.prisma.vacationCompanyConfig.findUnique({ where: { legalEntityId: leId } });
    const regimeSupported = current.laborRegime.code === 'CODIGO_TRABAJO';
    const le = current.legalEntity;
    return {
      employee: { ...employee, fullName: [employee.firstName, employee.lastName, employee.secondLastName].filter(Boolean).join(' ') },
      legalEntity: { id: le.id, name: le.name, legalName: le.legalName, rut: le.rut, address: le.address, city: le.city, legalRepresentativeName: le.legalRepresentativeName },
      contract: {
        id: current.id, number: current.contractNumber, startDate: dayOf(current.startDate), endDate: endOf(current.endDate), weeklyHours: current.weeklyHours,
        type: current.contractType.code, typeName: current.contractType.name, requiresEndDate: current.contractType.requiresEndDate, regime: current.laborRegime.code, regimeName: current.laborRegime.name,
        position: current.position.title, costCenterId: current.costCenterId ?? current.position.costCenterId ?? null, baseSalary: Number(current.baseSalary), laborRegimeId: current.laborRegimeId,
      },
      contracts: inLe.map((c) => ({ id: c.id, number: c.contractNumber, startDate: dayOf(c.startDate), endDate: endOf(c.endDate), active: active(c) })),
      referenceDate: reference,
      chainEnd,
      terminated: chainEnd !== null && chainEnd < asOf,
      regimeSupported,
      regimeNotice: regimeSupported ? null : `El contrato se rige por ${current.laborRegime.name}: el feriado de ese régimen no se calcula con las reglas del Código del Trabajo. Consulta tus días con Recursos Humanos.`,
      previousYears: rec.reduce((s, r) => s + Number(r.previousYears), 0),
      config: { extremeZone: cfg?.extremeZone ?? false, art74Applies: cfg?.art74Applies ?? false, advanceAllowed: cfg?.advanceAllowed ?? true, minNoticeDays: cfg?.minNoticeDays ?? 0 },
    };
  }

  /** Solicitudes vivas (aprobadas o en trámite) del colaborador con la empresa, por tipo. */
  async liveRequests(employeeId: string, legalEntityId: string, types: string[], excludeId?: string) {
    return this.prisma.absenceRequest.findMany({ where: { employeeId, legalEntityId, typeCode: { in: types }, status: { in: LIVE_STATUSES }, ...(excludeId ? { id: { not: excludeId } } : {}) }, orderBy: { startDate: 'asc' } });
  }

  /**
   * Días hábiles de una solicitud aprobada que coinciden con una licencia médica: el feriado se suspende
   * (Dictamen DT 6256/279) y esos días vuelven al saldo. Se aplica solo si la norma versionada está vigente.
   */
  async suspendedDays(employeeId: string, start: Day, end: Day, holidays: Holiday[]) {
    const overlaps = await this.medicalOverlaps(employeeId, start, end);
    const set = new Set(holidays.map((h) => h.date));
    const days = new Set<Day>();
    for (const o of overlaps) {
      for (let d = o.from > start ? o.from : start; d <= (o.to < end ? o.to : end); d = addDays(d, 1)) {
        const w = weekdayOf(d);
        if (w !== 0 && w !== 6 && !set.has(d)) days.add(d);
      }
    }
    return { days: [...days].sort(), refs: overlaps.map((o) => o.ref) };
  }

  private async consumptions(rows: Awaited<ReturnType<VacationService['liveRequests']>>, today: Day, suspend: boolean): Promise<Array<Consumption & { suspended: Day[]; suspendedRefs: string[] }>> {
    const out: Array<Consumption & { suspended: Day[]; suspendedRefs: string[] }> = [];
    for (const r of rows) {
      const s = dayOf(r.startDate), e = dayOf(r.endDate);
      const holidays = (r.calendarSnapshot as { holidays?: Holiday[] })?.holidays ?? [];
      const susp = suspend && r.status === 'APROBADA' && FERIADO_TYPES.includes(r.typeCode) ? await this.suspendedDays(r.employeeId, s, e, holidays) : { days: [] as Day[], refs: [] as string[] };
      let elapsed = 0;
      if (r.status === 'APROBADA') {
        if (e < today) elapsed = Number(r.businessDays);
        else if (s < today) elapsed = countBusinessDays(s, addDays(today, -1), holidays).businessDays;
        elapsed -= susp.days.filter((d) => d < today).length;
      }
      out.push({ id: r.id, number: r.number, startDate: s, endDate: e, businessDays: Math.max(Number(r.businessDays) - susp.days.length, 0), status: r.status as Consumption['status'], elapsedBusinessDays: Math.max(elapsed, 0), suspended: susp.days, suspendedRefs: susp.refs });
    }
    return out;
  }

  /** Saldo de feriado legal (incluye progresivo y anticipados) a la fecha `asOf`. */
  async vacationBalance(ctx: EmploymentContext, asOf: Day = todayDay(), excludeRequestId?: string) {
    const { norms, used } = await this.vacationNorms(asOf);
    const rows = await this.liveRequests(ctx.employee.id, ctx.legalEntity.id, FERIADO_TYPES, excludeRequestId);
    const movements = await this.prisma.vacationMovement.findMany({ where: { employeeId: ctx.employee.id, legalEntityId: ctx.legalEntity.id, balanceKind: 'FERIADO' }, orderBy: { effectiveDate: 'asc' } });
    const suspendNorm = await this.norm('VAC_SUSPENSION_LICENCIA', asOf).catch(() => null);
    const consumptions = await this.consumptions(rows, todayDay(), suspendNorm?.value === 1);
    const suspensions = consumptions.filter((c) => c.suspended.length).map((c) => ({ number: c.number, days: c.suspended.length, dates: c.suspended, refs: c.suspendedRefs }));
    const balance = computeBalance({
      reference: ctx.referenceDate, asOf, contractEnd: ctx.chainEnd, previousYears: ctx.previousYears, norms, extremeZone: ctx.config.extremeZone,
      consumptions,
      adjustments: movements.filter((m) => dayOf(m.effectiveDate) <= asOf).map((m) => ({ days: Number(m.days), kind: m.kind, effectiveDate: dayOf(m.effectiveDate) })),
    });
    if (ctx.config.art74Applies) balance.warnings.push('Tu empleador declaró que la empresa interrumpe sus actividades durante el año (art. 74 del Código del Trabajo): en ese caso el feriado se entiende cubierto por la interrupción. Consulta con Recursos Humanos.');
    for (const x of suspensions) balance.warnings.push(`Tu feriado ${x.number} se suspendió ${x.days} día(s) hábil(es) por licencia médica: esos días vuelven a tu saldo (criterio de la Dirección del Trabajo). Coordina con tu jefatura cuándo tomarlos.`);
    return { balance, normsUsed: suspendNorm ? [...used, suspendNorm] : used, requests: rows, movements, suspensions };
  }

  /** Saldo de días libres otorgados por la empresa. */
  async companyDaysBalance(employeeId: string, legalEntityId: string, excludeRequestId?: string) {
    const [mov, reqs] = await Promise.all([
      this.prisma.vacationMovement.findMany({ where: { employeeId, legalEntityId, balanceKind: 'DIA_EMPRESA' } }),
      this.liveRequests(employeeId, legalEntityId, ['DIA_EMPRESA'], excludeRequestId),
    ]);
    const granted = round2(mov.reduce((s, m) => s + Number(m.days), 0));
    const used = round2(reqs.filter((r) => r.status === 'APROBADA').reduce((s, r) => s + Number(r.businessDays), 0));
    const pending = round2(reqs.filter((r) => r.status !== 'APROBADA').reduce((s, r) => s + Number(r.businessDays), 0));
    return { granted, used, pending, available: round2(granted - used - pending), movements: mov };
  }

  /** Saldo de descanso compensatorio por horas extraordinarias (independiente del feriado). */
  async compensatoryBalance(ctx: EmploymentContext, excludeRequestId?: string) {
    const [credits, reqs, pacts] = await Promise.all([
      this.prisma.compensatoryCredit.findMany({ where: { employeeId: ctx.employee.id, legalEntityId: ctx.legalEntity.id }, orderBy: { workDate: 'asc' } }),
      this.liveRequests(ctx.employee.id, ctx.legalEntity.id, ['DESC_COMPENSATORIO_HE'], excludeRequestId),
      this.prisma.compensatoryPact.findMany({ where: { employeeId: ctx.employee.id, legalEntityId: ctx.legalEntity.id }, orderBy: { validFrom: 'desc' } }),
    ]);
    const daily = dailyMinutesFor(ctx.contract.weeklyHours);
    const b = compensatoryBalance(
      credits.map((c) => ({ id: c.id, workDate: dayOf(c.workDate), restMinutes: c.restMinutes, dailyMinutes: c.dailyMinutes, annualityStart: dayOf(c.annualityStart), expiresAt: c.expiresAt ? dayOf(c.expiresAt) : null })),
      reqs.map((r) => ({ businessDays: Number(r.businessDays), status: r.status as 'APROBADA', startDate: dayOf(r.startDate) })),
      daily, todayDay(),
    );
    const today = todayDay();
    const pact = pacts.find((p) => p.status === 'VIGENTE' && dayOf(p.validFrom) <= today && (!p.validTo || dayOf(p.validTo) >= today)) ?? null;
    return { ...b, dailyMinutes: daily, pact, pacts, requests: reqs };
  }

  /** Superposición con licencias médicas o ausencias por enfermedad registradas. */
  async medicalOverlaps(employeeId: string, start: Day, end: Day) {
    const s = new Date(`${start}T00:00:00Z`), e = new Date(`${end}T00:00:00Z`);
    const [ml, lv] = await Promise.all([
      this.prisma.medicalLeave.findMany({ where: { employeeId, annulledAt: null, startDate: { lte: e }, endDate: { gte: s } }, select: { leaveNumber: true, startDate: true, endDate: true } }),
      this.prisma.leave.findMany({ where: { employeeId, type: 'SICK_LEAVE', status: { not: 'REJECTED' }, startDate: { lte: new Date(`${end}T23:59:59Z`) }, endDate: { gte: s } }, select: { id: true, startDate: true, endDate: true } }),
    ]);
    return [...ml.map((m) => ({ ref: `Licencia ${m.leaveNumber}`, from: dayOf(m.startDate), to: dayOf(m.endDate) })), ...lv.map((l) => ({ ref: 'Ausencia por enfermedad', from: dayOf(l.startDate), to: dayOf(l.endDate) }))];
  }

  /** Resumen completo de saldos (para el portal y la consulta interna). */
  async summary(employeeId: string, legalEntityId?: string | null) {
    const ctx = await this.context(employeeId, legalEntityId);
    const today = todayDay();
    const vac = ctx.regimeSupported ? await this.vacationBalance(ctx, today) : null;
    const [company, comp] = await Promise.all([this.companyDaysBalance(employeeId, ctx.legalEntity.id), this.compensatoryBalance(ctx)]);
    const nextAnniversary = vac?.balance.annualities.find((a) => a.status === 'EN_CURSO')?.acquiredOn ?? null;
    return {
      employee: ctx.employee, legalEntity: { id: ctx.legalEntity.id, name: ctx.legalEntity.name }, contract: ctx.contract, contracts: ctx.contracts,
      referenceDate: ctx.referenceDate, terminated: ctx.terminated, regimeSupported: ctx.regimeSupported, regimeNotice: ctx.regimeNotice, config: ctx.config,
      previousYears: ctx.previousYears, today, nextAnniversary,
      vacation: vac ? { ...vac.balance, normsUsed: vac.normsUsed, nextAnniversary } : null,
      companyDays: { granted: company.granted, used: company.used, pending: company.pending, available: company.available },
      compensatory: { availableDays: comp.availableDays, availableDaysExact: comp.availableDaysExact, availableMinutes: comp.availableMinutes, pendingMinutes: comp.pendingMinutes, expiredDays: comp.expiredDays, dailyMinutes: comp.dailyMinutes, hasPact: !!comp.pact, totalMinutes: comp.totalMinutes, usedMinutes: comp.usedMinutes, credits: comp.credits.map((c) => ({ workDate: c.workDate, restMinutes: c.restMinutes, remainingMinutes: c.remainingMinutes, expiresAt: c.expiresAt, expired: c.expired })) },
    };
  }

  /** Historial de movimientos del feriado (derecho por anualidad, ajustes aprobados y solicitudes). */
  async movements(employeeId: string, legalEntityId?: string | null) {
    const ctx = await this.context(employeeId, legalEntityId);
    if (!ctx.regimeSupported) return { items: [], regimeNotice: ctx.regimeNotice };
    const { balance } = await this.vacationBalance(ctx);
    const reqs = await this.prisma.absenceRequest.findMany({ where: { employeeId, legalEntityId: ctx.legalEntity.id }, orderBy: { createdAt: 'asc' } });
    const mov = await this.prisma.vacationMovement.findMany({ where: { employeeId, legalEntityId: ctx.legalEntity.id }, orderBy: { createdAt: 'asc' } });
    const items: Array<{ date: Day; kind: string; description: string; days: number | null; reference: string | null }> = [];
    for (const a of balance.annualities) {
      if (a.status === 'ADQUIRIDA') items.push({ date: a.acquiredOn, kind: 'DERECHO_ADQUIRIDO', description: `Anualidad ${a.index} (${a.from} al ${a.to}): ${a.baseDays} días${a.progressiveDays ? ` + ${a.progressiveDays} progresivo` : ''}`, days: a.totalDays, reference: null });
    }
    for (const m of mov) items.push({ date: dayOf(m.effectiveDate), kind: m.kind, description: `${m.balanceKind === 'DIA_EMPRESA' ? 'Días de la empresa' : 'Feriado'}: ${m.reason}`, days: Number(m.days), reference: m.proposalId });
    for (const r of reqs) {
      const sign = r.status === 'APROBADA' ? -1 : 0;
      items.push({ date: dayOf(r.createdAt), kind: `SOLICITUD_${r.status}`, description: `${r.number} · ${r.typeCode} del ${dayOf(r.startDate)} al ${dayOf(r.endDate)}`, days: sign ? -Number(r.businessDays) : null, reference: r.number });
    }
    items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    return { items, regimeNotice: null };
  }

  /** Fecha válida (AAAA-MM-DD) o error de validación. */
  static day(v: unknown, label: string): Day {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || dayOf(new Date(`${v}T00:00:00Z`)) !== v) throw new BadRequestException(`${label}: fecha inválida (AAAA-MM-DD)`);
    return v;
  }
}

export { maxDay };
