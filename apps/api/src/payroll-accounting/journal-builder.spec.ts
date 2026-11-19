import { describe, expect, it } from 'vitest';
import { buildJournal, groupOf, matchRules, reverseLines, ruleProblems, type AccountInfo, type BuildInput, type ConceptInfo, type ResultIn, type RuleInfo } from './journal-builder.js';

const C = (id: string, type: 'EARNING' | 'DEDUCTION', category: string, accountable = true): ConceptInfo => ({ id, code: id, type, category, accountable });
const concepts = new Map([
  C('SUELDO_BASE', 'EARNING', 'TAXABLE'), C('GRATIFICACION', 'EARNING', 'TAXABLE'), C('LICENCIA_MEDICA_AJUSTE', 'EARNING', 'TAXABLE'), C('COLACION', 'EARNING', 'NON_TAXABLE'),
  C('AFP', 'DEDUCTION', 'LEGAL_DEDUCTION'), C('APV_A', 'DEDUCTION', 'OTHER_DEDUCTION'), C('APV_B', 'DEDUCTION', 'OTHER_DEDUCTION'), C('SIN_2200', 'DEDUCTION', 'OTHER_DEDUCTION'),
  C('RJ_PENSION_ALIMENTOS', 'DEDUCTION', 'OTHER_DEDUCTION'), C('SIS_EMPLEADOR', 'DEDUCTION', 'LEGAL_DEDUCTION'), C('AFC_EMPLEADOR', 'DEDUCTION', 'LEGAL_DEDUCTION'),
  C('LICENCIA_MEDICA_DIAS', 'EARNING', 'NON_TAXABLE', false),
].map((c) => [c.id, c]));
const A = (id: string, imputation: AccountInfo['imputation'], economicClass: string): [string, AccountInfo] => [id, { id, code: id, imputation, economicClass }];
const accounts = new Map([
  A('T-SUELDOS', 'CENTRO_COSTO', 'REMUNERACION'), A('T-NOIMP', 'CENTRO_COSTO', 'REMUNERACION'), A('T-AFP', 'EMPLEADOR', 'OBLIGACION_PREVISIONAL'), A('T-APV', 'EMPLEADOR', 'OBLIGACION_PREVISIONAL'),
  A('T-TERC', 'EMPLEADOR', 'OBLIGACION_TERCEROS'), A('T-RJ', 'TRABAJADOR', 'RETENCION_JUDICIAL'), A('T-GTO-AP', 'CENTRO_COSTO', 'APORTE_PATRONAL'), A('T-PAS-AP', 'EMPLEADOR', 'OBLIGACION_PREVISIONAL'),
  A('T-AFC', 'EMPLEADOR', 'OBLIGACION_PREVISIONAL'), A('T-LIQ', 'TRABAJADOR', 'LIQUIDO_POR_PAGAR'), A('T-COBRO', 'TRABAJADOR', 'COMPENSACION'), A('T-GTO-2', 'CENTRO_COSTO', 'REMUNERACION'),
]);
let n = 0;
const R = (conceptId: string, transitAccountId: string, extra: Partial<RuleInfo> = {}): RuleInfo => ({ id: `r${String(++n).padStart(3, '0')}-${conceptId}`, conceptId, transitAccountId, counterpartAccountId: null, side: 'SEGUN_OPERACION', operationType: null, percent: 100, priority: 100, conditions: {}, ...extra });
const baseRules = (): RuleInfo[] => [
  R('SUELDO_BASE', 'T-SUELDOS', { side: 'DEBE', operationType: 'DEVENGO' }), R('GRATIFICACION', 'T-SUELDOS', { operationType: 'DEVENGO' }), R('LICENCIA_MEDICA_AJUSTE', 'T-SUELDOS', { operationType: 'DEVENGO' }),
  R('COLACION', 'T-NOIMP', { operationType: 'DEVENGO' }), R('AFP', 'T-AFP', { side: 'HABER', operationType: 'DESCUENTO_LEGAL' }), R('APV_A', 'T-APV', { operationType: 'RETENCION_VOLUNTARIA' }),
  R('APV_B', 'T-APV', { operationType: 'RETENCION_VOLUNTARIA' }), R('SIN_2200', 'T-TERC', { operationType: 'RETENCION_VOLUNTARIA' }), R('RJ_PENSION_ALIMENTOS', 'T-RJ', { operationType: 'DESCUENTO_JUDICIAL' }),
  R('SIS_EMPLEADOR', 'T-GTO-AP', { side: 'DEBE', operationType: 'APORTE_EMPLEADOR', counterpartAccountId: 'T-PAS-AP' }),
  // Aporte con dos reglas (líneas múltiples): Debe gasto y Haber pasivo por separado.
  R('AFC_EMPLEADOR', 'T-GTO-AP', { side: 'DEBE', operationType: 'APORTE_EMPLEADOR' }), R('AFC_EMPLEADOR', 'T-AFC', { side: 'HABER', operationType: 'APORTE_EMPLEADOR' }),
];
const D = (conceptId: string, amount: number, extra: Partial<{ employerCost: boolean; informative: boolean; contractId: string }> = {}) => ({ conceptId, conceptType: concepts.get(conceptId)!.type, amount, employerCost: false, informative: false, contractId: 'K1', ...extra });
const res = (id: string, emp: string, cc: string | null, net: number, details: ReturnType<typeof D>[], extra: Partial<ResultIn> = {}): ResultIn => ({ id, employeeId: emp, netAmount: net, contracts: [{ contractId: 'K1', costCenterId: cc, isPrimary: true }], details, ...extra });
// 900.000 + 100.000 grat + 50.000 colación − 100.000 AFP − 20.000 APV A − 5.000 sindicato − 60.000 RJ = 865.000
const r1 = res('R1', 'E1', 'CC1', 865_000, [D('SUELDO_BASE', 900_000), D('GRATIFICACION', 100_000), D('COLACION', 50_000), D('AFP', 100_000), D('APV_A', 20_000), D('SIN_2200', 5_000), D('RJ_PENSION_ALIMENTOS', 60_000), D('SIS_EMPLEADOR', 15_000, { employerCost: true }), D('AFC_EMPLEADOR', 24_000, { employerCost: true }), D('LICENCIA_MEDICA_DIAS', 3, { informative: true })]);
const r2 = res('R2', 'E2', 'CC2', 500_000, [D('SUELDO_BASE', 600_000), D('AFP', 100_000), D('SIS_EMPLEADOR', 10_000, { employerCost: true }), D('AFC_EMPLEADOR', 16_000, { employerCost: true })]);
const everyFin = (t: string) => ({ id: `F-${t}`, code: `F-${t}` });
const base = (over: Partial<BuildInput> = {}): BuildInput => ({ context: { legalEntityId: 'LE1', laborRegimeId: 'CT', processType: 'REGULAR' }, results: [r1, r2], concepts, accounts, rules: baseRules(), liquidAccountId: 'T-LIQ', collectAccountId: 'T-COBRO', resolveFinancial: everyFin, ...over });
const sides = (j: ReturnType<typeof buildJournal>, code: string) => j.lines.filter((l) => l.conceptCodes.includes(code)).map((l) => `${l.side}:${l.transitAccountCode}:${l.amount}`).sort();

describe('CONTAB-02 · motor de preasientos', () => {
  it('un movimiento por haber y por descuento; el líquido en una línea por liquidación', () => {
    const j = buildJournal(base());
    expect(sides(j, 'SUELDO_BASE')).toEqual(['DEBE:T-SUELDOS:1000000', 'DEBE:T-SUELDOS:600000']);
    expect(sides(j, 'AFP')).toEqual(['HABER:T-AFP:200000']);
    expect(j.lines.filter((l) => l.groupCode === 'LIQUIDO_POR_PAGAR').map((l) => `${l.side}:${l.employeeId}:${l.amount}`).sort()).toEqual(['HABER:E1:865000', 'HABER:E2:500000']);
    expect(j.lines.some((l) => l.conceptCodes.includes('LICENCIA_MEDICA_DIAS'))).toBe(false);
  });

  it('cuadra por construcción económica, concilia el líquido y queda listo', () => {
    const j = buildJournal(base());
    expect(j.isBalanced).toBe(true);
    expect(j.totalDebit).toBe(900_000 + 100_000 + 50_000 + 600_000 + 15_000 + 24_000 + 10_000 + 16_000);
    expect(j.netFromJournal).toBe(1_365_000);
    expect(j.netFromResults).toBe(1_365_000);
    expect(j.issues).toEqual([]);
    expect(j.readyForPosting).toBe(true);
  });

  it('aportes del empleador separados: Debe gasto patronal / Haber obligación, con contrapartida o con dos reglas', () => {
    const j = buildJournal(base());
    const ap = j.lines.filter((l) => l.groupCode === 'APORTE_EMPLEADOR');
    expect(ap.every((l) => l.operationType === 'APORTE_EMPLEADOR')).toBe(true);
    expect(ap.filter((l) => l.side === 'HABER').map((l) => l.transitAccountCode).sort()).toEqual(['T-AFC', 'T-PAS-AP']);
    expect(ap.filter((l) => l.side === 'DEBE').reduce((s, l) => s + l.amount, 0)).toBe(65_000);
    expect(ap.filter((l) => l.side === 'HABER').reduce((s, l) => s + l.amount, 0)).toBe(65_000);
  });

  it('agrupa conceptos de una misma cuenta e imputa por centro de costo y por trabajador', () => {
    const j = buildJournal(base());
    const s = j.lines.filter((l) => l.transitAccountCode === 'T-SUELDOS');
    expect(s.map((l) => `${l.groupCode}:${l.costCenterId}:${l.amount}`).sort()).toEqual(['HABER_IMPONIBLE:CC1:1000000', 'HABER_IMPONIBLE:CC2:600000']);
    expect(s.find((l) => l.costCenterId === 'CC1')!.conceptCodes).toEqual(['GRATIFICACION', 'SUELDO_BASE']);
    expect(j.lines.filter((l) => l.transitAccountCode === 'T-RJ').every((l) => l.employeeId === 'E1' && !l.costCenterId)).toBe(true);
    expect(s.find((l) => l.costCenterId === 'CC1')!.resultIds).toEqual(['R1']);
  });

  it('SEGÚN OPERACIÓN: el ajuste negativo por licencia reduce el sueldo (Haber)', () => {
    const r = res('RL', 'E3', 'CC1', 700_000, [D('SUELDO_BASE', 800_000), D('LICENCIA_MEDICA_AJUSTE', -100_000)]);
    const j = buildJournal(base({ results: [r] }));
    expect(sides(j, 'LICENCIA_MEDICA_AJUSTE')).toEqual(['HABER:T-SUELDOS:100000']);
    expect(j.isBalanced).toBe(true);
    expect(j.readyForPosting).toBe(true);
  });

  it('concepto sin regla: no bloquea el cálculo, queda pendiente con su motivo y el preasiento no se aprueba', () => {
    const j = buildJournal(base({ rules: baseRules().filter((r) => r.conceptId !== 'SIN_2200') }));
    expect(j.isBalanced).toBe(true);
    expect(j.pendingConcepts).toEqual(['SIN_2200']);
    expect(j.issues.map((i) => i.code)).toContain('SIN_REGLA');
    expect(j.readyForPosting).toBe(false);
  });

  it('cobertura: un aporte sin su Haber o un concepto contabilizado dos veces se detecta', () => {
    const half = baseRules().filter((r) => !(r.conceptId === 'AFC_EMPLEADOR' && r.side === 'HABER'));
    const j = buildJournal(base({ rules: half }));
    expect(j.issues.find((i) => i.code === 'COBERTURA_INCOMPLETA')?.concept).toBe('AFC_EMPLEADOR');
    expect(j.isBalanced).toBe(true); // el faltante queda como línea pendiente, no desaparece
    expect(j.readyForPosting).toBe(false);
    const twice = [...baseRules(), R('AFP', 'T-APV', { operationType: 'DESCUENTO_LEGAL' })];
    const k = buildJournal(base({ rules: twice }));
    expect(k.issues.some((i) => i.code === 'COBERTURA_INCOMPLETA' && i.concept === 'AFP')).toBe(true);
    expect(k.isBalanced).toBe(false);
  });

  it('líneas múltiples por porcentaje (60/40) sin perder centavos', () => {
    const rules = [...baseRules().filter((r) => r.conceptId !== 'COLACION'), R('COLACION', 'T-NOIMP', { amountRule: 'PORCENTAJE', percent: 60 } as Partial<RuleInfo>), R('COLACION', 'T-GTO-2', { percent: 40 })];
    const r = res('RP', 'E4', 'CC1', 33_333, [D('COLACION', 33_333)]);
    const j = buildJournal(base({ results: [r], rules }));
    expect(sides(j, 'COLACION')).toEqual(['DEBE:T-GTO-2:13333.2', 'DEBE:T-NOIMP:19999.8']);
    expect(j.readyForPosting).toBe(true);
  });

  it('prioridad y condiciones: una regla por régimen prevalece sobre la general', () => {
    const special = R('SUELDO_BASE', 'T-GTO-2', { priority: 10, conditions: { laborRegimeIds: ['APS'] } });
    const rules = [...baseRules(), special];
    expect(matchRules(rules, 'SUELDO_BASE', { legalEntityId: 'LE1', laborRegimeId: 'APS', processType: 'REGULAR' }, 1).map((r) => r.transitAccountId)).toEqual(['T-GTO-2']);
    expect(matchRules(rules, 'SUELDO_BASE', { legalEntityId: 'LE1', laborRegimeId: 'CT', processType: 'REGULAR' }, 1).map((r) => r.transitAccountId)).toEqual(['T-SUELDOS']);
    const signOnly = R('APV_B', 'T-TERC', { priority: 5, conditions: { sign: 'NEGATIVO' } });
    expect(matchRules([...rules, signOnly], 'APV_B', { legalEntityId: 'LE1', laborRegimeId: 'CT', processType: 'CORRECTION' }, 1)[0].transitAccountId).toBe('T-APV');
  });

  it('clasificación económica incorrecta impide aprobar aunque cuadre', () => {
    const wrong = baseRules().map((r) => (r.conceptId === 'AFP' ? { ...r, transitAccountId: 'T-TERC' } : r));
    const j = buildJournal(base({ rules: wrong }));
    expect(j.isBalanced).toBe(true);
    expect(j.issues.some((i) => i.code === 'CLASIFICACION_ECONOMICA' && i.concept === 'AFP')).toBe(true);
    expect(j.readyForPosting).toBe(false);
    expect(ruleProblems('DESCUENTO_LEGAL', { side: 'DEBE', operationType: 'DESCUENTO_LEGAL', counterpartAccountId: null }, accounts.get('T-AFP')!, null).join(' ')).toMatch(/Haber/);
    expect(ruleProblems('HABER_IMPONIBLE', { side: 'DEBE', operationType: 'DEVENGO', counterpartAccountId: 'T-LIQ' }, accounts.get('T-SUELDOS')!, accounts.get('T-LIQ')!).join(' ')).toMatch(/contrapartida/);
    expect(groupOf(concepts.get('RJ_PENSION_ALIMENTOS')!, { conceptType: 'DEDUCTION', employerCost: false })).toBe('RETENCION_JUDICIAL');
  });

  describe('correcciones por diferencia', () => {
    const corr = (details: ReturnType<typeof D>[], net: number, extra: Partial<ResultIn> = {}) => buildJournal(base({ context: { legalEntityId: 'LE1', laborRegimeId: 'CT', processType: 'CORRECTION' }, results: [res('RC', 'E1', 'CC1', net, details, extra)] }));
    it('APV A y B adicionales: Haber APV y Debe líquido (menor líquido)', () => {
      const j = corr([D('APV_A', 71_250), D('APV_B', 10_000)], -81_250);
      expect(j.lines.map((l) => `${l.side}:${l.transitAccountCode}:${l.amount}`).sort()).toEqual(['DEBE:T-LIQ:81250', 'HABER:T-APV:81250']);
      expect(j.readyForPosting).toBe(true);
    });
    it('diferencia negativa de descuento previsional invierte el efecto (Debe AFP, Haber líquido)', () => {
      const j = corr([D('AFP', -5_000)], 5_000);
      expect(j.lines.map((l) => `${l.side}:${l.transitAccountCode}:${l.amount}`).sort()).toEqual(['DEBE:T-AFP:5000', 'HABER:T-LIQ:5000']);
    });
    it('rectificación negativa de haber con cobro registrado al trabajador', () => {
      const j = corr([D('SUELDO_BASE', -20_000), D('AFP', -2_000)], -18_000, { receivable: true });
      expect(j.lines.map((l) => `${l.side}:${l.groupCode}:${l.transitAccountCode}:${l.amount}`).sort()).toEqual(['DEBE:COBRO_TRABAJADOR:T-COBRO:18000', 'DEBE:DESCUENTO_LEGAL:T-AFP:2000', 'HABER:HABER_IMPONIBLE:T-SUELDOS:20000']);
      expect(j.isBalanced).toBe(true);
    });
    it('retención judicial adicional y modificación del líquido', () => {
      const j = corr([D('SUELDO_BASE', 30_000), D('RJ_PENSION_ALIMENTOS', 15_000)], 15_000);
      expect(j.lines.map((l) => `${l.side}:${l.transitAccountCode}:${l.amount}`).sort()).toEqual(['DEBE:T-SUELDOS:30000', 'HABER:T-LIQ:15000', 'HABER:T-RJ:15000']);
    });
    it('corrección en modo completo resta la liquidación reemplazada (no duplica el regular)', () => {
      const full = res('RF', 'E1', 'CC1', 865_000 + 30_000, r1.details.map((d) => (d.conceptId === 'SUELDO_BASE' ? { ...d, amount: 930_000 } : d)), { parent: { netAmount: r1.netAmount, contracts: r1.contracts, details: r1.details } });
      const j = buildJournal(base({ results: [full] }));
      expect(j.lines.map((l) => `${l.side}:${l.transitAccountCode}:${l.amount}`).sort()).toEqual(['DEBE:T-SUELDOS:30000', 'HABER:T-LIQ:30000']);
    });
  });

  it('reversa: mismas líneas con lados invertidos (sigue cuadrando)', () => {
    const j = buildJournal(base());
    const rev = reverseLines(j.lines);
    expect(rev.filter((l) => l.side === 'DEBE').reduce((s, l) => s + l.amount, 0)).toBe(j.totalCredit);
    expect(rev.every((l, i) => l.side !== j.lines[i].side && l.amount === j.lines[i].amount)).toBe(true);
  });

  it('líquido no conciliado, sin cuenta de líquidos y centro de costo de otro empleador', () => {
    const bad = res('RX', 'E1', 'CC9', 999, [D('SUELDO_BASE', 1_000)]);
    const j = buildJournal(base({ results: [bad], liquidAccountId: null, costCenterEntity: new Map([['CC9', 'LE2']]) }));
    const codes = j.issues.map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(['LIQUIDO_NO_CONCILIADO', 'SIN_CUENTA_LIQUIDO', 'CENTRO_COSTO_OTRO_EMPLEADOR']));
    expect(j.readyForPosting).toBe(false);
  });

  it('sin cuenta financiera: cuadra, pero no se puede contabilizar', () => {
    const j = buildJournal(base({ resolveFinancial: (t) => (t === 'T-SUELDOS' ? { id: 'F1', code: 'F1' } : null) }));
    expect(j.isBalanced).toBe(true);
    expect(j.pendingFinancialLines).toBeGreaterThan(0);
    expect(j.readyForPosting).toBe(false);
  });

  it('determinista e idempotente', () => {
    const rules = baseRules();
    expect(buildJournal(base({ rules })).fingerprint).toBe(buildJournal(base({ rules })).fingerprint);
    expect(buildJournal(base({ rules: rules.filter((r) => r.conceptId !== 'AFP') })).fingerprint).not.toBe(buildJournal(base({ rules })).fingerprint);
  });
});
