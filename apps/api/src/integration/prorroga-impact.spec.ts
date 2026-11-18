import { describe, expect, it } from 'vitest';
import { affectedProcesses, boundaryImpact, changedRanges, widenWithIntegrated, type ProcessRef } from './impact.js';
import { contractTimeline, planReconcile, type ContractSource, type ExistingRecord, type ItemRules, type PlannedSegment } from '../payroll-data/timeline.js';
import { contractChangeSpan } from '../contracts/contract-change-span.js';

// PRORROGA-FE: el impacto de modificar el término o el inicio se mide por comparación temporal de los
// valores anterior y nuevo (días cuya cobertura cambia), no sobre todo el contrato.
const contract = (over: Partial<ContractSource> = {}): ContractSource => ({
  id: 'K1', employeeId: 'E1', legalEntityId: 'LE1', laborRegimeId: 'CT', contractTypeId: 'PF', staffCategoryId: 'ADM',
  positionId: 'P1', costCenterId: 'CC1', startDate: '2026-01-01', endDate: '2026-12-31', baseSalary: '1000000', weeklyHours: 44, ...over,
});
const rule = (code: string, valueType: ItemRules['valueType']): ItemRules => ({ code, valueType, storage: 'COMMON', isActive: true, minValue: null, maxValue: null, maxLength: null, allowedValues: [] });
const rules: Record<string, ItemRules> = Object.fromEntries([
  ...['CTR.EMPLEADOR', 'CTR.REGIMEN', 'CTR.CALIDAD', 'CTR.ESTAMENTO', 'CTR.POSICION', 'CTR.CENTRO_COSTO', 'CTR.AREA'].map((c) => [c, rule(c, 'REFERENCE')]),
  ['CTR.SUELDO_BASE', rule('CTR.SUELDO_BASE', 'DECIMAL')], ['CTR.JORNADA_SEMANAL', rule('CTR.JORNADA_SEMANAL', 'INTEGER')],
  ['CTR.FECHA_INICIO', rule('CTR.FECHA_INICIO', 'DATE')], ['CTR.FECHA_TERMINO', rule('CTR.FECHA_TERMINO', 'DATE')],
]);
const asExisting = (segs: PlannedSegment[]): ExistingRecord[] => segs.map((s, i) => ({ id: `r${i}`, ...s }));
const impact = (before: ContractSource, after: ContractSource) => {
  const existing = asExisting(contractTimeline(before, [], [], {}));
  return changedRanges(existing, planReconcile(contractTimeline(after, [], [], {}), existing, rules));
};
const span = (ranges: ReturnType<typeof impact>) => ({ from: ranges.map((r) => r.from).sort()[0], to: ranges.some((r) => r.to === null) ? null : ranges.map((r) => r.to!).sort().at(-1) });
const periods = [{ id: 'P10', year: 2026, month: 10 }, { id: 'P01', year: 2027, month: 1 }];
const closedOct: ProcessRef[] = [{ id: 'OCT', legalEntityId: 'LE1', laborRegimeId: 'CT', payrollPeriodId: 'P10', status: 'CLOSED' }];
const scope = (endDate: string | null) => [{ id: 'K1', employeeId: 'E1', legalEntityId: 'LE1', laborRegimeId: 'CT', startDate: '2026-01-01', endDate }];
const D = (d: string) => new Date(`${d}T00:00:00.000Z`);

describe('PRORROGA-FE impacto de los límites del contrato', () => {
  it('A. prórroga futura (31-12-2026 → 30-06-2027): solo 2027-01-01..2027-06-30; no alcanza octubre cerrado', () => {
    const r = impact(contract(), contract({ endDate: '2027-06-30' }));
    expect(span(r)).toEqual({ from: '2027-01-01', to: '2027-06-30' });
    expect(r.find((x) => x.itemCode === 'CTR.FECHA_TERMINO')).toMatchObject({ from: '2027-01-01', to: '2027-06-30' });
    expect(affectedProcesses(r, scope('2027-06-30'), periods, closedOct)).toEqual([]);
  });
  it('B. prórroga que cambia un período cerrado (término 30-09 → 31-12): impacta desde 01-10 y alcanza octubre', () => {
    const r = impact(contract({ endDate: '2026-09-30' }), contract({ endDate: '2026-12-31' }));
    expect(span(r)).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(affectedProcesses(r, scope('2026-12-31'), periods, closedOct).map((h) => h.processId)).toContain('OCT');
  });
  it('C. rectificación retroactiva del inicio (01-01 → 15-03): impacta solo 01-01..14-03', () => {
    const r = impact(contract(), contract({ startDate: '2026-03-15' }));
    expect(span(r)).toEqual({ from: '2026-01-01', to: '2026-03-14' });
  });
  it('D. término anticipado sin otro cambio (31-12 → 30-11): solo 01-12..31-12', () => {
    const r = impact(contract(), contract({ endDate: '2026-11-30' }));
    expect(span(r)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });
  it('D2. de plazo fijo a indefinido: desde el día siguiente al término anterior, sin fin', () => {
    expect(span(impact(contract(), contract({ endDate: null })))).toEqual({ from: '2027-01-01', to: null });
  });
  it('E. cambio con efecto remuneracional (sueldo en la modificación directa): todo el contrato, como antes', () => {
    const r = impact(contract(), contract({ baseSalary: '1200000' }));
    expect(r.find((x) => x.itemCode === 'CTR.SUELDO_BASE')).toMatchObject({ from: '2026-01-01', to: '2026-12-31' });
    expect(affectedProcesses(r, scope('2026-12-31'), periods, closedOct).map((h) => h.processId)).toContain('OCT');
  });
  it('sin cambio de límites no hay impacto propio', () => {
    expect(boundaryImpact('CTR.FECHA_TERMINO', { kind: 'date', value: '2026-12-31' }, { kind: 'date', value: '2026-12-31' })).toBeNull();
    expect(boundaryImpact('CTR.SUELDO_BASE', null, null)).toBeUndefined();
  });
});

describe('PRORROGA-FE Fecha Efectiva del evento de contracts.update', () => {
  const before = { startDate: D('2025-03-01'), endDate: D('2026-12-31') };
  it('prórroga: rige desde el día siguiente al término anterior, nunca desde el inicio original', () => {
    expect(contractChangeSpan(before, { ...before, endDate: D('2027-06-30') }, ['endDate'])).toEqual({ kind: 'TERMINO', from: D('2027-01-01'), to: D('2027-06-30') });
  });
  it('anticipación del término: desde el día siguiente al nuevo término', () => {
    expect(contractChangeSpan(before, { ...before, endDate: D('2026-11-30') }, ['endDate'])).toEqual({ kind: 'TERMINO', from: D('2026-12-01'), to: D('2026-12-31') });
  });
  it('a indefinido: sin fecha de fin', () => {
    expect(contractChangeSpan(before, { ...before, endDate: null }, ['endDate'])).toEqual({ kind: 'TERMINO', from: D('2027-01-01'), to: null });
  });
  it('rectificación del inicio: entre el inicio anterior y el nuevo', () => {
    expect(contractChangeSpan(before, { ...before, startDate: D('2025-02-01') }, ['startDate'])).toEqual({ kind: 'INICIO', from: D('2025-02-01'), to: D('2025-02-28') });
  });
  it('otros atributos (sueldo, jornada): desde el inicio del contrato', () => {
    expect(contractChangeSpan(before, { ...before, endDate: D('2027-06-30') }, ['endDate', 'baseSalary'])).toMatchObject({ kind: 'CONTRATO', from: D('2025-03-01') });
  });
  it('campos neutros o sin cambios: sin impacto', () => {
    expect(contractChangeSpan(before, before, ['notes']).kind).toBe('SIN_CAMBIO');
  });
});

describe('PRORROGA-FE casos límite', () => {
  it('un contrato nuevo conserva la regla general: su término no se trata como «antes indefinido»', () => {
    const plan = planReconcile(contractTimeline(contract({ startDate: '2026-02-01', endDate: '2026-05-31' }), [], [], {}), [], rules);
    const r = changedRanges([], plan);
    expect(r.find((x) => x.itemCode === 'CTR.FECHA_TERMINO')).toMatchObject({ from: '2026-02-01', to: '2026-05-31' });
    expect(r.every((x) => x.to !== null && x.to <= '2026-05-31')).toBe(true);
  });
  it('prórroga + cambio de sueldo vía evento futuro: cada elemento informa su propio intervalo', () => {
    const r = impact(contract(), contract({ endDate: '2027-03-31' }));
    expect(r.filter((x) => x.from < '2027-01-01')).toEqual([]);
  });
});

describe('PRORROGA-FE alcance con la vigencia anterior integrada', () => {
  const procs: ProcessRef[] = [{ id: 'OCT', legalEntityId: 'LE1', laborRegimeId: 'CT', payrollPeriodId: 'P10', status: 'CALCULATED' }];
  it('B. término anticipado dentro de octubre (indefinido → 20-10): los días 21..31 que se pierden alcanzan octubre', () => {
    const before = contract({ startDate: '2026-10-01', endDate: '9999-12-31' }), after = contract({ startDate: '2026-10-01', endDate: '2026-10-20' });
    const existing = asExisting(contractTimeline(before, [], [], {}));
    const r = changedRanges(existing, planReconcile(contractTimeline(after, [], [], {}), existing, rules));
    const origin = [{ id: 'K1', employeeId: 'E1', legalEntityId: 'LE1', laborRegimeId: 'CT', startDate: '2026-10-01', endDate: '2026-10-20' }];
    expect(affectedProcesses(r, origin, periods, procs)).toEqual([]); // defecto previo: solo con la vigencia nueva no se ve
    const widened = widenWithIntegrated(origin, existing);
    expect(widened[0].endDate).toBe('9999-12-31'); // la vigencia integrada anterior (indefinida)
    expect(affectedProcesses(r, widened, periods, procs).map((h) => [h.processId, h.from])).toContainEqual(['OCT', '2026-10-21']);
  });
  it('sin registros integrados (contrato nuevo) se usa la vigencia del origen', () => {
    const origin = [{ id: 'K9', employeeId: 'E1', legalEntityId: 'LE1', laborRegimeId: 'CT', startDate: '2027-01-01', endDate: null }];
    expect(widenWithIntegrated(origin, [])).toEqual(origin);
  });
});
