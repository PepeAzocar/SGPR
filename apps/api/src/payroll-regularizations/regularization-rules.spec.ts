import { describe, expect, it } from 'vitest';
import { antiquityLevel, assertWholeMonths, changedValues, monthEnd, monthsOld, reconcileAmounts, splitRange } from './regularization-rules.js';

describe('regularización: reglas', () => {
  it('opera por meses completos', () => {
    expect(() => assertWholeMonths('2026-11-02', null)).toThrow();
    expect(() => assertWholeMonths('2026-11-01', '2026-11-29')).toThrow();
    expect(() => assertWholeMonths('2026-11-01', '2026-11-30')).not.toThrow();
    expect(monthEnd('2024-02-10')).toBe('2024-02-29');
  });
  it('mide antigüedad y aplica la política parametrizada', () => {
    const p = { warnMonths: 12, blockMonths: 36, legalReference: null, validated: false };
    expect(monthsOld('2025-11-01', '2026-11-08')).toBe(12);
    expect(antiquityLevel(11, p)).toBe('OK');
    expect(antiquityLevel(12, p)).toBe('ADVERTENCIA');
    expect(antiquityLevel(37, p)).toBe('BLOQUEADA');
    expect(antiquityLevel(500, { ...p, blockMonths: null })).toBe('ADVERTENCIA');
  });
  it('divide tramos sin tocar el resto de la vigencia', () => {
    expect(splitRange({ from: '2026-01-01', to: null }, '2026-11-01', '2026-11-30')).toEqual({ head: { from: '2026-01-01', to: '2026-10-31' }, target: { from: '2026-11-01', to: '2026-11-30' }, tail: { from: '2026-12-01', to: null } });
    expect(splitRange({ from: '2026-11-01', to: null }, '2026-11-01', null)).toEqual({ head: null, target: { from: '2026-11-01', to: null }, tail: null });
    expect(splitRange({ from: '2026-01-01', to: '2026-06-30' }, '2026-03-01', null).tail).toBeNull();
    expect(() => splitRange({ from: '2026-05-01', to: null }, '2026-04-01', null)).toThrow();
  });
  it('separa diferencia de remuneración y pendiente real', () => {
    expect(reconcileAmounts(5700, [], 0)).toEqual({ diferenciaRemuneracion: 5700, pagado: 0, enProceso: 0, pendientePago: 5700, pendienteRecuperacion: 0, excedente: 0 });
    expect(reconcileAmounts(5700, [{ status: 'PAID', amount: 5700, confirmed: 5700 }], 0).pendientePago).toBe(0);
    expect(reconcileAmounts(5700, [{ status: 'AUTHORIZED', amount: 5700, confirmed: null }], 0)).toMatchObject({ pendientePago: 0, enProceso: 5700 });
    expect(reconcileAmounts(5700, [{ status: 'REJECTED', amount: 5700, confirmed: null }], 0).pendientePago).toBe(5700);
    expect(reconcileAmounts(-8000, [], 8000)).toMatchObject({ pendientePago: 0, pendienteRecuperacion: 8000 });
    expect(reconcileAmounts(5700, [{ status: 'PAID', amount: 11400, confirmed: 11400 }], 0).excedente).toBe(5700);
  });
  it('rechaza campos ajenos y propuestas sin cambios', () => {
    expect(changedValues('PENSION_SAVING', { taxRegime: 'A' }, { taxRegime: 'B' })).toEqual({ taxRegime: 'B' });
    expect(() => changedValues('PENSION_SAVING', { taxRegime: 'A' }, { taxRegime: 'A' })).toThrow();
    expect(() => changedValues('HEALTH_AFFILIATION', {}, { effectiveFrom: 'x' })).toThrow();
  });
});
