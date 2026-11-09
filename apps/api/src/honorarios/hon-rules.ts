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

/** Aritmética del documento: un bruto que no cuadra no es un documento coherente. */
export function invoiceSquareError(i: { gross: Num; retained: Num; net: Num }): string | null {
  return D(i.gross).equals(D(i.retained).plus(i.net)) ? null : 'La boleta no cuadra: bruto distinto de retención más líquido';
}

/** Diferencia frente a la tasa del año de emisión, sobre un peso de redondeo. GPR nunca reescribe lo consignado. */
export function retentionDifference(i: { gross: Num; retained: Num }, rate: Num): string | null {
  const c = retention(i.gross, rate);
  return c.retained.minus(i.retained).abs().greaterThan(1) ? `La retención consignada (${D(i.retained).toFixed(0)}) difiere de la calculada (${c.retained.toFixed(0)})` : null;
}

/** Causa que exige revisión tributaria documentada antes de habilitar o liberar. */
export function taxReviewCause(i: { gross: Num; retained: Num; issueDate: Date }, rateAt: (d: Date) => Num | null, payment: Date | null): string | null {
  const issueRate = rateAt(i.issueDate);
  if (issueRate === null) return 'Sin tasa aprobada para la fecha de emisión';
  const diff = retentionDifference(i, issueRate);
  if (diff) return diff;
  if (payment && payment.getUTCFullYear() !== i.issueDate.getUTCFullYear()) {
    const payRate = rateAt(payment);
    if (payRate === null) return 'Emitida y pagada en años distintos, sin tasa aprobada para el año de pago';
    if (!D(payRate).equals(issueRate)) return `Emitida con tasa ${D(issueRate).toString()} % y pagada en un año con tasa ${D(payRate).toString()} %`;
  }
  return null;
}

/** Cuatro fechas distintas y sus efectos. El período de retención y el año DJ siguen al pago efectivo. */
export function taxDates(x: { periodKey: string; issue: Date | null; scheduled: string | null; effective: Date | null }) {
  const eff = x.effective ? day(x.effective) : null;
  return { servicePeriod: x.periodKey, issueDate: x.issue ? day(x.issue) : null, scheduledPayment: x.scheduled, effectivePayment: eff, retentionPeriod: eff ? eff.slice(0, 7) : null, dj1879TaxYear: eff ? Number(eff.slice(0, 4)) + 1 : null };
}

/** Comprobación inmediata: del mismo día y posterior a la generación del lote. */
export function releaseVerificationOk(last: { verifiedOn: Date; performedAt: Date } | null, today: string, since: Date) {
  return !!last && day(last.verifiedOn) === today && last.performedAt >= since;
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


export interface ContractDraftFields { departmentId: string | null; ministerEmployeeId: string | null; imputationOk?: boolean; serviceObject: string | null; activities: string | null; deliverables: string | null; totalAmount: unknown; economicTerms: string | null; documentId: string | null }
/** Antecedentes exigidos solo al solicitar la activación; un borrador puede guardarse sin ellos. */
export function activationMissing(c: ContractDraftFields): string[] {
  const labels: Array<[unknown, string]> = [[c.departmentId, 'Unidad organizacional'], [c.ministerEmployeeId, 'Ministro de fe'], [c.imputationOk ? true : null, 'Centro de costos'], [c.serviceObject, 'Objeto del servicio'], [c.activities, 'Actividades'], [c.deliverables, 'Entregables'], [c.totalAmount, 'Valor contratado'], [c.economicTerms, 'Condiciones económicas'], [c.documentId, 'Documento original del contrato']];
  return labels.filter(([v]) => v === null || v === undefined || v === '').map(([, l]) => l);
}

/** Fecha en que debe estar vigente el ministro: hoy si cae dentro del contrato; si no, el extremo más cercano. */
export function functionDate(start: Date, end: Date, today: Date): Date {
  return today < start ? start : today > end ? end : today;
}

/** Una sola imputación al 100 %, o varias solo si la empresa tiene una regla expresa. Deben sumar exactamente 100. */
export function imputationErrors(rows: Array<{ costCenterId: string; percentage: Num }>, multiAllowed: boolean): string[] {
  const e: string[] = [];
  if (!rows.length) return ['Indique el centro de costos'];
  if (new Set(rows.map((r) => r.costCenterId)).size !== rows.length) e.push('Hay centros de costos repetidos');
  if (rows.length > 1 && !multiAllowed) e.push('La empresa no tiene una regla expresa para imputar a varios centros de costos');
  if (!rows.reduce<Prisma.Decimal>((t, r) => t.plus(r.percentage), D(0)).equals(100)) e.push('Los porcentajes deben sumar 100 %');
  return e;
}
