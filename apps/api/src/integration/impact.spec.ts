import { affectedProcesses, changedRanges, decide, processTreatment, type ProcessRef } from './impact.js';
import { contractTimeline, planReconcile, type ContractSource, type ExistingRecord, type ItemRules, type PlannedSegment } from '../payroll-data/timeline.js';

const contract = (over: Partial<ContractSource> = {}): ContractSource => ({
  id: 'K1', employeeId: 'E1', legalEntityId: 'LE1', laborRegimeId: 'CT', contractTypeId: 'IND', staffCategoryId: 'ADM',
  positionId: 'P1', costCenterId: 'CC1', startDate: '2026-01-01', endDate: null, baseSalary: '1000000', weeklyHours: 44, ...over,
});
const rule = (code: string, valueType: ItemRules['valueType']): ItemRules => ({ code, valueType, storage: 'COMMON', isActive: true, minValue: null, maxValue: null, maxLength: null, allowedValues: [] });
const rules: Record<string, ItemRules> = Object.fromEntries([
  ...['CTR.EMPLEADOR', 'CTR.REGIMEN', 'CTR.CALIDAD', 'CTR.ESTAMENTO', 'CTR.POSICION', 'CTR.CENTRO_COSTO', 'CTR.AREA'].map((c) => [c, rule(c, 'REFERENCE')]),
  ['CTR.SUELDO_BASE', rule('CTR.SUELDO_BASE', 'DECIMAL')], ['CTR.JORNADA_SEMANAL', rule('CTR.JORNADA_SEMANAL', 'INTEGER')],
  ['CTR.FECHA_INICIO', rule('CTR.FECHA_INICIO', 'DATE')], ['CTR.FECHA_TERMINO', rule('CTR.FECHA_TERMINO', 'DATE')],
]);
const asExisting = (segs: PlannedSegment[]): ExistingRecord[] => segs.map((s, i) => ({ id: `r${i}`, ...s }));
const raise = (day: string, value: string) => ({ eventId: `e-${day}`, changeId: `c-${day}`, fieldCode: 'BASE_SALARY', newValue: value, newReferenceId: null, effectiveDate: day, createdAt: 1 });

const periods = [{ id: 'P09', year: 2026, month: 9 }, { id: 'P10', year: 2026, month: 10 }, { id: 'P11', year: 2026, month: 11 }];
const proc = (id: string, period: string, status: ProcessRef['status']): ProcessRef => ({ id, legalEntityId: 'LE1', laborRegimeId: 'CT', payrollPeriodId: period, status });
const scope = [{ id: 'K1', employeeId: 'E1', legalEntityId: 'LE1', laborRegimeId: 'CT', startDate: '2026-01-01', endDate: null }];

describe('impacto efectivo de un plan', () => {
  it('solo cuentan los días cuyo valor cambia, conservando la fecha efectiva', () => {
    const existing = asExisting(contractTimeline(contract(), [], [], {}));
    const plan = planReconcile(contractTimeline(contract(), [], [raise('2026-10-15', '1200000')], {}), existing, rules);
    expect(changedRanges(existing, plan).map((r) => [r.itemCode, r.from, r.to])).toEqual([['CTR.SUELDO_BASE', '2026-10-15', null]]);
  });
  it('sin cambios no hay impacto', () => {
    const segs = contractTimeline(contract(), [], [], {});
    expect(changedRanges(asExisting(segs), planReconcile(segs, asExisting(segs), rules))).toEqual([]);
  });
  it('un contrato nuevo impacta desde su inicio', () => {
    const plan = planReconcile(contractTimeline(contract({ startDate: '2026-09-10' }), [], [], {}), [], rules);
    const r = changedRanges([], plan);
    expect(r.every((x) => x.from >= '2026-09-10')).toBe(true);
    expect(r.find((x) => x.itemCode === 'CTR.SUELDO_BASE')?.from).toBe('2026-09-10');
  });
});

describe('procesos alcanzados', () => {
  const ranges = [{ itemCode: 'CTR.SUELDO_BASE', subject: { employeeId: 'E1', contractId: 'K1', legalEntityId: null }, from: '2026-10-15', to: null }];
  it('un cambio desde el 15-10 alcanza octubre y noviembre, no septiembre', () => {
    const hits = affectedProcesses(ranges, scope, periods, [proc('S', 'P09', 'CLOSED'), proc('O', 'P10', 'INTEGRATION_OPEN'), proc('N', 'P11', 'PLANNED')]);
    expect(hits.map((h) => [h.processId, h.from, h.to])).toEqual([['O', '2026-10-15', '2026-10-31'], ['N', '2026-11-01', '2026-11-30']]);
  });
  it('otro empleador o régimen no se ve alcanzado', () => {
    expect(affectedProcesses(ranges, scope, periods, [{ ...proc('X', 'P10', 'INTEGRATION_OPEN'), laborRegimeId: 'HON' }])).toEqual([]);
  });
  it('antecedentes del colaborador alcanzan los procesos de cada contrato vigente en esos días', () => {
    const r = [{ itemCode: 'PRE.AFP', subject: { employeeId: 'E1', contractId: null, legalEntityId: null }, from: '2026-09-01', to: '2026-09-30' }];
    const two = [...scope, { id: 'K2', employeeId: 'E1', legalEntityId: 'LE1', laborRegimeId: 'HON', startDate: '2026-01-01', endDate: null }];
    const hits = affectedProcesses(r, two, periods, [proc('S', 'P09', 'CLOSED'), { ...proc('SH', 'P09', 'CALCULATED'), laborRegimeId: 'HON' }]);
    expect(hits.map((h) => h.processId).sort()).toEqual(['S', 'SH']);
  });
});

describe('decisión de integración', () => {
  const procs = new Map([['S', proc('S', 'P09', 'CLOSED')], ['O', proc('O', 'P10', 'CALCULATION_OPEN')], ['N', proc('N', 'P11', 'PLANNED')]]);
  const hit = (processId: string) => ({ processId, itemCode: 'CTR.SUELDO_BASE', subject: { employeeId: 'E1', contractId: 'K1', legalEntityId: null }, from: '2026-10-01', to: '2026-10-31' });
  it('tratamiento por estado: cerrado → retroactivo, planificado → libre, en curso → puerta', () => {
    expect([processTreatment('CLOSED'), processTreatment('PLANNED'), processTreatment('CALCULATED')]).toEqual(['RETRO', 'FREE', 'GATED']);
  });
  it('puerta cerrada: se retiene sin aplicar', () => {
    const d = decide(true, false, [hit('O')], procs, new Map([['O', { allowed: false, reasons: ['Integración: la ventana cerró el 2026-10-20'] }]]));
    expect([d.apply, d.classification, d.heldProcessIds]).toEqual([false, 'HELD_WINDOW_CLOSED', ['O']]);
  });
  it('puerta abierta: se integra', () => {
    expect(decide(true, false, [hit('O')], procs, new Map([['O', { allowed: true, reasons: [] }]])).classification).toBe('INTEGRABLE');
  });
  it('alcanza una nómina cerrada: se integra como retroactiva y se identifica el proceso', () => {
    const d = decide(true, false, [hit('S'), hit('O')], procs, new Map([['O', { allowed: true, reasons: [] }]]));
    expect([d.apply, d.classification, d.retroHits.map((h) => h.processId)]).toEqual([true, 'RETROACTIVE', ['S']]);
  });
  it('nómina cerrada + puerta en curso cerrada: se retiene (no se integra a medias)', () => {
    expect(decide(true, false, [hit('S'), hit('O')], procs, new Map([['O', { allowed: false, reasons: ['x'] }]])).apply).toBe(false);
  });
  it('solo períodos futuros o sin proceso: válida, no aplicable al período en curso', () => {
    expect(decide(true, false, [hit('N')], procs, new Map()).classification).toBe('NOT_CURRENT_PERIOD');
    expect(decide(true, false, [], procs, new Map()).classification).toBe('NOT_CURRENT_PERIOD');
  });
  it('sin cambios: sin efecto en Nómina; con conflictos: inválida', () => {
    expect(decide(false, false, [], procs, new Map()).classification).toBe('NO_PAYROLL_EFFECT');
    expect(decide(false, true, [], procs, new Map()).classification).toBe('INVALID');
  });
});
