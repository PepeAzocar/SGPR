/** ACUM-01 — acumuladores legales primarios (cuatro cuadrantes), locales, duplicidades, ciclos y cuadraturas. */
import { Prisma } from '../generated/prisma/client.js';
import type { OutLine } from '../payroll-run/calculation-types.js';
import { computeAccumulators, conceptFacts, dependencyCycle, duplicateContributions, includesConcept, LEGAL_PRIMARY, legalReconciliation, lineFacts, memberMatches, QUADRANTS, quadrantOf, referencedTokens, type AccumulatorDef } from './accumulators.js';
import { buildEdges, reach, type ConceptCatalogRow, type GraphAccumulator, type GraphFormula } from '../accumulators/accumulator-graph.js';

const D = (v: string | number) => new Prisma.Decimal(v);
const line = (conceptCode: string, amount: number, extra: Partial<OutLine> = {}): OutLine => ({ conceptCode, amount: D(amount), contractId: 'k', origin: 'SYSTEM_CALCULATION', ...extra });
const m = (selector: string, value: string, include = true, sign = 1, factor = '1') => ({ selector, value, include, sign, factor });
const def = (code: string, members: AccumulatorDef['members'], kind: AccumulatorDef['kind'] = 'LOCAL', stage: AccumulatorDef['stage'] = 'POST'): AccumulatorDef => ({ code, name: code, kind, category: 'HABERES', source: null, versionId: `v-${code}`, version: 1, rounding: 'NINGUNO', members, stage });
const LEGAL = (Object.entries(LEGAL_PRIMARY) as Array<[string, string]>).map(([q, code]) => def(code, [m('CUADRANTE', q)], 'LEGAL', q === 'NO_IMP_NO_TRIB' ? 'FINAL' : 'POST'));

// Caso: sueldo 800.000 (IT), responsabilidad 120.000 (IT), antigüedad 80.000 (IT), aguinaldo 150.000 (IT),
// asignación de zona imponible no tributable 30.000 (INT), bono tributable no imponible 20.000 (NIT),
// colación 50.000 (NINT); descuentos y aportes no son haberes.
const LINES = [
  line('SUELDO_BASE', 800000, { pensionable: true, incomeTaxable: true }),
  line('ASIG_RESPONSABILIDAD', 120000, { pensionable: true, incomeTaxable: true }),
  line('ASIG_ANTIGUEDAD', 80000, { pensionable: true, incomeTaxable: true }),
  line('AGUINALDO_NAVIDAD', 150000, { pensionable: true, incomeTaxable: true }),
  line('ZONA_IMP', 30000, { pensionable: true, incomeTaxable: false }),
  line('BONO_TRIB', 20000, { pensionable: false, incomeTaxable: true }),
  line('COLACION', 50000),
  line('AFP', 110000, { contractId: null }), line('DESC_VOL', 5000),
  line('SIS_EMPLEADOR', 15000, { contractId: null, employerCost: true }),
  line('LICENCIA_MEDICA_DIAS', 0, { informative: true }),
];
const EARN = new Set(['SUELDO_BASE', 'ASIG_RESPONSABILIDAD', 'ASIG_ANTIGUEDAD', 'AGUINALDO_NAVIDAD', 'ZONA_IMP', 'BONO_TRIB', 'COLACION']);
const TOTAL_HAB = 1250000;
const values = new Map([['IMPONIBLE', D(1180000)], ['TRIBUTABLE_BRUTO', D(1170000)]]);
const totals = { totalEarnings: D(TOTAL_HAB), taxableEarnings: D(1170000), nonTaxableEarnings: D(70000), totalDeductions: D(115000), totalLegalDeductions: D(110000), totalOtherDeductions: D(5000), totalTaxable: D(0), totalPensionable: D(0), totalHealthBase: D(0), netAmount: D(1135000) };

describe('ACUM-01: cuatro acumuladores legales primarios', () => {
  it('cada haber cae en exactamente un cuadrante; descuentos, aportes e informativos en ninguno', () => {
    for (const l of LINES) {
      const f = lineFacts(l, EARN);
      const hits = QUADRANTS.filter((q) => memberMatches({ selector: 'CUADRANTE', value: q }, { code: l.conceptCode, ...f }));
      expect(hits.length).toBe(f.type === 'HABER' ? 1 : 0);
    }
    expect([quadrantOf(true, true), quadrantOf(true, false), quadrantOf(false, true), quadrantOf(false, false)]).toEqual(['IMP_TRIB', 'IMP_NO_TRIB', 'NO_IMP_TRIB', 'NO_IMP_NO_TRIB']);
  });

  it('valores por cuadrante y cuadraturas con las bases y totales legales (sin diferencias)', () => {
    const r = computeAccumulators([...LEGAL, def('HABERES_IMPONIBLES', [m('MARCA', 'IMPONIBLE')], 'CONFIGURABLE'), def('HABERES_NO_IMPONIBLES', [m('TIPO', 'HABER'), m('MARCA', 'IMPONIBLE', false)], 'CONFIGURABLE')], { lines: LINES, earningCodes: EARN, values, totals, stage: 'FINAL' });
    expect(['HAB_IMP_TRIB', 'HAB_IMP_NO_TRIB', 'HAB_NO_IMP_TRIB', 'HAB_NO_IMP_NO_TRIB'].map((c) => r.values.get(c)!.value!.toString())).toEqual(['1150000', '30000', '20000', '50000']);
    const rec = legalReconciliation(LINES, EARN, values, totals, r.values);
    expect(rec.ok).toBe(true);
    expect(rec.classified).toBe(7);
    expect(rec.checks.every((c) => c.ok === true)).toBe(true);
    expect(rec.checks.map((c) => c.code)).toEqual(expect.arrayContaining(['TOTAL_HABERES', 'IMPONIBLE', 'TRIBUTABLE_BRUTO', 'HABERES_TRIBUTABLES', 'HABERES_NO_IMPONIBLES_TOTAL', 'HAB_IMP_TRIB', 'HABERES_IMPONIBLES', 'HABERES_NO_IMPONIBLES']));
  });

  it('una diferencia de cuadratura se informa (nunca se corrige ni se supone)', () => {
    const rec = legalReconciliation(LINES, EARN, new Map([['IMPONIBLE', D(1)]]), { ...totals, totalEarnings: D(TOTAL_HAB + 1) });
    expect(rec.ok).toBe(false);
    expect(rec.checks.filter((c) => c.ok === false).map((c) => c.code).sort()).toEqual(['IMPONIBLE', 'TOTAL_HABERES']);
    // Sin la base de comparación (régimen sin CT-03): sin evaluar, no supuesta.
    expect(legalReconciliation(LINES, EARN, new Map(), null).checks.find((c) => c.code === 'IMPONIBLE')!.ok).toBeNull();
  });

  it('el cuarto cuadrante (recibe haberes de POST) no está disponible para fórmulas POST', () => {
    const post = computeAccumulators(LEGAL, { lines: LINES, earningCodes: EARN, values, totals: null, stage: 'POST' }).values;
    expect(post.get('HAB_IMP_TRIB')!.value!.toString()).toBe('1150000');
    expect(post.get('HAB_NO_IMP_NO_TRIB')!.value).toBeNull();
    expect(String(post.get('HAB_NO_IMP_NO_TRIB')!.detail.reason)).toMatch(/FINAL/);
  });

  it('marcas de conceptos sin líneas: los legales con su clasificación fija', () => {
    const base = { type: 'EARNING', isEmployerContribution: false, pensionTaxable: false, healthTaxable: false, afcTaxable: false, incomeTaxable: false };
    expect(conceptFacts({ code: 'SUELDO_BASE', ...base }, 'TAXABLE').quadrant).toBe('IMP_TRIB');
    expect(conceptFacts({ code: 'COLACION', ...base }).quadrant).toBe('NO_IMP_NO_TRIB');
    expect(conceptFacts({ code: 'ZONA', ...base, pensionTaxable: true }).quadrant).toBe('IMP_NO_TRIB');
    expect(conceptFacts({ code: 'SIS', ...base, isEmployerContribution: true }).quadrant).toBeNull();
  });
});

describe('ACUM-01: acumuladores locales', () => {
  const BASE = def('LOC_BASE_AGUINALDO_NAVIDAD', [m('CONCEPTO', 'SUELDO_BASE'), m('CONCEPTO', 'ASIG_RESPONSABILIDAD'), m('CONCEPTO', 'ASIG_ANTIGUEDAD')], 'LOCAL', 'PRE');

  it('caso de aceptación: 800.000 + 120.000 + 80.000 = 1.000.000; aguinaldo 15 % = 150.000', () => {
    const r = computeAccumulators([BASE], { lines: LINES, earningCodes: EARN, values, totals, stage: 'FINAL' }).values.get(BASE.code)!;
    expect(r.value!.toString()).toBe('1000000');
    expect(r.value!.times('0.15').toString()).toBe('150000');
  });

  it('inclusión, exclusión, signo y factor; un concepto en varios locales a la vez; independencia de los legales', () => {
    const A = def('LOC_A', [m('CUADRANTE', 'IMP_TRIB'), m('CONCEPTO', 'AGUINALDO_NAVIDAD', false)]);
    const B = def('LOC_B', [m('CONCEPTO', 'SUELDO_BASE', true, 1, '0.5'), m('CONCEPTO', 'COLACION', true, -1)]);
    const r = computeAccumulators([...LEGAL, BASE, A, B], { lines: LINES, earningCodes: EARN, values, totals, stage: 'FINAL' }).values;
    expect(r.get('LOC_A')!.value!.toString()).toBe('1000000');
    expect(r.get('LOC_B')!.value!.toString()).toBe('350000');
    // SUELDO_BASE participa en tres locales y su cuadrante legal no cambia.
    expect(r.get('HAB_IMP_TRIB')!.value!.toString()).toBe('1150000');
    expect(lineFacts(LINES[0], EARN).quadrant).toBe('IMP_TRIB');
  });

  it('duplicación involuntaria: el mismo concepto directo y por un acumulador miembro', () => {
    const defs = new Map([[BASE.code, { kind: BASE.kind, members: BASE.members }]]);
    const facts = (code: string) => ({ code, type: 'HABER', flags: new Set(['IMPONIBLE', 'TRIBUTABLE']), quadrant: 'IMP_TRIB' as const });
    const dup = duplicateContributions('LOC_X', [m('ACUMULADOR', BASE.code), m('CONCEPTO', 'SUELDO_BASE')], defs, [facts('SUELDO_BASE'), facts('ASIG_ANTIGUEDAD')]);
    expect(dup.errors).toEqual([expect.stringMatching(/SUELDO_BASE se sumaría 2 veces/)]);
    expect(duplicateContributions('LOC_Y', [m('ACUMULADOR', BASE.code), m('CONCEPTO', 'AGUINALDO_NAVIDAD')], defs, [facts('SUELDO_BASE'), facts('AGUINALDO_NAVIDAD')]).errors).toEqual([]);
    expect(includesConcept('LOC_X', facts('SUELDO_BASE'), new Map([...defs, ['LOC_X', { kind: 'LOCAL' as const, members: [m('ACUMULADOR', BASE.code), m('CONCEPTO', 'SUELDO_BASE')] }]]))).toBe(2);
  });
});

describe('ACUM-01: grafo de dependencias concepto ↔ acumulador ↔ fórmula', () => {
  const cat = (code: string): ConceptCatalogRow => ({ code, name: code, type: 'EARNING', isActive: true, isSystem: false, isLibraryModel: false, laborRegimeIds: [], facts: { code, type: 'HABER', flags: new Set(['IMPONIBLE', 'TRIBUTABLE']), quadrant: 'IMP_TRIB' } });
  const catalog = ['SUELDO_BASE', 'ASIG_RESPONSABILIDAD', 'AGUINALDO_NAVIDAD'].map(cat);
  const acc = (code: string, members: GraphAccumulator['members']): GraphAccumulator => ({ id: code, code, kind: 'LOCAL', legalEntityId: 'LE1', stage: 'PRE', members });
  const formula = (conceptCode: string, expr: string, dependsOn: string[] = []): GraphFormula => ({ id: conceptCode, conceptCode, stage: 'PRE', status: 'ACTIVE', legalEntityId: 'LE1', laborRegimeId: null, targetGroupId: null, effectiveTo: null, dependsOn, texts: [expr] });

  it('sin ciclo: el aguinaldo lee una base que no lo incluye', () => {
    const edges = buildEdges([acc('LOC_BASE', [m('CONCEPTO', 'SUELDO_BASE'), m('CONCEPTO', 'ASIG_RESPONSABILIDAD')])], [formula('AGUINALDO_NAVIDAD', 'ACUM_LOC_BASE * 0.15')], catalog);
    expect(dependencyCycle(edges, ['A:LOC_BASE', 'C:AGUINALDO_NAVIDAD'])).toBeNull();
    expect(reach(edges, 'A:LOC_BASE').upstream).toEqual(['C:AGUINALDO_NAVIDAD']);
  });

  it('ciclo directo: el aguinaldo usa como base un acumulador que incluye el propio aguinaldo', () => {
    const edges = buildEdges([acc('LOC_BASE', [m('CONCEPTO', 'SUELDO_BASE'), m('CONCEPTO', 'AGUINALDO_NAVIDAD')])], [formula('AGUINALDO_NAVIDAD', 'ACUM_LOC_BASE * 0.15')], catalog);
    expect(dependencyCycle(edges, ['A:LOC_BASE'])).toEqual(['A:LOC_BASE', 'C:AGUINALDO_NAVIDAD', 'A:LOC_BASE']);
  });

  it('ciclo indirecto: por otro acumulador y por una dependencia entre conceptos', () => {
    const edges = buildEdges(
      [acc('LOC_A', [m('ACUMULADOR', 'LOC_B')]), acc('LOC_B', [m('CONCEPTO', 'ASIG_RESPONSABILIDAD')])],
      [formula('AGUINALDO_NAVIDAD', 'ACUM_LOC_A * 0.1'), formula('ASIG_RESPONSABILIDAD', 'SUELDO_BASE * 0.1 + AGUINALDO_NAVIDAD', ['AGUINALDO_NAVIDAD'])], catalog);
    expect(dependencyCycle(edges, ['C:AGUINALDO_NAVIDAD'])).toEqual(['C:AGUINALDO_NAVIDAD', 'A:LOC_A', 'A:LOC_B', 'C:ASIG_RESPONSABILIDAD', 'C:AGUINALDO_NAVIDAD']);
  });

  it('referencias de una fórmula: ACUM_ y CONCEPTO_', () => {
    expect(referencedTokens(['ACUM_LOC_BASE_AGUINALDO_NAVIDAD * 0.15 + CONCEPTO_BONO', 'IF(ACUM_HAB_IMP_TRIB > 0, 1, 0)'])).toEqual({ accumulators: ['LOC_BASE_AGUINALDO_NAVIDAD', 'HAB_IMP_TRIB'], concepts: ['BONO'] });
  });
});
