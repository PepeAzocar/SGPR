import { describe, expect, it } from 'vitest';
import { evaluateFormula, extractFunctions, FormulaError, NotVerifiableError } from '../payroll-formulas/formula-engine.js';
import { bindDataFunctions, temporalValues, type DataSnapshot, type FunctionCallTrace, type SnapshotRecord } from './data-functions.js';

let seq = 0;
const rec = (itemCode: string, value: SnapshotRecord['value'], validFrom: string, validTo: string | null, o: Partial<SnapshotRecord> = {}): SnapshotRecord =>
  ({ recordId: `r${++seq}`, itemCode, value, validFrom, validTo, contractId: itemCode.startsWith('CTR.') || itemCode.startsWith('ASI.') || itemCode.startsWith('BIE.') ? 'K1' : null, legalEntityId: null, instanceKey: null, ...o });

const base = (): SnapshotRecord[] => [
  rec('CTR.FECHA_INICIO', '2026-01-01', '2026-01-01', null),
  rec('CTR.REGIMEN', 'reg-ct', '2026-01-01', null),
  rec('CTR.CENTRO_COSTO', 'cc-atencion', '2026-01-01', null),
  rec('CTR.SUELDO_BASE', 900000, '2026-01-01', null),
  rec('ASI.MINUTOS_ATRASO', 0, '2026-10-01', '2026-10-31'),
  rec('ASI.DIAS_AUSENCIA', 2, '2026-10-01', '2026-10-31'),
  rec('IND.RECLAMOS', 20, '2026-09-01', '2026-09-30', { contractId: null, legalEntityId: 'LE', instanceKey: 'cc-atencion' }),
  rec('IND.RECLAMOS', 8, '2026-10-01', '2026-10-31', { contractId: null, legalEntityId: 'LE', instanceKey: 'cc-atencion' }),
];
const snap = (records: SnapshotRecord[]): DataSnapshot => ({ records, laborRegimeCodes: { 'reg-ct': 'CODIGO_TRABAJO' }, costCenterCodes: { 'cc-atencion': 'CC-ATENCION', 'cc-otro': 'CC-OTRO' } });
const run = (expr: string, records = base(), trace: FunctionCallTrace[] = []) =>
  evaluateFormula(expr, { variables: temporalValues('2026-10'), functions: bindDataFunctions(snap(records), trace) });

describe('lenguaje de fórmulas: textos y consultas externas', () => {
  it('compara códigos de texto con = y <> y rechaza aritmética con textos', () => {
    expect(evaluateFormula("'A' = 'A'", { variables: {} })).toBe(1);
    expect(evaluateFormula("'A' <> 'B'", { variables: {} })).toBe(1);
    expect(() => evaluateFormula("'A' + 1", { variables: {} })).toThrow(FormulaError);
    expect(extractFunctions("IF(TIENE_LICENCIA(PERIODO) = 0, ROUND(1), 0)")).toEqual(['TIENE_LICENCIA']);
  });
  it('palabras temporales del período', () => {
    expect(temporalValues('2026-10')).toEqual({ PERIODO: '2026-10', PERIODO_ANTERIOR: '2026-09', INICIO_PERIODO: '2026-10-01', FIN_PERIODO: '2026-10-31' });
    expect(temporalValues('2026-01').PERIODO_ANTERIOR).toBe('2025-12');
  });
});

describe('consultas especializadas a Clases de Datos', () => {
  it('contrato, régimen, centro de costo y sueldo', () => {
    expect(run('CONTRATO_VIGENTE(FIN_PERIODO)')).toBe(1);
    expect(run("REGIMEN_JURIDICO(FIN_PERIODO) = 'CODIGO_TRABAJO'")).toBe(1);
    expect(run("PERTENECE_CC('CC-ATENCION', FIN_PERIODO)")).toBe(1);
    expect(run("PERTENECE_CC('CC-OTRO', FIN_PERIODO)")).toBe(0);
    expect(run('SUELDO_BASE(FIN_PERIODO)')).toBe(900000);
  });

  it('licencias: clase de eventos (sin licencias = 0) y días dentro del período', () => {
    expect(run('TIENE_LICENCIA(PERIODO_ANTERIOR)')).toBe(0);
    const withLic = [...base(), rec('LIC.LICENCIA_MEDICA', 5, '2026-09-28', '2026-10-02', { instanceKey: 'L1' })];
    expect(run('DIAS_LICENCIA(PERIODO_ANTERIOR)', withLic)).toBe(3);
    expect(run('DIAS_LICENCIA(PERIODO)', withLic)).toBe(2);
    expect(run('TIENE_LICENCIA(PERIODO_ANTERIOR)', withLic)).toBe(1);
  });

  it('asistencia: declaración del período o NO VERIFICABLE (nunca 0)', () => {
    expect(run('MINUTOS_ATRASO(PERIODO)')).toBe(0);
    expect(() => run('MINUTOS_ATRASO(PERIODO_ANTERIOR)')).toThrow(NotVerifiableError);
    expect(run('DIAS_TRABAJADOS(PERIODO)')).toBe(28);
    expect(run('DIAS_CONTRATO(PERIODO)')).toBe(30);
  });

  it('indicador de reclamos: variación porcentual y casos no verificables', () => {
    expect(run("REDUCCION_RECLAMOS('CC-ATENCION', PERIODO)")).toBe(60);
    expect(() => run("REDUCCION_RECLAMOS('CC-OTRO', PERIODO)")).toThrow(/faltan los reclamos/);
    expect(() => run("REDUCCION_RECLAMOS('NO-EXISTE', PERIODO)")).toThrow(/inexistente/);
    const zero = base().map((r) => (r.itemCode === 'IND.RECLAMOS' && r.validFrom === '2026-09-01' ? { ...r, value: 0 } : r));
    expect(() => run("REDUCCION_RECLAMOS('CC-ATENCION', PERIODO)", zero)).toThrow(/no es calculable/);
  });

  it('bienios, cargas y capacitación sin antecedente: NO VERIFICABLE', () => {
    expect(() => run('BIENIOS_RECONOCIDOS(FIN_PERIODO)')).toThrow(NotVerifiableError);
    expect(() => run('CARGAS_RECONOCIDAS(FIN_PERIODO)')).toThrow(NotVerifiableError);
    expect(() => run("CURSO_APROBADO('C1', PERIODO)")).toThrow(NotVerifiableError);
    const more = [...base(), rec('BIE.BIENIOS', 3, '2026-01-01', null, { contractId: null }), rec('AFA.CARGAS', 2, '2026-01-01', null), rec('CAP.APROBADO', true, '2026-10-01', '2026-10-15', { instanceKey: 'C1' }), rec('CAP.HORAS', 12, '2026-10-01', '2026-10-15', { instanceKey: 'C1' })];
    expect(run('BIENIOS_RECONOCIDOS(FIN_PERIODO) + CARGAS_RECONOCIDAS(FIN_PERIODO)', more)).toBe(5);
    expect(run("CURSO_APROBADO('C1', PERIODO)", more)).toBe(1);
    expect(run('HORAS_CAPACITACION(PERIODO)', more)).toBe(12);
  });

  it('sin contrato vigente: NO VERIFICABLE; traza con los registros consultados', () => {
    const ended = base().concat(rec('CTR.FECHA_TERMINO', '2026-08-31', '2026-01-01', null));
    expect(run('CONTRATO_VIGENTE(FIN_PERIODO)', ended)).toBe(0);
    expect(() => run('SUELDO_BASE(FIN_PERIODO)', ended)).toThrow(/sin contrato vigente/);
    const trace: FunctionCallTrace[] = [];
    run("PERTENECE_CC('CC-ATENCION', FIN_PERIODO)", base(), trace);
    expect(trace[0]).toMatchObject({ function: 'PERTENECE_CC', result: 1 });
    expect(trace[0].records.map((r) => r.itemCode)).toContain('CTR.CENTRO_COSTO');
  });

  it('argumentos inválidos', () => {
    expect(() => run("SUELDO_BASE('31-10-2026')")).toThrow(/fecha inválida/);
    expect(() => run('DIAS_LICENCIA(FIN_PERIODO)')).toThrow(/Período inválido/);
  });
});

describe('factor de bienios (BIE-003)', () => {
  const factors = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [i, (i * 0.0625).toFixed(4)]));
  const withTables = (records: SnapshotRecord[], tables: DataSnapshot['bienniumFactors']) =>
    (expr: string, trace: FunctionCallTrace[] = []) => evaluateFormula(expr, { variables: temporalValues('2026-10'), functions: bindDataFunctions({ ...snap(records), bienniumFactors: tables }, trace) });
  const t1 = { id: 'T1', regimeCode: 'CODIGO_TRABAJO', version: 1, from: '2026-01-01', to: '2026-09-30', factors };
  const t2 = { id: 'T2', regimeCode: 'CODIGO_TRABAJO', version: 2, from: '2026-10-01', to: null, factors: { ...factors, 3: '0.2000' } };
  const bie = (n: number) => [...base(), rec('BIE.BIENIOS', n, '2026-01-01', null, { contractId: null })];

  it('régimen, bienios y versión vigentes a la fecha; traza de la tabla', () => {
    const trace: FunctionCallTrace[] = [];
    expect(withTables(bie(3), [t1, t2])('FACTOR_BIENIOS(FIN_PERIODO)', trace)).toBe(0.2);
    expect(trace[0].tables).toEqual([{ table: 'FACTOR_BIENIOS:CODIGO_TRABAJO', id: 'T2', version: 2, key: '3', value: '0.2000' }]);
    expect(trace[0].records.map((r) => r.itemCode)).toEqual(expect.arrayContaining(['CTR.REGIMEN', 'BIE.BIENIOS']));
    expect(withTables(bie(3), [t1, t2])("FACTOR_BIENIOS('2026-09-30')")).toBe(0.1875);
    expect(withTables(bie(3), [t1, t2])('SUELDO_BASE(FIN_PERIODO) * FACTOR_BIENIOS(FIN_PERIODO)')).toBe(180000);
  });
  it('contratos simultáneos: el factor es el del régimen del contrato evaluado (BIE-004)', () => {
    const recs = [...bie(3), rec('CTR.FECHA_INICIO', '2026-03-01', '2026-03-01', null, { contractId: 'K2' }), rec('CTR.REGIMEN', 'reg-19464', '2026-03-01', null, { contractId: 'K2' })];
    const s = { ...snap(recs), laborRegimeCodes: { 'reg-ct': 'CODIGO_TRABAJO', 'reg-19464': 'LEY_19464' }, bienniumFactors: [t2, { ...t2, id: 'T19', regimeCode: 'LEY_19464', factors: { ...factors, 3: '0.0900' } }] };
    const f = (contractId?: string) => evaluateFormula('FACTOR_BIENIOS(FIN_PERIODO)', { variables: temporalValues('2026-10'), functions: bindDataFunctions(s, [], { contractId }) });
    expect(f()).toBe(0.2);
    expect(f('K1')).toBe(0.2);
    expect(f('K2')).toBe(0.09);
    expect(() => evaluateFormula("FACTOR_BIENIOS('2026-02-15')", { variables: {}, functions: bindDataFunctions(s, [], { contractId: 'K2' }) })).toThrow(/contrato evaluado no está vigente/);
  });
  it('más de 15 bienios usa la posición 15', () => {
    expect(withTables(bie(17), [t2])('FACTOR_BIENIOS(FIN_PERIODO)')).toBe(0.9375);
  });
  it('sin bienios, sin tabla activa o de otro régimen: NO VERIFICABLE', () => {
    expect(() => withTables(base(), [t2])('FACTOR_BIENIOS(FIN_PERIODO)')).toThrow(/sin bienios integrados/);
    expect(() => withTables(bie(2), [t1])('FACTOR_BIENIOS(FIN_PERIODO)')).toThrow(/sin tabla de factores de bienios activa para CODIGO_TRABAJO/);
    expect(() => withTables(bie(2), [{ ...t2, regimeCode: 'LEY_19070' }])('FACTOR_BIENIOS(FIN_PERIODO)')).toThrow(NotVerifiableError);
    expect(() => withTables(bie(2), undefined)('FACTOR_BIENIOS(FIN_PERIODO)')).toThrow(NotVerifiableError);
  });
});
