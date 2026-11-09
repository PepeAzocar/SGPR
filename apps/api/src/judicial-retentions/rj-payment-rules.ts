/** RJ-02: reglas puras de destinatarios, cuentas autorizadas y circuito de pago. */
import { Prisma } from '../generated/prisma/client.js';

type Decimal = Prisma.Decimal;
const D = Prisma.Decimal;

export const MODALITIES = ['TRANSFERENCIA', 'DEPOSITO_JUDICIAL', 'OTRO_AUTORIZADO'] as const;
export type PayModality = (typeof MODALITIES)[number];
export const PRODUCTS = ['CUENTA_ALIMENTOS', 'CUENTA_CORRIENTE', 'CUENTA_VISTA', 'CUENTA_AHORRO', 'CUENTA_TRIBUNAL'] as const;

export const PAYMENT_STATES = ['PENDIENTE', 'PREPARADA', 'REVISADA', 'AUTORIZADA', 'ENVIADA', 'PAGADA', 'PARCIAL', 'RECHAZADA', 'CONCILIADA', 'ANULADA'] as const;
export type PaymentState = (typeof PAYMENT_STATES)[number];
/** Estados que no comprometen el monto de la instrucción (solo cuenta lo efectivamente pagado). */
export const VOID_STATES: PaymentState[] = ['RECHAZADA', 'ANULADA'];

export interface AccountRequest {
  orderType: string; modality: PayModality; productType: string | null; bankId: string | null; accountNumber: string | null;
  resolutionId: string | null; resolutionApproved: boolean; equivalentInstrument: string | null;
}

/** Destino válido: siempre con resolución aprobada; la pensión exige cuenta exclusiva o instrumento dispuesto judicialmente. */
export function accountIssues(a: AccountRequest): string[] {
  const out: string[] = [];
  if (!a.resolutionId || !a.resolutionApproved) out.push('El destino debe estar autorizado por una resolución aprobada de la obligación');
  if (a.modality === 'TRANSFERENCIA') {
    if (!a.bankId) out.push('Indique el banco');
    if (!a.accountNumber || !/^[0-9A-Za-z-]{4,30}$/.test(a.accountNumber)) out.push('Indique un número de cuenta válido');
    if (!a.productType) out.push('Indique el tipo de producto bancario');
  }
  if (a.modality === 'OTRO_AUTORIZADO' && !a.equivalentInstrument) out.push('Describa el mecanismo expresamente autorizado por la resolución');
  if (a.orderType === 'PENSION_ALIMENTOS' && a.modality === 'TRANSFERENCIA' && a.productType !== 'CUENTA_ALIMENTOS' && !a.equivalentInstrument) {
    out.push('La pensión de alimentos exige la cuenta exclusiva u otro instrumento equivalente dispuesto judicialmente');
  }
  return out;
}

/** Quien revisa y quien aprueba deben ser distintos entre sí y de quien registró. */
export function reviewIssue(chain: Array<string | null | undefined>, userId: string) {
  return chain.includes(userId) ? 'Segregación de funciones: cada etapa debe hacerla una persona distinta' : null;
}

/** Vigencia del destino a una fecha (AAAA-MM-DD). */
export const inForce = (from: string, to: string | null, on: string) => from <= on && (!to || to >= on);

export interface Share { id: string; pct: Decimal | null }

/** Reparte el descuento según instrucción judicial. Varios destinatarios exigen porcentajes que sumen 100. */
export function distribute(total: Decimal, shares: Share[]): { allocations: Array<{ id: string; amount: Decimal }>; issue: string | null } {
  if (!shares.length) return { allocations: [], issue: 'La obligación no tiene destinatario autorizado' };
  if (shares.length === 1 && (!shares[0].pct || shares[0].pct.equals(100))) return { allocations: [{ id: shares[0].id, amount: total }], issue: null };
  if (shares.some((s) => !s.pct)) return { allocations: [], issue: 'Varios destinatarios requieren el porcentaje fijado por la resolución' };
  const sum = shares.reduce((s, x) => s.plus(x.pct!), new D(0));
  if (!sum.equals(100)) return { allocations: [], issue: `Los porcentajes de los destinatarios suman ${sum.toString()}, no 100` };
  let assigned = new D(0);
  const allocations = shares.map((s, i) => {
    const amount = i === shares.length - 1 ? total.minus(assigned) : total.times(s.pct!).dividedBy(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_DOWN);
    assigned = assigned.plus(amount);
    return { id: s.id, amount };
  });
  return { allocations, issue: null };
}

/** Lo que una instrucción anterior compromete: su monto, o solo lo pagado si fue rechazada o anulada. */
export const committed = (p: { status: string; amount: Decimal; paidAmount: Decimal }) => (VOID_STATES.includes(p.status as PaymentState) ? p.paidAmount : p.amount);

/** Estado tras registrar un pago; la orden preparada nunca cuenta como pagada. */
export function afterPayment(amount: Decimal, paidBefore: Decimal, paying: Decimal): { status: PaymentState; paid: Decimal; issue: string | null } {
  const paid = paidBefore.plus(paying);
  if (paying.lessThanOrEqualTo(0)) return { status: 'PARCIAL', paid: paidBefore, issue: 'El monto pagado debe ser mayor que cero' };
  if (paid.greaterThan(amount)) return { status: 'PARCIAL', paid: paidBefore, issue: `El pago excede el saldo de la instrucción (${amount.minus(paidBefore).toFixed(0)})` };
  return { status: paid.equals(amount) ? 'PAGADA' : 'PARCIAL', paid, issue: null };
}

/** La conciliación se confirma contra el importe informado por el banco para esa operación. */
export function conciliation(amount: Decimal, conciliatedBefore: Decimal, movementAmount: Decimal, bankAmount: Decimal) {
  if (!movementAmount.equals(bankAmount)) return { ok: false, status: null, conciliated: conciliatedBefore, issue: `La cartola informa ${bankAmount.toFixed(0)} y el pago registrado es ${movementAmount.toFixed(0)}` };
  const conciliated = conciliatedBefore.plus(movementAmount);
  return { ok: true, status: conciliated.equals(amount) ? ('CONCILIADA' as const) : null, conciliated, issue: null };
}

/** Vencimiento: día fijado por la resolución en el mes siguiente al período (por validar jurídicamente). */
export function dueDate(period: string, day: number | null | undefined): string | null {
  if (!day) return null;
  const [y, m] = period.split('-').map(Number);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(day, last))).toISOString().slice(0, 10);
}
