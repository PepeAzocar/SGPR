/**
 * Retenciones judiciales: reglas puras (sin base de datos). El monto lo fija la resolución; el
 * sistema no presume límites ni prelaciones: lo que depende de criterio jurídico se informa en
 * `legalReview` para validación y nunca se resuelve en silencio.
 */
import { Prisma } from '../generated/prisma/client.js';

type Decimal = Prisma.Decimal;
const D = Prisma.Decimal;

export const ORDER_STATES = ['RECIBIDA', 'OBSERVADA', 'VALIDADA', 'VIGENTE', 'PENDIENTE_ACLARACION', 'SUSPENDIDA', 'SUSTITUIDA', 'FINALIZADA'] as const;
export type OrderState = (typeof ORDER_STATES)[number];
export const ORDER_TYPES = ['PENSION_ALIMENTOS', 'EMBARGO', 'OTRA'] as const;
export type OrderType = (typeof ORDER_TYPES)[number];
export const MODALITIES = ['MONTO_FIJO', 'UTM', 'PORCENTAJE_RENTA', 'PORCENTAJE_LIQUIDO', 'CUOTA_EXTRAORDINARIA'] as const;
export type Modality = (typeof MODALITIES)[number];
export const BASES = ['TOTAL_HABERES', 'IMPONIBLE', 'TRIBUTABLE', 'LIQUIDO_LEGAL'] as const;
export type BaseCode = (typeof BASES)[number];
export const RESOLUTION_KINDS = ['INICIAL', 'AUMENTO', 'REBAJA', 'NUEVA_RESOLUCION', 'SUSPENSION', 'CESE'] as const;
export type ResolutionKind = (typeof RESOLUTION_KINDS)[number];

const TRANSITIONS: Record<OrderState, OrderState[]> = {
  RECIBIDA: ['OBSERVADA', 'VALIDADA', 'PENDIENTE_ACLARACION'],
  OBSERVADA: ['RECIBIDA', 'PENDIENTE_ACLARACION'],
  VALIDADA: ['VIGENTE', 'OBSERVADA', 'PENDIENTE_ACLARACION'],
  VIGENTE: ['PENDIENTE_ACLARACION', 'SUSPENDIDA', 'SUSTITUIDA', 'FINALIZADA'],
  PENDIENTE_ACLARACION: ['RECIBIDA', 'VALIDADA', 'VIGENTE', 'SUSPENDIDA', 'FINALIZADA'],
  SUSPENDIDA: ['VIGENTE', 'SUSTITUIDA', 'FINALIZADA'],
  SUSTITUIDA: [],
  FINALIZADA: [],
};

export const canTransition = (from: OrderState, to: OrderState) => TRANSITIONS[from].includes(to);

/** Concepto de nómina y denominación del recibo por tipo de obligación. */
export const CONCEPT_OF: Record<OrderType, { code: string; name: string }> = {
  PENSION_ALIMENTOS: { code: 'RJ_PENSION_ALIMENTOS', name: 'RETENCIÓN JUDICIAL – PENSIÓN DE ALIMENTOS' },
  EMBARGO: { code: 'RJ_EMBARGO', name: 'RETENCIÓN JUDICIAL – EMBARGO' },
  OTRA: { code: 'RJ_OTRA', name: 'RETENCIÓN JUDICIAL – OTRA ORDEN' },
};
export const isJudicialConcept = (code: string) => code.startsWith('RJ_');

/** Respaldo y doble control que exige una resolución antes de regir (regla esencial del módulo). */
export function activationIssues(r: { documentId: string | null; documentVerifiedBy: string | null; registeredByUserId: string; approvedByUserId?: string | null }, approverUserId: string): string[] {
  const out: string[] = [];
  if (!r.documentId) out.push('La resolución no tiene documento judicial adjunto');
  if (r.documentId && !r.documentVerifiedBy) out.push('El documento judicial aún no ha sido verificado');
  if (r.registeredByUserId === approverUserId) out.push('La aprobación debe hacerla un usuario distinto de quien registró la resolución');
  return out;
}

export interface ResolutionTerms {
  kind: ResolutionKind;
  modality: Modality | null;
  value: string | null;
  baseCode: BaseCode | null;
}

/** Coherencia de los términos: suspensión y cese no llevan monto; los demás deben quedar determinados. */
export function termsIssues(t: ResolutionTerms): string[] {
  if (t.kind === 'SUSPENSION' || t.kind === 'CESE') return t.modality || t.value ? ['La suspensión o el cese no llevan modalidad ni valor'] : [];
  const out: string[] = [];
  if (!t.modality) out.push('Indique la modalidad ordenada');
  const v = t.value === null ? null : new D(t.value);
  if (!v || v.lessThanOrEqualTo(0)) out.push('El valor ordenado debe ser mayor que cero');
  if (t.modality === 'PORCENTAJE_RENTA' || t.modality === 'PORCENTAJE_LIQUIDO') {
    if (v && v.greaterThan(100)) out.push('El porcentaje no puede superar 100');
    if (t.modality === 'PORCENTAJE_RENTA' && (!t.baseCode || t.baseCode === 'LIQUIDO_LEGAL')) out.push('Indique la base de renta definida en la resolución');
  }
  return out;
}

export interface VersionWindow { id: string; version: number; kind: ResolutionKind; from: string; to: string | null }
export interface EffectiveSegment { resolutionId: string; version: number; from: string; to: string | null }

const dayBefore = (d: string) => new Date(new Date(`${d}T00:00:00.000Z`).getTime() - 86_400_000).toISOString().slice(0, 10);

/**
 * Tramos con vigencia de una obligación desde sus resoluciones APROBADAS: cada versión termina el
 * día anterior a la siguiente; suspensión y cese no generan descuento. Períodos pasados conservan su
 * tramo aunque la obligación cambie de estado, para que una corrección no revierta descuentos legítimos.
 */
export function effectiveSegments(approved: VersionWindow[]): EffectiveSegment[] {
  const list = [...approved].sort((a, b) => a.version - b.version);
  const out: EffectiveSegment[] = [];
  list.forEach((r, i) => {
    if (r.kind === 'SUSPENSION' || r.kind === 'CESE') return;
    const next = list.slice(i + 1).find((n) => n.from > r.from);
    const cut = next ? dayBefore(next.from) : null;
    const to = cut && (!r.to || cut < r.to) ? cut : r.to;
    if (list.slice(i + 1).some((n) => n.from <= r.from)) return; // Sustituida íntegramente por una versión posterior.
    out.push({ resolutionId: r.id, version: r.version, from: r.from, to });
  });
  return out;
}

export interface Bases { totalHaberes: Decimal; imponible: Decimal; tributable: Decimal; legalDeductions: Decimal }
export const liquidoLegal = (b: Bases) => Decimal0(b.totalHaberes.minus(b.legalDeductions));
function Decimal0(v: Decimal) { return v.lessThan(0) ? new D(0) : v; }
const peso = (v: Decimal) => v.toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);

export const baseAmount = (code: BaseCode, b: Bases) => (code === 'TOTAL_HABERES' ? b.totalHaberes : code === 'IMPONIBLE' ? b.imponible : code === 'TRIBUTABLE' ? b.tributable : liquidoLegal(b));

export interface RetentionOrder {
  orderId: string; number: number; type: OrderType; modality: Modality; value: Decimal; baseCode: BaseCode | null;
  resolutionId: string; version: number; resolutionDate: string; payeeId: string | null;
  installments?: number | null; firstPeriod?: string | null;
}

export interface RetentionResult {
  orderId: string; number: number; type: OrderType; resolutionId: string; version: number; payeeId: string | null;
  ordered: Decimal; applied: Decimal; shortfall: Decimal; base: Decimal | null; rate: Decimal | null; formula: string; limited: string | null;
}

export interface RetentionOutcome { results: RetentionResult[]; legalReview: string[]; blocks: string[] }

/** Período AAAA-MM desplazado en meses. */
export function shiftPeriod(period: string, months: number) {
  const [y, m] = period.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + months, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function orderedAmount(o: RetentionOrder, b: Bases, utm: Decimal | null) {
  switch (o.modality) {
    case 'MONTO_FIJO': return { ordered: peso(o.value), base: null, rate: null, formula: 'Monto fijo ordenado por la resolución' };
    case 'CUOTA_EXTRAORDINARIA': return { ordered: peso(o.value), base: null, rate: null, formula: 'Cuota o deuda expresamente ordenada por la resolución' };
    case 'UTM': return utm ? { ordered: peso(o.value.times(utm)), base: utm, rate: o.value, formula: `${o.value.toString()} UTM × valor UTM del período` } : null;
    case 'PORCENTAJE_LIQUIDO': { const base = liquidoLegal(b); return { ordered: peso(base.times(o.value).dividedBy(100)), base, rate: o.value, formula: `${o.value.toString()} % del líquido definido (haberes menos descuentos legales)` }; }
    case 'PORCENTAJE_RENTA': { const base = baseAmount(o.baseCode ?? 'TOTAL_HABERES', b); return { ordered: peso(base.times(o.value).dividedBy(100)), base, rate: o.value, formula: `${o.value.toString()} % de ${o.baseCode}` }; }
  }
}

/**
 * Determina el descuento de cada obligación después de cotizaciones e impuestos. Los descuentos
 * voluntarios no participan de la base ni del disponible. El orden entre varias obligaciones
 * insuficientes NO se decide aquí: se bloquea el definitivo y se deriva a revisión jurídica.
 *
 * `seizureExemptAmount`: parte inembargable (CT art. 57) expresada en pesos; null = parámetro no aprobado.
 */
export function computeRetentions(input: { orders: RetentionOrder[]; bases: Bases; utm: Decimal | null; seizureExemptAmount: Decimal | null; period: string }): RetentionOutcome {
  const legalReview: string[] = [];
  const blocks: string[] = [];
  const results: RetentionResult[] = [];
  const orders = [...input.orders].sort((a, b) => (a.type === b.type ? (a.resolutionDate === b.resolutionDate ? a.number - b.number : a.resolutionDate < b.resolutionDate ? -1 : 1) : a.type === 'PENSION_ALIMENTOS' ? -1 : b.type === 'PENSION_ALIMENTOS' ? 1 : 0));
  let available = liquidoLegal(input.bases);
  const seen = new Set<string>();
  let totalOrdered = new D(0);
  for (const o of orders) {
    if (seen.has(o.orderId)) { blocks.push(`Obligación RJ-${o.number}: más de una versión vigente en el período; no se descuenta dos veces`); continue; }
    seen.add(o.orderId);
    if (o.modality === 'CUOTA_EXTRAORDINARIA' && o.installments && o.firstPeriod && input.period > shiftPeriod(o.firstPeriod, o.installments - 1)) continue;
    const amt = orderedAmount(o, input.bases, input.utm);
    if (!amt) { blocks.push(`Obligación RJ-${o.number}: falta el valor UTM aprobado del período`); continue; }
    let limit = available;
    let limited: string | null = null;
    if (o.type === 'EMBARGO') {
      if (input.seizureExemptAmount === null) { blocks.push(`Obligación RJ-${o.number} (embargo): falta validar y aprobar el parámetro de inembargabilidad RJ_INEMBARGABLE_UF; no se presume el límite`); continue; }
      const seizable = Decimal0(liquidoLegal(input.bases).minus(input.seizureExemptAmount));
      if (seizable.lessThan(limit)) { limit = seizable; limited = `Límite de embargo: disponible sobre la parte inembargable ${input.seizureExemptAmount.toFixed(0)}`; }
    }
    totalOrdered = totalOrdered.plus(amt.ordered);
    const applied = Decimal0(Prisma.Decimal.min(amt.ordered, limit));
    available = available.minus(applied);
    results.push({ orderId: o.orderId, number: o.number, type: o.type, resolutionId: o.resolutionId, version: o.version, payeeId: o.payeeId, ordered: amt.ordered, applied, shortfall: amt.ordered.minus(applied), base: amt.base, rate: amt.rate, formula: amt.formula, limited });
  }
  const insufficient = results.filter((r) => r.shortfall.greaterThan(0));
  for (const r of insufficient) legalReview.push(`Obligación RJ-${r.number}: remuneración insuficiente, se descuentan ${r.applied.toFixed(0)} de ${r.ordered.toFixed(0)} ordenados`);
  if (results.length > 1 && totalOrdered.greaterThan(liquidoLegal(input.bases))) blocks.push(`Varias órdenes judiciales concurrentes exceden el disponible (${results.map((r) => `RJ-${r.number}`).join(', ')}): conflicto de prelación derivado a revisión jurídica`);
  return { results, legalReview, blocks };
}

/** Duplicidad: otra obligación del colaborador con la misma causa y tipo y vigencia superpuesta. */
export function isDuplicate(a: { rit: string | null; ruc: string | null; type: string }, b: { rit: string | null; ruc: string | null; type: string }) {
  if (a.type !== b.type) return false;
  return (!!a.rit && a.rit === b.rit) || (!!a.ruc && a.ruc === b.ruc);
}

export interface LedgerInput { ordered: Decimal; applied: Decimal; accounted: Decimal; transferred: Decimal; conciliated: Decimal }

/** Una retención se cumple solo con pago conciliado: descontar en nómina no basta. */
export function ledgerStatus(l: LedgerInput) {
  const pending = l.applied.minus(l.conciliated);
  const status = l.applied.isZero() ? 'SIN_DESCUENTO' : pending.lessThanOrEqualTo(0) ? 'CUMPLIDA' : l.transferred.greaterThan(0) ? 'PAGO_POR_CONCILIAR' : l.accounted.greaterThan(0) ? 'POR_PAGAR' : 'POR_CONTABILIZAR';
  return { pending: Decimal0(pending), status, difference: l.ordered.minus(l.applied) };
}

/** Avance del pago a destinatario con segregación de funciones (cada etapa, una persona distinta). */
export const PAYMENT_FLOW: Record<string, { next: string; actor: string }> = {
  PREPARADO: { next: 'REVISADO', actor: 'reviewedByUserId' },
  REVISADO: { next: 'AUTORIZADO', actor: 'authorizedByUserId' },
};

export function segregationIssue(prior: Array<string | null | undefined>, userId: string) {
  return prior.includes(userId) ? 'Segregación de funciones: cada etapa del pago debe hacerla una persona distinta' : null;
}
