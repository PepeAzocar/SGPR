/**
 * PRORROGA-FE: Fecha Efectiva y período de impacto de una modificación directa del contrato.
 *
 * Distingue:
 * - inicio original del contrato (`before.startDate`);
 * - término anterior y nuevo término (`before.endDate` → `after.endDate`; null = indefinido);
 * - Fecha Efectiva de la modificación: primer día cuyo tratamiento cambia;
 * - período de impacto: días entre los límites anteriores y nuevos.
 * La fecha de registro de la modificación es la del evento de integración (occurredAt), no esta.
 *
 * Reglas:
 * - Solo cambia el término (prórroga o anticipación): impacto entre el término anterior y el nuevo
 *   (desde el día siguiente al menor hasta el mayor). Nunca la fecha de inicio original.
 * - Cambia el inicio (rectificación): impacto entre el inicio anterior y el nuevo.
 * - Cambia otro atributo del contrato (sueldo, jornada, clasificación…): la modificación directa
 *   reescribe el origen, por lo que rige desde el inicio del contrato. (Si una nómina iniciada o
 *   cerrada alcanza el contrato, contracts.update ya lo rechaza: esos cambios van por anexo o evento.)
 */
export type Day = string;
const NO_END = '9999-12-31';
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const plus = (d: Day, n: number) => new Date(Date.parse(`${d}T00:00:00.000Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Campos del contrato que no alteran la información de Nómina por sí mismos (metadatos de registro). */
const NEUTRAL = new Set(['notes', 'eventReasonId', 'documentUrl', 'observations']);

export interface ContractSpanInput { startDate: Date; endDate: Date | null }

export function contractChangeSpan(before: ContractSpanInput, after: ContractSpanInput, changedFields: string[]): { kind: 'TERMINO' | 'INICIO' | 'CONTRATO' | 'SIN_CAMBIO'; from: Date; to: Date | null } {
  const s0 = day(before.startDate)!, s1 = day(after.startDate)!;
  const e0 = day(before.endDate) ?? NO_END, e1 = day(after.endDate) ?? NO_END;
  const others = changedFields.filter((f) => f !== 'endDate' && f !== 'startDate' && !NEUTRAL.has(f));
  const asDate = (d: Day | null) => (d === null || d === NO_END ? null : new Date(`${d}T00:00:00.000Z`));
  const minStart = s0 < s1 ? s0 : s1;
  if (others.length) return { kind: 'CONTRATO', from: new Date(`${minStart}T00:00:00.000Z`), to: asDate(e0 > e1 ? e0 : e1) };
  const ranges: Array<[Day, Day]> = [];
  if (s0 !== s1) ranges.push([s0 < s1 ? s0 : s1, plus(s0 < s1 ? s1 : s0, -1)]);
  if (e0 !== e1) { const [lo, hi] = e0 < e1 ? [e0, e1] : [e1, e0]; ranges.push([plus(lo, 1), hi]); }
  if (!ranges.length) return { kind: 'SIN_CAMBIO', from: new Date(`${s1}T00:00:00.000Z`), to: asDate(e1) };
  const from = ranges.map((r) => r[0]).sort()[0], to = ranges.map((r) => r[1]).sort().at(-1)!;
  return { kind: s0 !== s1 ? 'INICIO' : 'TERMINO', from: new Date(`${from}T00:00:00.000Z`), to: asDate(to) };
}
