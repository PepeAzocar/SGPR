import { describe, expect, it } from 'vitest';
import { applicable, type CatalogVersion, classifyContributions, componentBalances, dueDate, termFor, type RecoveryTerm } from './economic-rules.js';

const V = (typeCode: string, economicCategory: string, extra: Partial<CatalogVersion> = {}): CatalogVersion => ({
  typeCode, economicCategory, dimension: null, payrollConceptCodes: [], staffCategoryIds: [], effectiveFrom: '1900-01-01', effectiveTo: null, status: 'VIGENTE', typeActive: true, ...extra,
});
const SEED = [
  V('APE-01', 'CARENCIA', { payrollConceptCodes: ['LICENCIA_MEDICA_CARENCIA'] }),
  V('APE-02', 'OTRO', { dimension: 'BRECHA', payrollConceptCodes: ['LICENCIA_MEDICA_COMPLEMENTO_TOPE'] }),
  V('APE-03', 'DIFERENCIA_TOPE', { dimension: 'TOPE', payrollConceptCodes: ['LICENCIA_MEDICA_COMPLEMENTO_TOPE'] }),
  V('APE-04', 'OTRO'), V('APE-05', 'OTRO'),
];

describe('LM-8 componentes del importe', () => {
  it('concilia cotizaciones e intereses por separado del principal', () => {
    const c = componentBalances([
      { type: 'RECONOCIMIENTO', amount: 100000 }, { type: 'RECONOCIMIENTO', amount: 18000, component: 'COTIZACIONES' }, { type: 'RECONOCIMIENTO', amount: 1500, component: 'INTERESES' },
      { type: 'RECUPERACION', amount: 18000, component: 'COTIZACIONES' }, { type: 'RECUPERACION', amount: 2000, component: 'INTERESES' },
    ]);
    expect(c.PRINCIPAL).toBeUndefined();
    expect(c.COTIZACIONES).toEqual({ recognized: 18000, recovered: 18000, pending: 0, excess: 0 });
    expect(c.INTERESES).toEqual({ recognized: 1500, recovered: 2000, pending: 0, excess: 500 });
  });
  it('suma en centavos sin error de punto flotante', () => {
    const c = componentBalances([{ type: 'RECONOCIMIENTO', amount: 0.1, component: 'REAJUSTES' }, { type: 'RECONOCIMIENTO', amount: 0.2, component: 'REAJUSTES' }, { type: 'RECUPERACION', amount: 0.3, component: 'REAJUSTES' }]);
    expect(c.REAJUSTES.pending).toBe(0);
    expect(c.REAJUSTES.excess).toBe(0);
  });
});

describe('LM-8 clasificación de aportes sin duplicar', () => {
  it('un complemento de Nómina identificado por APE-02 y APE-03 se reparte, no se duplica', () => {
    const r = classifyContributions([{ key: 'res1:LICENCIA_MEDICA_COMPLEMENTO_TOPE', state: 'PAGADO', category: 'DIFERENCIA_TOPE', amount: 100001, conceptCode: 'LICENCIA_MEDICA_COMPLEMENTO_TOPE', otherShare: 0.3 }], SEED);
    const by = Object.fromEntries(r.types.map((t) => [t.code, t.paid]));
    expect(by['APE-02']).toBe(30000.3);
    expect(by['APE-03']).toBe(70000.7);
    expect(Math.round(by['APE-02'] * 100) + Math.round(by['APE-03'] * 100)).toBe(10000100);
    expect(r.total.paid).toBe(100001);
    expect(r.consistent).toBe(true);
  });
  it('sin cobertura de brecha todo el complemento es APE-03', () => {
    const r = classifyContributions([{ key: 'k', state: 'PAGADO', category: 'DIFERENCIA_TOPE', amount: 5000, conceptCode: 'LICENCIA_MEDICA_COMPLEMENTO_TOPE', otherShare: 0 }], SEED);
    expect(r.types).toEqual([{ code: 'APE-03', paid: 5000, accrued: 0, sources: ['k'] }]);
  });
  it('carencia pagada por comprobante (sin concepto) es APE-01; devengado y pagado separados', () => {
    const r = classifyContributions([
      { key: 'e1', state: 'PAGADO', category: 'CARENCIA', amount: 90000 },
      { key: 'res2:LICENCIA_MEDICA_CARENCIA', state: 'DEVENGADO', category: 'CARENCIA', amount: 30000, conceptCode: 'LICENCIA_MEDICA_CARENCIA' },
    ], SEED);
    expect(r.types).toEqual([{ code: 'APE-01', paid: 90000, accrued: 30000, sources: ['e1', 'res2:LICENCIA_MEDICA_CARENCIA'] }]);
  });
  it('tipo explícito prevalece; ambiguo sin tipo se imputa una vez e informa la clasificación múltiple', () => {
    const r = classifyContributions([{ key: 'a', state: 'PAGADO', category: 'OTRO', amount: 1000, typeCode: 'APE-05' }, { key: 'b', state: 'PAGADO', category: 'OTRO', amount: 2000 }], SEED);
    expect(Object.fromEntries(r.types.map((t) => [t.code, t.paid]))).toEqual({ 'APE-04': 2000, 'APE-05': 1000 });
    expect(r.multiClassified).toEqual([{ key: 'b', types: ['APE-04', 'APE-05'], assignedTo: 'APE-04' }]);
    expect(r.total.paid).toBe(3000);
  });
  it('un reverso neto anula el aporte en el mismo tipo', () => {
    const r = classifyContributions([{ key: 'e1', state: 'PAGADO', category: 'CARENCIA', amount: 90000 }, { key: 'e1', state: 'PAGADO', category: 'CARENCIA', amount: -90000 }], SEED);
    expect(r.types[0].paid).toBe(0);
    expect(r.total.paid).toBe(0);
  });
  it('vigencia y estamento del catálogo: versiones anteriores siguen rigiendo su período; la restringida exige el estamento', () => {
    const vs = [V('X', 'OTRO', { effectiveTo: '2026-06-30', status: 'REEMPLAZADA' }), V('X', 'OTRO', { effectiveFrom: '2026-07-01' }), V('Y', 'OTRO', { staffCategoryIds: ['EST-1'] })];
    expect(applicable(vs, '2026-05-10', null).map((v) => v.effectiveFrom)).toEqual(['1900-01-01']);
    expect(applicable(vs, '2026-08-10', 'EST-1').map((v) => `${v.typeCode}${v.effectiveFrom}`)).toEqual(['X2026-07-01', 'Y1900-01-01']);
    expect(applicable(vs, '2026-08-10', 'EST-2').map((v) => v.typeCode)).toEqual(['X']);
  });
  it('sin tipo aplicable queda sin clasificar, pero cuenta una vez en el total', () => {
    const r = classifyContributions([{ key: 'z', state: 'PAGADO', category: 'CARENCIA', amount: 100 }], []);
    expect(r.unclassified.paid).toBe(100);
    expect(r.total.paid).toBe(100);
    expect(r.consistent).toBe(true);
  });
});

describe('LM-8 plazos de cobro', () => {
  const T: RecoveryTerm[] = [
    { payerType: null, issuedFrom: '2026-05-02', issuedTo: null, dueBase: 'RECONOCIMIENTO', monthOffset: 1, dueDay: 10, daysAfter: null, source: 'C3906', validated: false },
    { payerType: 'ISAPRE', issuedFrom: '2026-05-02', issuedTo: null, dueBase: 'TERMINO_LICENCIA', monthOffset: 0, dueDay: null, daysAfter: 30, source: 'convenio', validated: false },
  ];
  it('régimen por fecha de emisión: antes del 02-05-2026 no hay plazo parametrizado', () => {
    expect(termFor(T, '2026-05-01', 'CCAF')).toBeNull();
    expect(termFor(T, '2026-05-02', 'CCAF')?.source).toBe('C3906');
    expect(termFor(T, '2026-06-01', 'ISAPRE')?.source).toBe('convenio');
  });
  it('día 10 del mes siguiente (con meses cortos) y días corridos', () => {
    expect(dueDate(T[0], '2026-10-23')).toBe('2026-11-10');
    expect(dueDate(T[0], '2026-12-31')).toBe('2027-01-10');
    expect(dueDate({ ...T[0], dueDay: 31 }, '2027-01-15')).toBe('2027-02-28');
    expect(dueDate(T[1], '2026-10-15')).toBe('2026-11-14');
  });
});
