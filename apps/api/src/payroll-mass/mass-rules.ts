import { Prisma } from '../generated/prisma/client.js';
import { cleanRut, isValidRut } from '../common/validators/rut.util.js';
import type { ReadCell } from '../common/utils/xlsx-reader.js';

type Num = string | number | Prisma.Decimal;
const D = (v: Num) => new Prisma.Decimal(v);

export type MassMode = 'FIJO' | 'PORCENTAJE' | 'DIFERENCIADO';

/** Monto por colaborador; null significa que no se puede calcular y se excluye con su motivo. */
export function massAmount(mode: MassMode, value: Prisma.Decimal | null, base: Prisma.Decimal | null, own: Prisma.Decimal | null): { amount: Prisma.Decimal | null; reason?: string } {
  if (mode === 'FIJO') return value?.greaterThan(0) ? { amount: value.toDecimalPlaces(0) } : { amount: null, reason: 'Monto fijo inválido' };
  if (mode === 'DIFERENCIADO') return own?.greaterThan(0) ? { amount: own } : { amount: null, reason: 'Sin monto positivo informado' };
  if (!value || value.lessThanOrEqualTo(0)) return { amount: null, reason: 'Porcentaje inválido' };
  if (!base || base.lessThanOrEqualTo(0)) return { amount: null, reason: 'Sin base de cálculo en lo liquidado' };
  return { amount: base.times(value).dividedBy(100).toDecimalPlaces(0) };
}

export interface ImportRow { row: number; rut: string | null; amount: string | null; error: string | null }

/** Prevalida la planilla: columnas RUT y MONTO en la primera fila. Nada se aplica aquí. */
export function parseImport(rows: ReadCell[][]): { rows: ImportRow[]; error: string | null } {
  const head = (rows[0] ?? []).map((c) => String(c ?? '').trim().toUpperCase());
  const r = head.findIndex((h) => h === 'RUT' || h === 'RUN'), m = head.findIndex((h) => h === 'MONTO');
  if (r < 0 || m < 0) return { rows: [], error: 'La planilla debe tener las columnas RUT y MONTO' };
  const seen = new Set<string>();
  const out: ImportRow[] = [];
  rows.slice(1).forEach((cells, i) => {
    if (cells.every((c) => c === null || c === '')) return;
    const rut = cells[r] === null || cells[r] === undefined ? null : cleanRut(String(cells[r]));
    const raw = cells[m];
    const n = typeof raw === 'number' ? raw : raw === null || raw === undefined || raw === '' ? NaN : Number(String(raw).replace(/\./g, '').replace(',', '.'));
    let error: string | null = null;
    if (!rut || !isValidRut(rut)) error = 'RUT inválido';
    else if (seen.has(rut)) error = 'RUT repetido en la planilla';
    else if (!Number.isFinite(n) || n <= 0) error = 'Monto inválido';
    if (rut) seen.add(rut);
    out.push({ row: i + 2, rut, amount: error ? null : String(Math.round(n)), error });
  });
  return { rows: out, error: out.length ? null : 'La planilla no tiene filas' };
}

export interface LedgerInput { accrued: Prisma.Decimal; advanced: Prisma.Decimal; inProcess: Prisma.Decimal; finalNet: Prisma.Decimal | null }
/** Mantiene separados devengado, anticipado, en proceso, líquido definitivo y saldo pendiente. */
export function ledger(x: LedgerInput) {
  return { devengado: x.accrued.toString(), anticipado: x.advanced.toString(), enProceso: x.inProcess.toString(), liquidoDefinitivo: x.finalNet?.toString() ?? null, saldoPendiente: x.accrued.minus(x.advanced).minus(x.inProcess).toString() };
}

export function treatmentErrors(concept: { name: string; type: string; isActive: boolean; treatmentValidatedAt: Date | null } | null, type: 'EARNING' | 'DEDUCTION', label: string) {
  if (!concept) return [`${label}: concepto no encontrado`];
  const e: string[] = [];
  if (!concept.isActive) e.push(`${label}: concepto inactivo`);
  if (concept.type !== type) e.push(`${label}: debe ser ${type === 'EARNING' ? 'un haber' : 'un descuento'}`);
  if (!concept.treatmentValidatedAt) e.push(`${label}: ${concept.name} no tiene validado su tratamiento previsional y tributario`);
  return e;
}

export const sum = (xs: Array<Num>) => xs.reduce<Prisma.Decimal>((t, x) => t.plus(x), D(0));
