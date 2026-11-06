import { addMonths, addYears, type Day, round2 } from './days.js';

/**
 * Descanso compensatorio por horas extraordinarias (art. 32 CT, Ley 21.561). Control independiente
 * del feriado legal: estos días NUNCA se descuentan de los quince días hábiles de feriado.
 */
export interface CompensatoryNorms { factor: number; maxDaysPerAnnuality: number; useMonths: number | null; noticeDays: number | null }

/** Jornada diaria en minutos, con la jornada semanal distribuida en cinco días (supuesto informado). */
export const dailyMinutesFor = (weeklyHours: number, daysPerWeek = 5) => Math.round((weeklyHours * 60) / daysPerWeek);

export const restMinutesFor = (overtimeMinutes: number, factor: number) => Math.round(overtimeMinutes * factor);

/** Inicio de la anualidad contractual que contiene `day`. */
export function annualityStartFor(contractStart: Day, day: Day): Day {
  let n = 0;
  while (addYears(contractStart, n + 1) <= day) n++;
  return addYears(contractStart, n);
}

export interface Credit { id: string; workDate: Day; restMinutes: number; dailyMinutes: number; annualityStart: Day; expiresAt: Day | null }

/** Verifica el tope anual: los días ya acreditados en la anualidad más el nuevo crédito no pueden superar el máximo. */
export function capCheck(existing: Credit[], annualityStart: Day, newRestMinutes: number, dailyMinutes: number, n: CompensatoryNorms) {
  const creditedDays = existing.filter((c) => c.annualityStart === annualityStart).reduce((s, c) => s + c.restMinutes / c.dailyMinutes, 0);
  const newDays = newRestMinutes / dailyMinutes;
  const raw = creditedDays + newDays;
  // Se compara el valor exacto (sin redondear): un minuto sobre el tope ya lo excede.
  return { creditedDays: round2(creditedDays), newDays: round2(newDays), total: round2(raw), allowed: raw <= n.maxDaysPerAnnuality + 1e-9 };
}

export const expiryFor = (workDate: Day, n: CompensatoryNorms): Day | null => (n.useMonths ? addMonths(workDate, n.useMonths) : null);

export interface CompUse { businessDays: number; status: 'APROBADA' | 'ENVIADA' | 'OBSERVADA'; startDate: Day }

/**
 * Saldo en minutos y en jornadas completas. Los usos aprobados se imputan a los créditos más antiguos;
 * los créditos vencidos con saldo se informan como «no compensados oportunamente: deben pagarse»
 * (nunca se eliminan).
 */
export function compensatoryBalance(credits: Credit[], uses: CompUse[], dailyMinutes: number, today: Day) {
  const sorted = [...credits].sort((a, b) => (a.workDate < b.workDate ? -1 : 1));
  const usedMinutes = uses.filter((u) => u.status === 'APROBADA').reduce((s, u) => s + u.businessDays * dailyMinutes, 0);
  const pendingMinutes = uses.filter((u) => u.status !== 'APROBADA').reduce((s, u) => s + u.businessDays * dailyMinutes, 0);
  let consume = usedMinutes;
  let expiredMinutes = 0;
  let liveMinutes = 0;
  const rows = sorted.map((c) => {
    const take = Math.min(c.restMinutes, consume);
    consume -= take;
    const remaining = c.restMinutes - take;
    const expired = !!c.expiresAt && c.expiresAt < today && remaining > 0;
    if (expired) expiredMinutes += remaining; else liveMinutes += remaining;
    return { ...c, usedMinutes: take, remainingMinutes: remaining, expired };
  });
  const availableMinutes = Math.max(liveMinutes - pendingMinutes, 0);
  return {
    credits: rows,
    totalMinutes: sorted.reduce((s, c) => s + c.restMinutes, 0),
    usedMinutes, pendingMinutes, expiredMinutes, availableMinutes,
    availableDays: Math.floor(availableMinutes / dailyMinutes + 1e-9),
    availableDaysExact: round2(availableMinutes / dailyMinutes),
    expiredDays: round2(expiredMinutes / dailyMinutes),
    overdraft: usedMinutes > sorted.reduce((s, c) => s + c.restMinutes, 0),
  };
}
