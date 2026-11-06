import { addDays, type Day, weekday } from './days.js';

export interface Holiday { date: Day; name: string }
export interface ExcludedDay { date: Day; reason: 'SABADO' | 'DOMINGO' | 'FERIADO'; name?: string }

/**
 * Días hábiles para el feriado (art. 69 CT): lunes a viernes que no sean festivos. El sábado se
 * considera siempre inhábil para el feriado, cualquiera sea la distribución de la jornada.
 */
export function countBusinessDays(start: Day, end: Day, holidays: Holiday[]) {
  const map = new Map(holidays.map((h) => [h.date, h.name]));
  const excluded: ExcludedDay[] = [];
  let count = 0;
  let calendar = 0;
  for (let d = start; d <= end; d = addDays(d, 1)) {
    calendar++;
    const w = weekday(d);
    if (w === 6) excluded.push({ date: d, reason: 'SABADO' });
    else if (w === 0) excluded.push({ date: d, reason: 'DOMINGO' });
    else if (map.has(d)) excluded.push({ date: d, reason: 'FERIADO', name: map.get(d) });
    else count++;
  }
  return { businessDays: count, calendarDays: calendar, excluded };
}

export const isBusinessDay = (d: Day, holidays: Set<Day>) => weekday(d) !== 0 && weekday(d) !== 6 && !holidays.has(d);

/**
 * Conversión de días hábiles a corridos al término del contrato: desde el día siguiente al término se
 * recorren los días hábiles que correspondan, agregando sábados, domingos y festivos intermedios. La
 * fracción final de día hábil se suma como fracción de día corrido.
 */
export function businessToCalendar(afterDay: Day, businessDays: number, holidays: Holiday[]) {
  const set = new Set(holidays.map((h) => h.date));
  const whole = Math.floor(businessDays + 1e-9);
  const fraction = Math.round((businessDays - whole) * 100) / 100;
  let calendar = 0;
  let counted = 0;
  let d = afterDay;
  let last: Day | null = null;
  while (counted < whole) {
    d = addDays(d, 1);
    calendar++;
    if (isBusinessDay(d, set)) { counted++; last = d; }
  }
  return { calendarDays: Math.round((calendar + fraction) * 100) / 100, lastDay: last, wholeBusinessDays: whole, fraction };
}
