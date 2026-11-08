import type { Prisma } from '../../generated/prisma/client.js';
import { closedPeriodsIn, type Day } from '../../employee-afp/afp-rules.js';

export type PayrollLockState = 'CALCULATED' | 'APPROVED' | 'CLOSED';
const LABEL: Record<PayrollLockState, string> = { CALCULATED: 'Calculada', APPROVED: 'Aprobada', CLOSED: 'Cerrada' };

/** Nómina que usa un antecedente, con su estado real. Solo aprobadas y cerradas impiden modificarlo. */
export interface PayrollLock {
  year: number; month: number; period: string; processId: string | null; processType: string | null; correctionNumber: number | null;
  nomina: string; state: PayrollLockState; stateLabel: string; paymentLocked: boolean; blocking: boolean;
}

/** Selección común para construir los bloqueos desde una liquidación. */
export const LOCK_RESULT_SELECT = {
  status: true,
  payrollPeriod: { select: { year: true, month: true } },
  process: { select: { id: true, type: true, status: true, correctionNumber: true, paymentLockedAt: true } },
} as const;

export interface LockSource {
  status: string;
  payrollPeriod: { year: number; month: number };
  process: { id: string; type: string; status: string; correctionNumber: number | null; paymentLockedAt: Date | null } | null;
}

const stateOf = (r: LockSource): PayrollLockState =>
  r.status === 'FINAL' || r.process?.status === 'CLOSED' ? 'CLOSED' : r.process?.status === 'APPROVED' || r.process?.paymentLockedAt ? 'APPROVED' : 'CALCULATED';
const nominaOf = (p: LockSource['process']) => (p?.type === 'CORRECTION' ? `Corrección N° ${p.correctionNumber}` : 'Nómina regular');
const RANK: Record<PayrollLockState, number> = { CALCULATED: 0, APPROVED: 1, CLOSED: 2 };

/** Una fila por nómina (la de estado más avanzado), sin procesos anulados, ordenadas por período. */
export function toLocks(rows: LockSource[]): PayrollLock[] {
  const out = new Map<string, PayrollLock>();
  for (const r of rows) {
    if (r.process?.status === 'CANCELLED' && r.status !== 'FINAL') continue;
    const { year, month } = r.payrollPeriod;
    const period = `${year}-${String(month).padStart(2, '0')}`;
    const state = stateOf(r);
    const key = r.process?.id ?? period;
    const prev = out.get(key);
    if (prev && RANK[prev.state] >= RANK[state]) continue;
    out.set(key, {
      year, month, period, processId: r.process?.id ?? null, processType: r.process?.type ?? null, correctionNumber: r.process?.correctionNumber ?? null,
      nomina: nominaOf(r.process), state, stateLabel: LABEL[state], paymentLocked: !!r.process?.paymentLockedAt, blocking: state !== 'CALCULATED',
    });
  }
  return [...out.values()].sort((a, b) => a.period.localeCompare(b.period) || (a.correctionNumber ?? 0) - (b.correctionNumber ?? 0));
}

type LockDb = Pick<Prisma.TransactionClient, 'payrollResult'>;

/** Nóminas del colaborador con resultado vigente o definitivo. */
export async function employeeLocks(db: LockDb, employeeId: string) {
  return toLocks(await db.payrollResult.findMany({ where: { employeeId, OR: [{ status: 'FINAL' }, { isCurrent: true }] }, select: LOCK_RESULT_SELECT }));
}

export const locksIn = (locks: PayrollLock[], range: { from: Day; to: Day | null }) =>
  locks.filter((l) => closedPeriodsIn(range, [{ year: l.year, month: l.month }]).length > 0);

export const blockingLocks = (locks: PayrollLock[]) => locks.filter((l) => l.blocking);

/** Texto para mensajes: «Nómina regular 2026-11 (Cerrada); Corrección N° 1 2026-11 (Aprobada)». */
export const describeLocks = (locks: PayrollLock[]) => locks.map((l) => `${l.nomina} ${l.period} (${l.stateLabel})`).join('; ');
