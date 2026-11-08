export type TransferStatus = 'PENDIENTE' | 'EN_ARCHIVO' | 'CARGADA' | 'ACEPTADA' | 'RECHAZADA' | 'EJECUTADA' | 'DEVUELTA' | 'CONCILIADA' | 'DISCREPANCIA' | 'ANULADA';
export type BankOutcome = 'ACEPTADA' | 'RECHAZADA' | 'EJECUTADA' | 'DEVUELTA';

const NEXT: Partial<Record<TransferStatus, BankOutcome[]>> = { CARGADA: ['ACEPTADA', 'RECHAZADA', 'EJECUTADA'], ACEPTADA: ['RECHAZADA', 'EJECUTADA'], EJECUTADA: ['DEVUELTA'], CONCILIADA: ['DEVUELTA'] };

/** Resultado de aplicar la respuesta del banco; una ejecución con otro monto es discrepancia, no pago. */
export function applyOutcome(current: TransferStatus, outcome: BankOutcome, amount: string, confirmed?: string | null): { status: TransferStatus } | { error: string } {
  if (!NEXT[current]?.includes(outcome)) return { error: `No corresponde ${outcome} desde ${current}` };
  if (outcome === 'EJECUTADA') {
    if (confirmed === undefined || confirmed === null || confirmed === '') return { error: 'La ejecución requiere el monto informado por el banco' };
    if (Number(confirmed) !== Number(amount)) return { status: 'DISCREPANCIA' };
  }
  return { status: outcome };
}

/** Sigue viva o pagada: impide un segundo pago del mismo origen. */
export const LIVE: TransferStatus[] = ['PENDIENTE', 'EN_ARCHIVO', 'CARGADA', 'ACEPTADA', 'EJECUTADA', 'CONCILIADA', 'DISCREPANCIA'];
export const IN_FLIGHT: TransferStatus[] = ['PENDIENTE', 'EN_ARCHIVO', 'CARGADA', 'ACEPTADA'];
export const PAID: TransferStatus[] = ['EJECUTADA', 'CONCILIADA'];
export const canRetry = (s: string) => s === 'RECHAZADA' || s === 'DEVUELTA';
export const batchDone = (statuses: string[]) => statuses.every((s) => !['PENDIENTE', 'EN_ARCHIVO', 'CARGADA', 'ACEPTADA', 'EJECUTADA'].includes(s));

export const maskAccount = (n: string) => (n.length <= 4 ? '****' : `${'*'.repeat(n.length - 4)}${n.slice(-4)}`);
export const validAccount = (n: string) => /^[0-9-]{4,30}$/.test(n);

/** Otros beneficiarios con la misma cuenta y banco: se excluyen hasta revisar. */
export function sharedAccounts(rows: Array<{ employeeId: string; bankId: string; accountNumber: string }>) {
  const owners = new Map<string, Set<string>>();
  for (const r of rows) owners.set(`${r.bankId}/${r.accountNumber}`, (owners.get(`${r.bankId}/${r.accountNumber}`) ?? new Set()).add(r.employeeId));
  return new Set(rows.filter((r) => owners.get(`${r.bankId}/${r.accountNumber}`)!.size > 1).map((r) => r.employeeId));
}
