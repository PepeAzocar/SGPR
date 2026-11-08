import { Prisma } from '../generated/prisma/client.js';
import { isValidRut } from '../common/validators/rut.util.js';

type Num = string | number | Prisma.Decimal;
const D = (v: Num) => new Prisma.Decimal(v);
export interface MonthRow { month: number; tributable: string; impuesto: string; noGravado: string; factor: string | null; tributableActualizado: string | null; impuestoActualizado: string | null }
export interface ResultRow { employeeId: string; month: number; tributable: Num; impuesto: Num; noGravado: Num }
export interface Validation { severity: 'ERROR' | 'ADVERTENCIA'; code: string; message: string }

/** Consolida por mes de devengo; regular y correcciones cerradas se suman en su período. */
export function consolidate(rows: ResultRow[], factors: Map<number, Prisma.Decimal>) {
  const out = new Map<string, MonthRow[]>();
  const keyed = new Map<string, { t: Prisma.Decimal; i: Prisma.Decimal; n: Prisma.Decimal }>();
  for (const r of rows) {
    const k = `${r.employeeId}/${r.month}`, c = keyed.get(k) ?? { t: D(0), i: D(0), n: D(0) };
    keyed.set(k, { t: c.t.plus(r.tributable), i: c.i.plus(r.impuesto), n: c.n.plus(r.noGravado) });
  }
  for (const [k, c] of [...keyed.entries()].sort((a, b) => Number(a[0].split('/')[1]) - Number(b[0].split('/')[1]))) {
    const [employeeId, m] = k.split('/'), month = Number(m), f = factors.get(month) ?? null;
    out.set(employeeId, [...(out.get(employeeId) ?? []), { month, tributable: c.t.toFixed(0), impuesto: c.i.toFixed(0), noGravado: c.n.toFixed(0), factor: f?.toString() ?? null, tributableActualizado: f ? c.t.times(f).toFixed(0) : null, impuestoActualizado: f ? c.i.times(f).toFixed(0) : null }]);
  }
  return out;
}

export function employeeTotals(months: MonthRow[]) {
  const s = (k: keyof MonthRow) => months.reduce<Prisma.Decimal>((t, m) => t.plus((m[k] as string | null) ?? 0), D(0)).toFixed(0);
  return { tributable: s('tributable'), impuesto: s('impuesto'), noGravado: s('noGravado'), tributableActualizado: s('tributableActualizado'), impuestoActualizado: s('impuestoActualizado'), meses: months.filter((m) => D(m.tributable).greaterThan(0)).length };
}

export function validateEmployee(e: { rut: string; name: string }, months: MonthRow[]): Validation[] {
  const v: Validation[] = [], t = employeeTotals(months);
  if (!isValidRut(e.rut)) v.push({ severity: 'ERROR', code: 'RUT', message: `${e.name}: RUT inválido` });
  if (D(t.tributable).lessThan(0)) v.push({ severity: 'ERROR', code: 'NEGATIVO', message: `${e.name}: renta tributable anual negativa` });
  if (D(t.impuesto).lessThan(0)) v.push({ severity: 'ERROR', code: 'NEGATIVO', message: `${e.name}: retención anual negativa` });
  if (D(t.tributable).isZero() && D(t.impuesto).greaterThan(0)) v.push({ severity: 'ADVERTENCIA', code: 'SIN_BASE', message: `${e.name}: retención sin renta tributable` });
  return v;
}

export function factorErrors(found: number[]): Validation[] {
  const missing = Array.from({ length: 12 }, (_x, i) => i + 1).filter((m) => !found.includes(m));
  return missing.length ? [{ severity: 'ERROR', code: 'FACTOR', message: `Faltan factores de actualización de los meses ${missing.join(', ')}` }] : [];
}

export const hasErrors = (v: Validation[]) => v.some((x) => x.severity === 'ERROR');
