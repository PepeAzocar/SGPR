import { diffLines, diffTotals, sumTotals } from './correction-diff.js';
import { Dec, type OutLine } from './calculation-types.js';

const line = (conceptCode: string, amount: number, contractId: string | null = 'K1'): OutLine => ({ conceptCode, amount: new Dec(amount), contractId, origin: 'CONTRACT' });
const prior = (conceptCode: string, amount: number, contractId: string | null = 'K1') => ({ conceptCode, conceptId: `c-${conceptCode}`, contractId, amount: new Dec(amount) });

describe('diferencias de corrección', () => {
  it('novedad rezagada: solo la diferencia, por concepto y contrato', () => {
    const d = diffLines([line('SUELDO_BASE', 1100000), line('AFP', 110000, null)], [prior('SUELDO_BASE', 1000000), prior('AFP', 100000, null)]);
    expect(d.map((l) => [l.conceptCode, l.amount.toString(), l.origin])).toEqual([['SUELDO_BASE', '100000', 'CORRECTION'], ['AFP', '10000', 'CORRECTION']]);
  });
  it('sin cambios: sin líneas (no se duplica ningún concepto ni pago)', () => {
    expect(diffLines([line('SUELDO_BASE', 1000000)], [prior('SUELDO_BASE', 1000000)])).toEqual([]);
  });
  it('corrección sucesiva: lo ya corregido no se vuelve a pagar', () => {
    const base = [prior('SUELDO_BASE', 1000000), prior('SUELDO_BASE', 100000)];
    expect(diffLines([line('SUELDO_BASE', 1100000)], base)).toEqual([]);
    expect(diffLines([line('SUELDO_BASE', 1150000)], base).map((l) => l.amount.toString())).toEqual(['50000']);
  });
  it('concepto que ya no corresponde: diferencia negativa', () => {
    expect(diffLines([], [prior('BONO', 50000)]).map((l) => [l.conceptCode, l.amount.toString()])).toEqual([['BONO', '-50000']]);
  });
  it('contratos distintos no se compensan entre sí', () => {
    const d = diffLines([line('SUELDO_BASE', 500000, 'K2')], [prior('SUELDO_BASE', 500000, 'K1')]);
    expect(d.map((l) => [l.contractId, l.amount.toString()])).toEqual([['K2', '500000'], ['K1', '-500000']]);
  });
  it('totales: diferencia exacta en decimal (sin error de punto flotante)', () => {
    const t = diffTotals(sumTotals([{ netAmount: new Dec('0.3') }]), sumTotals([{ netAmount: new Dec('0.1') }, { netAmount: new Dec('0.2') }]));
    expect(t.netAmount.isZero()).toBe(true);
  });
});
