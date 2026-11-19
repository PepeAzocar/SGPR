import { describe, expect, it } from 'vitest';
import { buildJournal, groupOf, type AccountInfo, type BuildInput, type ConceptInfo, type ResultIn, type RuleInfo } from './journal-builder.js';

const C = (id: string, type: 'EARNING' | 'DEDUCTION', category: string, accountable = true): ConceptInfo => ({ id, code: id, type, category, accountable });
const A = (id: string, imputation: AccountInfo['imputation'] = 'EMPLEADOR'): AccountInfo => ({ id, code: id, imputation, usable: true });
const concepts = new Map([
  C('SUELDO_BASE', 'EARNING', 'TAXABLE'), C('GRATIFICACION', 'EARNING', 'TAXABLE'), C('COLACION', 'EARNING', 'NON_TAXABLE'), C('AFP', 'DEDUCTION', 'LEGAL_DEDUCTION'),
  C('SIN_2200', 'DEDUCTION', 'OTHER_DEDUCTION'), C('RJ_PENSION_ALIMENTOS', 'DEDUCTION', 'OTHER_DEDUCTION'), C('SIS_EMPLEADOR', 'DEDUCTION', 'LEGAL_DEDUCTION'),
  C('LICENCIA_MEDICA_DIAS', 'EARNING', 'NON_TAXABLE', false),
].map((c) => [c.id, c]));
const accounts = new Map([A('T-GASTO', 'CENTRO_COSTO'), A('T-LIQ', 'TRABAJADOR'), A('T-AFP'), A('T-SIND'), A('T-RJ'), A('T-SIS-G', 'CENTRO_COSTO'), A('T-SIS-P')].map((a) => [a.id, a]));
const R = (conceptId: string, transitAccountId: string, counterpartAccountId: string | null = null): [string, RuleInfo] => [conceptId, { id: `r-${conceptId}`, conceptId, transitAccountId, counterpartAccountId }];
const allRules = new Map([R('SUELDO_BASE', 'T-GASTO'), R('GRATIFICACION', 'T-GASTO'), R('COLACION', 'T-GASTO'), R('AFP', 'T-AFP'), R('SIN_2200', 'T-SIND'), R('RJ_PENSION_ALIMENTOS', 'T-RJ'), R('SIS_EMPLEADOR', 'T-SIS-G', 'T-SIS-P')]);
const D = (conceptId: string, amount: number, extra: Partial<{ employerCost: boolean; informative: boolean; contractId: string }> = {}) => ({ conceptId, conceptType: concepts.get(conceptId)!.type, amount, employerCost: false, informative: false, contractId: 'K1', ...extra });
const result = (id: string, emp: string, cc: string, net: number, details: ReturnType<typeof D>[]): ResultIn => ({ id, employeeId: emp, netAmount: net, contracts: [{ contractId: 'K1', costCenterId: cc, isPrimary: true }], details });
const r1 = result('R1', 'E1', 'CC1', 785_000, [D('SUELDO_BASE', 800_000), D('GRATIFICACION', 100_000), D('COLACION', 50_000), D('AFP', 100_000), D('SIN_2200', 5_000), D('RJ_PENSION_ALIMENTOS', 60_000), D('SIS_EMPLEADOR', 15_000, { employerCost: true }), D('LICENCIA_MEDICA_DIAS', 3, { informative: true })]);
const r2 = result('R2', 'E2', 'CC2', 500_000, [D('SUELDO_BASE', 600_000), D('AFP', 100_000), D('SIS_EMPLEADOR', 10_000, { employerCost: true })]);
const fin = (map: Record<string, string>) => (t: string, cc: string | null) => (map[`${t}|${cc ?? ''}`] ?? map[t] ? { id: map[`${t}|${cc ?? ''}`] ?? map[t], code: map[`${t}|${cc ?? ''}`] ?? map[t] } : null);
const fullFin = fin({ 'T-GASTO': 'F-5101', 'T-GASTO|CC2': 'F-5102', 'T-LIQ': 'F-2101', 'T-AFP': 'F-2102', 'T-SIND': 'F-2103', 'T-RJ': 'F-2104', 'T-SIS-G': 'F-5105', 'T-SIS-P': 'F-2105' });
const base = (over: Partial<BuildInput> = {}): BuildInput => ({ results: [r1, r2], concepts, accounts, rules: allRules, liquidAccountId: 'T-LIQ', resolveFinancial: fullFin, ...over });

describe('CONTAB-01 · preasientos de nómina', () => {
  it('clasifica haberes, descuentos, retenciones y aportes', () => {
    expect(groupOf(concepts.get('SUELDO_BASE')!, { conceptType: 'EARNING', employerCost: false })).toBe('HABER_IMPONIBLE');
    expect(groupOf(concepts.get('COLACION')!, { conceptType: 'EARNING', employerCost: false })).toBe('HABER_NO_IMPONIBLE');
    expect(groupOf(concepts.get('AFP')!, { conceptType: 'DEDUCTION', employerCost: false })).toBe('DESCUENTO_LEGAL');
    expect(groupOf(concepts.get('SIN_2200')!, { conceptType: 'DEDUCTION', employerCost: false })).toBe('DESCUENTO_VOLUNTARIO');
    expect(groupOf(concepts.get('RJ_PENSION_ALIMENTOS')!, { conceptType: 'DEDUCTION', employerCost: false })).toBe('RETENCION_JUDICIAL');
    expect(groupOf(concepts.get('SIS_EMPLEADOR')!, { conceptType: 'DEDUCTION', employerCost: true })).toBe('APORTE_EMPLEADOR');
  });

  it('cuadra Debe = Haber y el saldo de líquidos por pagar iguala la suma de líquidos', () => {
    const j = buildJournal(base());
    expect(j.totalDebit).toBe(j.totalCredit);
    expect(j.totalDebit).toBe(900_000 + 50_000 + 100_000 + 5_000 + 60_000 + 15_000 + 600_000 + 100_000 + 10_000);
    expect(j.netFromResults).toBe(1_285_000);
    expect(j.netFromJournal).toBe(1_285_000);
    expect(j.readyForPosting).toBe(true);
    expect(j.issues).toEqual([]);
  });

  it('cada concepto genera dos líneas (no una) y el informativo no genera asiento', () => {
    const j = buildJournal(base({ results: [r1] }));
    expect(j.lines.some((l) => l.conceptCodes.includes('LICENCIA_MEDICA_DIAS'))).toBe(false);
    const sis = j.lines.filter((l) => l.conceptCodes.includes('SIS_EMPLEADOR'));
    expect(sis.map((l) => `${l.side}:${l.transitAccountCode}`).sort()).toEqual(['DEBE:T-SIS-G', 'HABER:T-SIS-P']);
    const afp = j.lines.filter((l) => l.conceptCodes.includes('AFP'));
    expect(afp.find((l) => l.transitAccountCode === 'T-AFP')!.side).toBe('HABER');
    expect(afp.find((l) => l.transitAccountCode === 'T-LIQ')!.side).toBe('DEBE');
  });

  it('agrupa varios conceptos en una misma cuenta y respeta la imputación por centro de costo y por trabajador', () => {
    const j = buildJournal(base());
    const gasto = j.lines.filter((l) => l.transitAccountCode === 'T-GASTO');
    expect(gasto.map((l) => `${l.costCenterId}:${l.amount}:${l.financialAccountCode}`).sort()).toEqual(['CC1:50000:F-5101', 'CC1:900000:F-5101', 'CC2:600000:F-5102']);
    expect(gasto.find((l) => l.groupCode === 'HABER_IMPONIBLE' && l.costCenterId === 'CC1')!.conceptCodes).toEqual(['GRATIFICACION', 'SUELDO_BASE']);
    expect(j.lines.filter((l) => l.transitAccountCode === 'T-LIQ').every((l) => l.employeeId && !l.costCenterId)).toBe(true);
    expect(j.lines.filter((l) => l.transitAccountCode === 'T-AFP').every((l) => !l.employeeId && !l.costCenterId)).toBe(true);
  });

  it('concepto sin asociación: no bloquea, queda pendiente e impide declarar listo', () => {
    const rules = new Map(allRules); rules.delete('SIN_2200');
    const j = buildJournal(base({ rules }));
    expect(j.isBalanced).toBe(true);
    expect(j.pendingConcepts).toEqual(['SIN_2200']);
    expect(j.lines.find((l) => l.conceptCodes.includes('SIN_2200') && l.side === 'HABER')!.pendingReason).toBe('SIN_CUENTA_TRANSITO');
    expect(j.readyForPosting).toBe(false);
  });

  it('aporte del empleador sin contrapartida: pendiente', () => {
    const rules = new Map(allRules); rules.set('SIS_EMPLEADOR', { id: 'x', conceptId: 'SIS_EMPLEADOR', transitAccountId: 'T-SIS-G', counterpartAccountId: null });
    const j = buildJournal(base({ rules }));
    expect(j.lines.some((l) => l.pendingReason === 'SIN_CONTRAPARTIDA')).toBe(true);
    expect(j.readyForPosting).toBe(false);
  });

  it('sin cuenta financiera mapeada: cuadra pero no queda listo para contabilizar', () => {
    const j = buildJournal(base({ resolveFinancial: fin({ 'T-GASTO': 'F-5101' }) }));
    expect(j.isBalanced).toBe(true);
    expect(j.pendingFinancialLines).toBeGreaterThan(0);
    expect(j.readyForPosting).toBe(false);
  });

  it('corrección: contabiliza solo la diferencia (con inversión de lados si disminuye)', () => {
    const corr: ResultIn = { ...result('R1b', 'E1', 'CC1', 765_000, [D('SUELDO_BASE', 780_000), D('GRATIFICACION', 100_000), D('COLACION', 50_000), D('AFP', 100_000), D('SIN_2200', 5_000), D('RJ_PENSION_ALIMENTOS', 60_000), D('SIS_EMPLEADOR', 15_000, { employerCost: true })]), parent: { netAmount: r1.netAmount, contracts: r1.contracts, details: r1.details } };
    const j = buildJournal(base({ results: [corr] }));
    expect(j.lines.map((l) => `${l.side}:${l.transitAccountCode}:${l.amount}`).sort()).toEqual(['DEBE:T-LIQ:20000', 'HABER:T-GASTO:20000']);
    expect(j.netFromResults).toBe(-20_000);
    expect(j.netFromJournal).toBe(-20_000);
    expect(j.readyForPosting).toBe(true);
  });

  it('es determinista (misma huella con las mismas entradas)', () => {
    expect(buildJournal(base()).fingerprint).toBe(buildJournal(base()).fingerprint);
    const rules = new Map(allRules); rules.delete('AFP');
    expect(buildJournal(base({ rules })).fingerprint).not.toBe(buildJournal(base()).fingerprint);
  });

  it('sin cuenta de líquidos por pagar: lo informa como pendiente', () => {
    const j = buildJournal(base({ liquidAccountId: null }));
    expect(j.netFromJournal).toBeNull();
    expect(j.readyForPosting).toBe(false);
    expect(j.issues.join(' ')).toMatch(/Remuneraciones líquidas por pagar/);
  });
});
