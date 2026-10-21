import { Prisma } from '../generated/prisma/client.js';
import { allocateCap, commercialDay, commercialDays, completedYears, incomeTax, peso, prorate } from './ct-rules.js';

const d = (v: string | number) => new Prisma.Decimal(v);
// Tabla IUSC de octubre 2026 (aprobada en B2, fuente SII).
const oct = [
  ['0', '13.5', '0', '0'], ['13.5', '30', '0.04', '0.54'], ['30', '50', '0.08', '1.74'], ['50', '70', '0.135', '4.49'],
  ['70', '90', '0.23', '11.14'], ['90', '120', '0.304', '17.8'], ['120', '310', '0.35', '23.32'], ['310', null, '0.4', '38.82'],
].map(([f, t, k, r]) => ({ fromUtm: d(f!), toUtm: t === null ? null : d(t), factor: d(k!), deductionUtm: d(r!) }));
const UTM = d('72151');

describe('mes comercial de 30 días', () => {
  it('mes completo = 30 días en meses de 28, 30 y 31 días', () => {
    expect(commercialDays('2026-10-01', '2026-10-31')).toBe(30);
    expect(commercialDays('2026-02-01', '2026-02-28')).toBe(30);
    expect(commercialDays('2026-11-01', '2026-11-30')).toBe(30);
  });
  it('ingreso el 16 de octubre = 15 días; cambio el 10 = 9 + 21', () => {
    expect(commercialDays('2026-10-16', '2026-10-31')).toBe(15);
    expect(commercialDays('2026-10-01', '2026-10-09') + commercialDays('2026-10-10', '2026-10-31')).toBe(30);
    expect(commercialDay('2026-10-31')).toBe(30);
  });
  it('prorrateo exacto en decimal y redondeo a pesos', () => {
    expect(peso(prorate(d(1000000), 9)).toString()).toBe('300000');
    expect(peso(prorate(d(1000001), 15)).toString()).toBe('500001'); // 500000,5 → 500001
    expect(prorate(d(1000000), 30).toString()).toBe('1000000');
  });
});

describe('Impuesto Único (tabla octubre 2026)', () => {
  it('exento bajo 13,5 UTM', () => expect(incomeTax(d(900000), UTM, oct).toString()).toBe('0'));
  it('segundo tramo: 1.200.000 × 0,04 − 0,54 × 72.151 = 48.000 − 38.961,54 = 9.038,46 → 9.038', () => {
    expect(incomeTax(d(1200000), UTM, oct).toString()).toBe('9038');
  });
  it('tercer tramo: 3.000.000 × 0,08 − 1,74 × 72.151 = 240.000 − 125.542,74 = 114.457,26 → 114.457', () => {
    expect(incomeTax(d(3000000), UTM, oct).toString()).toBe('114457');
  });
});

describe('antigüedad y topes', () => {
  it('años completos', () => {
    expect(completedYears('2015-10-22', '2026-10-21')).toBe(10);
    expect(completedYears('2015-10-21', '2026-10-21')).toBe(11);
  });
  it('tope repartido proporcionalmente entre contratos', () => {
    expect(allocateCap([d(3000000), d(1000000)], d(2000000)).map((x) => x.toString())).toEqual(['1500000', '500000']);
    expect(allocateCap([d(100), d(50)], d(1000)).map((x) => x.toString())).toEqual(['100', '50']);
  });
});
