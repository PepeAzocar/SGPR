/**
 * Reglas puras de los algoritmos del Código del Trabajo (C2). Sin acceso a la base:
 * los parámetros legales llegan como argumentos (desde LegalParameter).
 *
 * Criterio de días (no es un parámetro legal, es el método de cálculo): mes comercial
 * de 30 días, como en la declaración de remuneraciones (días trabajados ≤ 30). Un día
 * calendario d cuenta como min(d, 30) y el último día del mes como 30; un mes completo
 * son 30 días en cualquier mes, y un tramo [a, b] vale comm(b) − comm(a) + 1.
 */
import { Prisma } from '../generated/prisma/client.js';
import type { Day } from '../payroll-data/timeline.js';

const D = Prisma.Decimal;
type Decimal = Prisma.Decimal;

export const COMMERCIAL_MONTH_DAYS = 30;

/** Redondeo a pesos (mitad hacia arriba), como se declaran remuneraciones y cotizaciones. */
export const peso = (d: Decimal): Decimal => d.toDecimalPlaces(0, D.ROUND_HALF_UP);

const lastDayOfMonth = (day: Day) => {
  const [y, m] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

/** Día comercial (1..30) de una fecha del período. */
export function commercialDay(day: Day): number {
  const d = Number(day.slice(8, 10));
  return d === lastDayOfMonth(day) ? COMMERCIAL_MONTH_DAYS : Math.min(d, COMMERCIAL_MONTH_DAYS);
}

/** Días comerciales de un tramo [from, to] dentro del mismo mes. */
export function commercialDays(from: Day, to: Day): number {
  return Math.max(0, commercialDay(to) - commercialDay(from) + 1);
}

/** Monto proporcional de un valor mensual a los días comerciales del tramo. */
export function prorate(monthly: Decimal, days: number): Decimal {
  if (days >= COMMERCIAL_MONTH_DAYS) return monthly;
  return monthly.times(days).dividedBy(COMMERCIAL_MONTH_DAYS);
}

/** Impuesto Único (tramos en UTM, factor y rebaja): (base_UTM × factor − rebaja) × UTM, ≥ 0. */
export function incomeTax(base: Decimal, utm: Decimal, brackets: Array<{ fromUtm: Decimal; toUtm: Decimal | null; factor: Decimal; deductionUtm: Decimal }>): Decimal {
  if (base.lessThanOrEqualTo(0) || utm.lessThanOrEqualTo(0)) return new D(0);
  const baseUtm = base.dividedBy(utm);
  const b = brackets.find((x) => baseUtm.greaterThan(x.fromUtm) && (x.toUtm === null || baseUtm.lessThanOrEqualTo(x.toUtm)))
    ?? brackets.find((x) => baseUtm.greaterThanOrEqualTo(x.fromUtm) && (x.toUtm === null || baseUtm.lessThanOrEqualTo(x.toUtm)));
  if (!b) return new D(0);
  const tax = baseUtm.times(b.factor).minus(b.deductionUtm).times(utm);
  return tax.greaterThan(0) ? peso(tax) : new D(0);
}

/** Tramo de la tabla normativa del Impuesto Único (valores en UTM). */
export interface NormativeTaxBracket { fromUtm: Decimal; toUtm: Decimal | null; factor: Decimal; deductionUtm: Decimal }

/** Fila de la tabla mensual en pesos generada desde la tabla normativa y la UTM del mes. */
export interface MonthlyTaxRow {
  order: number;
  fromUtm: Decimal; toUtm: Decimal | null; factor: Decimal; deductionUtm: Decimal;
  /** Renta líquida imponible "más de" (límite inferior en pesos, excluido). */
  fromClp: Decimal;
  /** Renta líquida imponible "hasta" (incluido); null = "y más". */
  toClp: Decimal | null;
  /** Cantidad a rebajar en pesos. */
  deductionClp: Decimal;
}

/**
 * Pesos con dos decimales (mitad hacia arriba), como publica el SII su tabla mensual:
 * límite = UTM × límite en UTM, rebaja = UTM × rebaja en UTM (p. ej. noviembre 2026,
 * UTM $72.440: 13,5 UTM = $977.940,00; rebaja del 2.º tramo 0,54 UTM = $39.117,60).
 */
const cents = (d: Decimal): Decimal => d.toDecimalPlaces(2, D.ROUND_HALF_UP);

/** Genera la tabla mensual del Impuesto Único en pesos (sin digitación de tramos). */
export function monthlyTaxTable(utm: Decimal, brackets: NormativeTaxBracket[]): MonthlyTaxRow[] {
  if (!utm.greaterThan(0)) throw new Error('La UTM del período debe ser mayor que cero');
  return [...brackets]
    .sort((a, b) => a.fromUtm.comparedTo(b.fromUtm))
    .map((b, i) => ({
      order: i + 1, fromUtm: b.fromUtm, toUtm: b.toUtm, factor: b.factor, deductionUtm: b.deductionUtm,
      fromClp: cents(b.fromUtm.times(utm)), toClp: b.toUtm === null ? null : cents(b.toUtm.times(utm)), deductionClp: cents(b.deductionUtm.times(utm)),
    }));
}

/**
 * Impuesto Único con la tabla mensual en pesos: tramo con base > desde y ≤ hasta;
 * impuesto = base × factor − cantidad a rebajar, en pesos enteros (mitad hacia arriba), ≥ 0.
 */
export function incomeTaxFromTable(base: Decimal, table: MonthlyTaxRow[]): { tax: Decimal; row: MonthlyTaxRow | null } {
  if (base.lessThanOrEqualTo(0) || !table.length) return { tax: new D(0), row: table[0] ?? null };
  const row = table.find((r) => base.greaterThan(r.fromClp) && (r.toClp === null || base.lessThanOrEqualTo(r.toClp))) ?? table[0];
  const tax = base.times(row.factor).minus(row.deductionClp);
  return { tax: tax.greaterThan(0) ? peso(tax) : new D(0), row };
}

/** Años completos entre dos fechas (antigüedad del contrato al día indicado). */
export function completedYears(from: Day, on: Day): number {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [y, m, d] = on.split('-').map(Number);
  return y - fy - (m < fm || (m === fm && d < fd) ? 1 : 0);
}

/** Reparte un tope entre partes proporcionalmente a su monto (para varios contratos). */
export function allocateCap(parts: Decimal[], cap: Decimal): Decimal[] {
  const total = parts.reduce((s, p) => s.plus(p), new D(0));
  if (total.lessThanOrEqualTo(cap)) return parts;
  return parts.map((p) => p.times(cap).dividedBy(total));
}

// ── CT-02 v2: remuneraciones con regla legal propia (no son fórmulas genéricas) ─────────────────────

/** Art. 32 inc. 3 CT: recargo legal de las horas extraordinarias (50 % sobre el sueldo convenido). */
export const OVERTIME_SURCHARGE = new D('0.5');

/**
 * Valor de la hora extraordinaria (art. 32 CT). Hora ordinaria = sueldo mensual × 28 / (30 × 4 × jornada semanal)
 * = sueldo × 7 / (30 × jornada); la extraordinaria lleva el 50 % de recargo. La base es el sueldo convenido para la
 * jornada ordinaria; si no existe o es inferior al ingreso mínimo mensual, la base es el ingreso mínimo (art. 32
 * inc. 3, Ley 20.281), proporcional a la jornada cuando ésta es parcial (art. 40 bis).
 * Ej.: sueldo $900.000, 44 h → hora ordinaria $4.772,73; extraordinaria $7.159,09 (factor 0,0079545).
 */
export function overtimeHourValue(i: { monthlySalary: Decimal; weeklyHours: number; imm: Decimal | null; maxWeeklyHours: number }): { base: Decimal; hourly: Decimal; overtime: Decimal; floorApplied: boolean } {
  if (!(i.weeklyHours > 0)) throw new Error('Jornada semanal no informada');
  const immFloor = i.imm ? i.imm.times(Math.min(i.weeklyHours, i.maxWeeklyHours)).dividedBy(i.maxWeeklyHours) : null;
  const floorApplied = !!immFloor && i.monthlySalary.lessThan(immFloor);
  const base = floorApplied ? immFloor! : i.monthlySalary;
  const hourly = base.times(7).dividedBy(new D(30).times(i.weeklyHours));
  return { base, hourly, overtime: hourly.times(new D(1).plus(OVERTIME_SURCHARGE)), floorApplied };
}

/** Domingos y festivos (sin contar dos veces el festivo que cae en domingo) entre dos fechas, ambas inclusive. */
export function sundaysAndHolidays(from: Day, to: Day, holidays: Day[]): { sundays: number; holidays: number; total: number } {
  const set = new Set(holidays);
  let sundays = 0, hol = 0;
  for (let d = new Date(`${from}T00:00:00.000Z`); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.toISOString().slice(0, 10);
    if (d.getUTCDay() === 0) sundays++;
    else if (set.has(day)) hol++;
  }
  return { sundays, holidays: hol, total: sundays + hol };
}

/**
 * Semana corrida (art. 45 CT): el trabajador remunerado por día, o con remuneraciones variables principales y
 * ordinarias devengadas diariamente (comisiones, tratos…), tiene derecho a los domingos y festivos pagados con el
 * promedio diario de lo devengado: (remuneración variable del período / días efectivamente trabajados) × domingos y
 * festivos del período con contrato. Qué conceptos integran la base lo decide el operador, concepto por concepto
 * (marca «Integra la base de la semana corrida»). Ej.: comisiones $600.000, 24 días trabajados, 6 domingos y
 * festivos → $600.000 / 24 × 6 = $150.000.
 */
export function weeklyRestPay(variable: Decimal, workedDays: number, restDays: number): Decimal {
  if (!(workedDays > 0) || variable.lessThanOrEqualTo(0) || restDays <= 0) return new D(0);
  return peso(variable.dividedBy(workedDays).times(restDays));
}
