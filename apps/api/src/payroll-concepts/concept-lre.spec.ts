/** CT-02 — Coherencia entre la clasificación de cada concepto y su código LRE propuesto (catálogo DT v8.0). */
import { describe, expect, it } from 'vitest';
import { lreClassificationIssues } from './concept-lre.js';

const haber = (imponible: boolean, tributable: boolean) => ({ code: 'X', type: 'EARNING', pensionTaxable: imponible, incomeTaxable: tributable });

describe('Clasificación LRE de conceptos', () => {
  it('sin código propuesto no hay error (queda pendiente en el mapeo)', () => expect(lreClassificationIssues(haber(true, true), null)).toEqual([]));
  it('F01 imponible y tributable → 2111 válido', () => expect(lreClassificationIssues(haber(true, true), 2111)).toEqual([]));
  it('F06 comisiones → 2103 y F04 tratos → 2112 válidos', () => { expect(lreClassificationIssues(haber(true, true), 2103)).toEqual([]); expect(lreClassificationIssues(haber(true, true), 2112)).toEqual([]); });
  it('F09 reembolso no imponible ni tributable → 23xx; un 21xx se rechaza', () => {
    expect(lreClassificationIssues(haber(false, false), 2306)).toEqual([]);
    expect(lreClassificationIssues(haber(false, false), 2111)[0]).toMatch(/no imponible ni tributable/);
  });
  it('mismo formato, distinto tratamiento: un F01 no imponible no puede usar 2111', () => expect(lreClassificationIssues(haber(false, false), 2111)).toHaveLength(1));
  it('un descuento exige 3xxx; un aporte del empleador 41xx', () => {
    expect(lreClassificationIssues({ code: 'D', type: 'DEDUCTION' }, 2111)[0]).toMatch(/descuento/);
    expect(lreClassificationIssues({ code: 'A', type: 'DEDUCTION', isEmployerContribution: true }, 3141)[0]).toMatch(/41xx/);
  });
  it('códigos inexistentes, de identificación o de totales se rechazan', () => {
    expect(lreClassificationIssues(haber(true, true), 2999)[0]).toMatch(/no existe/);
    expect(lreClassificationIssues(haber(true, true), 1101)[0]).toMatch(/identificación|no existe/);
    expect(lreClassificationIssues(haber(true, true), 5201)[0]).toMatch(/totales|no existe/);
  });
  it('subsidio por incapacidad laboral (2201): lo cotiza la entidad pagadora; válido en un haber no imponible ni tributable, no en uno tributable', () => {
    expect(lreClassificationIssues(haber(false, false), 2201)).toEqual([]);
    expect(lreClassificationIssues(haber(false, true), 2201)).toHaveLength(1);
  });
  it('horas extraordinarias 2102 y semana corrida 2104 (imponibles y tributables)', () => {
    expect(lreClassificationIssues(haber(true, true), 2102)).toEqual([]);
    expect(lreClassificationIssues(haber(true, true), 2104)).toEqual([]);
  });
});
