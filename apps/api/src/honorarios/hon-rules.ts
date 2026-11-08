import { Prisma } from '../generated/prisma/client.js';

type Num = string | number | Prisma.Decimal;
const D = (v: Num) => new Prisma.Decimal(v);
export type NonBusiness = 'MISMO_DIA' | 'ANTERIOR' | 'SIGUIENTE';
export type Classification = 'PAGADA' | 'EN_PAGO' | 'HABILITADA' | 'PENDIENTE' | 'BLOQUEADA';

export const periodBounds = (key: string) => {
  const [y, m] = key.split('-').map(Number);
  return { start: new Date(Date.UTC(y, m - 1, 1)), end: new Date(Date.UTC(y, m, 0)) };
};
export const validPeriod = (key: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(key);
const day = (d: Date) => d.toISOString().slice(0, 10);

/** Fecha de pago del servicio de un mes: día configurado del mes siguiente, ajustada según la política de la empresa. */
export function paymentDate(periodKey: string, paymentDay: number, policy: NonBusiness, holidays: Set<string>): string {
  const [y, m] = periodKey.split('-').map(Number);
  const d = new Date(Date.UTC(y, m, paymentDay));
  if (policy === 'MISMO_DIA') return day(d);
  const step = policy === 'ANTERIOR' ? -1 : 1;
  for (let i = 0; i < 40 && (d.getUTCDay() === 0 || d.getUTCDay() === 6 || holidays.has(day(d))); i++) d.setUTCDate(d.getUTCDate() + step);
  return day(d);
}

/** Retención y líquido. `rate` es el porcentaje vigente; el resultado se redondea al peso. */
export function retention(gross: Num, rate: Num) {
  const g = D(gross), retained = g.times(rate).dividedBy(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);
  return { gross: g, retained, net: g.minus(retained) };
}

/** La boleta prevalece si difiere como máximo en un peso por redondeo; una diferencia mayor bloquea. */
export function retentionCheck(invoice: { gross: Num; retained: Num; net: Num }, rate: Num): string | null {
  const c = retention(invoice.gross, rate);
  if (c.retained.minus(invoice.retained).abs().greaterThan(1)) return `La retención de la boleta (${D(invoice.retained).toFixed(0)}) difiere de la calculada (${c.retained.toFixed(0)})`;
  if (!D(invoice.gross).equals(D(invoice.retained).plus(invoice.net))) return 'La boleta no cuadra: bruto distinto de retención más líquido';
  return null;
}

export interface Requirement { code: 'CONTRATO' | 'BOLETA' | 'INFORME' | 'RECEPCION'; ok: boolean; cause: string | null; blocking?: boolean }
export interface RequirementFacts {
  periodKey: string;
  contract: { status: string; startDate: Date; endDate: Date };
  invoice: { validatedAt: Date | null } | null;
  report: { id: string } | null;
  reception: { decision: string; reportId: string } | null;
}

export function requirements(f: RequirementFacts): Requirement[] {
  const { start, end } = periodBounds(f.periodKey);
  const active = ['VIGENTE', 'FINALIZADO'].includes(f.contract.status);
  const inRange = f.contract.startDate <= end && f.contract.endDate >= start;
  const received = !!f.reception && !!f.report && f.reception.reportId === f.report.id;
  return [
    { code: 'CONTRATO', ok: active && inRange, cause: !active ? 'El contrato no está activado' : !inRange ? 'El período no está dentro del contrato' : null, blocking: active && !inRange },
    { code: 'BOLETA', ok: !!f.invoice?.validatedAt, cause: !f.invoice ? 'Falta la boleta de honorarios electrónica' : !f.invoice.validatedAt ? 'Falta validar la boleta ante el SII' : null },
    { code: 'INFORME', ok: !!f.report, cause: f.report ? null : 'Falta el informe del servicio realizado' },
    { code: 'RECEPCION', ok: received && f.reception!.decision === 'CONFORME', cause: !received ? 'Falta la recepción conforme del responsable' : f.reception!.decision === 'RECHAZADA' ? 'La recepción fue rechazada por el responsable' : null, blocking: received && f.reception!.decision === 'RECHAZADA' },
  ];
}

export function classify(x: { status: string; requirements: Requirement[]; transfers: string[]; extraActive: boolean; extraCause?: string | null; net: Num | null; blockCause?: string | null }): { state: Classification; causes: string[] } {
  if (x.transfers.some((t) => ['EJECUTADA', 'CONCILIADA'].includes(t))) return { state: 'PAGADA', causes: [] };
  if (x.transfers.includes('DISCREPANCIA')) return { state: 'BLOQUEADA', causes: ['Discrepancia informada por el banco: revisar antes de pagar'] };
  if (x.transfers.some((t) => ['PENDIENTE', 'EN_ARCHIVO', 'CARGADA', 'ACEPTADA'].includes(t))) return { state: 'EN_PAGO', causes: ['Transferencia en curso'] };
  if (x.extraActive) return { state: 'EN_PAGO', causes: [x.extraCause ?? 'Pago extraordinario en trámite'] };
  const missing = x.requirements.filter((r) => !r.ok);
  if (x.blockCause || missing.some((r) => r.blocking)) return { state: 'BLOQUEADA', causes: [...(x.blockCause ? [x.blockCause] : []), ...missing.map((r) => r.cause!)] };
  if (missing.length) return { state: 'PENDIENTE', causes: missing.map((r) => r.cause!) };
  if (x.status !== 'HABILITADA') return { state: 'PENDIENTE', causes: ['Cumple los requisitos: falta habilitar el pago'] };
  return { state: 'HABILITADA', causes: [] };
}

/** Última verificación manual ante el SII vencida respecto del plazo de la empresa. */
export function verificationStale(lastVerifiedOn: Date | null, days: number, today: Date): boolean {
  if (!lastVerifiedOn) return true;
  return Math.floor((Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) - lastVerifiedOn.getTime()) / 86400000) > days;
}

/** Diferencias entre la boleta registrada y lo constatado en el SII. */
export function verificationMismatches(invoice: { issuerRut: string; number: string; issueDate: Date; grossAmount: Num }, confirmed: { issuerRut: string; number: string; issueDate: string; grossAmount: string }, canon: (r: string) => string | null): string[] {
  const out: string[] = [];
  if (canon(confirmed.issuerRut) !== invoice.issuerRut) out.push('RUN del emisor');
  if (confirmed.number.trim() !== invoice.number) out.push('número');
  if (confirmed.issueDate !== day(invoice.issueDate)) out.push('fecha de emisión');
  if (!D(confirmed.grossAmount).equals(invoice.grossAmount)) out.push('monto bruto');
  return out;
}

/** Tasa publicada por emisión; si el pago cae en otro año, la fuente oficial revisada no define el criterio. */
export const yearChangeWarning = (issue: Date | null, payment: string | null) => (issue && payment && String(issue.getUTCFullYear()) !== payment.slice(0, 4) ? 'Boleta emitida en un año y pago en otro: confirmar la tasa aplicable con asesoría tributaria' : null);
