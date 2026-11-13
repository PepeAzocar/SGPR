/**
 * CT-02 — Coherencia entre la clasificación de un concepto y el código LRE que se le propone (Suplemento LRE de la DT).
 * Cada concepto se valida individualmente: dos conceptos del mismo formato pueden tener tratamientos distintos.
 *  - 21xx haberes imponibles y tributables · 22xx imponibles no tributables · 23xx no imponibles ni tributables · 24xx no imponibles y tributables
 *  - 3xxx descuentos del trabajador · 41xx aportes del empleador · 1xxx y 5xxx no son montos de conceptos (identificación y totales).
 */
import { LRE_CATALOG_V8 } from '../payroll-books/lre-catalog-v8.js';

export interface ConceptClassification { code?: string; type: string; pensionTaxable?: boolean | null; incomeTaxable?: boolean | null; isEmployerContribution?: boolean | null }
const FIELDS = new Map((LRE_CATALOG_V8 as unknown as { fields: Array<{ code: number; name: string; group: string }> }).fields.map((f) => [f.code, f]));

const SUBSIDY_CODE = 2201;

export function lreClassificationIssues(c: ConceptClassification, lreCode: number | null | undefined): string[] {
  if (lreCode === null || lreCode === undefined) return [];
  const f = FIELDS.get(lreCode);
  const who = c.code ? `${c.code}: ` : '';
  if (!f) return [`${who}el código LRE ${lreCode} no existe en el catálogo oficial DT v8.0`];
  if (f.group === 'IDENTIFICACION' || f.group === 'TOTALES') return [`${who}el código ${lreCode} (${f.name}) es de ${f.group === 'TOTALES' ? 'totales calculados' : 'identificación'}, no de montos`];
  const out: string[] = [];
  const imponible = !!c.pensionTaxable, tributable = !!c.incomeTaxable, sub = Math.floor(lreCode / 100);
  if (c.isEmployerContribution) { if (Math.floor(lreCode / 100) !== 41) out.push(`${who}es un aporte del empleador: corresponde un código 41xx, no ${lreCode}`); return out; }
  if (c.type === 'DEDUCTION') { if (Math.floor(lreCode / 1000) !== 3) out.push(`${who}es un descuento: corresponde un código 3xxx, no ${lreCode}`); return out; }
  if (Math.floor(lreCode / 1000) !== 2) return [`${who}es un haber: corresponde un código 2xxx, no ${lreCode}`];
  // 2201 (subsidio por incapacidad laboral): el LRE lo agrupa como imponible porque COTIZA LA ENTIDAD PAGADORA; para el
  // empleador no es imponible. Se acepta en un haber no tributable, imponible o no.
  if (lreCode === SUBSIDY_CODE && !tributable) return out;
  const expected = imponible && tributable ? 21 : imponible && !tributable ? 22 : !imponible && !tributable ? 23 : 24;
  if (sub !== expected) {
    const label: Record<number, string> = { 21: 'imponible y tributable (21xx)', 22: 'imponible y no tributable (22xx)', 23: 'no imponible ni tributable (23xx)', 24: 'no imponible y tributable (24xx)' };
    out.push(`${who}su clasificación es ${label[expected]}, pero el código ${lreCode} (${f.name}) es ${label[sub] ?? `del grupo ${sub}`}`);
  }
  return out;
}
