/**
 * Días de calendario como texto 'AAAA-MM-DD' (sin hora ni zona horaria): el feriado se cuenta en días
 * civiles, y así ninguna conversión de zona horaria desplaza un día.
 */
export type Day = string;

const MS = 86_400_000;
const toUtc = (d: Day) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
const fromUtc = (t: number): Day => new Date(t).toISOString().slice(0, 10);

export function isDay(v: unknown): v is Day {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  return fromUtc(toUtc(v)) === v;
}
export const dayOf = (d: Date): Day => d.toISOString().slice(0, 10);
export const asDate = (d: Day) => new Date(`${d}T00:00:00.000Z`);
export const addDays = (d: Day, n: number): Day => fromUtc(toUtc(d) + n * MS);
export const diffDays = (a: Day, b: Day) => Math.round((toUtc(b) - toUtc(a)) / MS);
/** 0 = domingo … 6 = sábado. */
export const weekday = (d: Day) => new Date(toUtc(d)).getUTCDay();
export const minDay = (a: Day, b: Day) => (a < b ? a : b);
export const maxDay = (a: Day, b: Day) => (a > b ? a : b);

/** Mismo día del año n años después; un 29 de febrero cae el 28 de febrero en un año no bisiesto. */
export function addYears(d: Day, n: number): Day {
  const y = Number(d.slice(0, 4)) + n;
  const m = d.slice(5, 7);
  let dd = d.slice(8, 10);
  if (m === '02' && dd === '29' && !(y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0))) dd = '28';
  return `${String(y).padStart(4, '0')}-${m}-${dd}`;
}

export function addMonths(d: Day, n: number): Day {
  const y = Number(d.slice(0, 4));
  const m = Number(d.slice(5, 7)) - 1 + n;
  const ny = y + Math.floor(m / 12);
  const nm = ((m % 12) + 12) % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  const dd = Math.min(Number(d.slice(8, 10)), last);
  return `${String(ny).padStart(4, '0')}-${String(nm + 1).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

/** Meses completos y días restantes entre dos fechas (from incluido, to excluido). */
export function monthsAndDays(from: Day, to: Day): { months: number; days: number } {
  if (to <= from) return { months: 0, days: 0 };
  let months = 0;
  while (addMonths(from, months + 1) <= to) months++;
  return { months, days: diffDays(addMonths(from, months), to) };
}

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
