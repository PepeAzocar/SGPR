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
