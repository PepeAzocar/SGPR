import {
  canonicalNumber,
  clampToContract,
  contractTimeline,
  knownAt,
  layered,
  overlapConflicts,
  planReconcile,
  rowSegment,
  validOn,
  valueOn,
  type ContractSource,
  type ExistingRecord,
  type ItemRules,
  type PlannedSegment,
  type Provenance,
} from './timeline.js';
import { withoutSameDayReplaced } from './payroll-data-sources.service.js';

const contract = (over: Partial<ContractSource> = {}): ContractSource => ({
  id: 'K1', employeeId: 'E1', legalEntityId: 'LE1', laborRegimeId: 'CT', contractTypeId: 'IND', staffCategoryId: 'ADM',
  positionId: 'P1', costCenterId: 'CC1', startDate: '2026-01-01', endDate: null, baseSalary: '1000000.00', weeklyHours: 44, ...over,
});
const event = (day: string, field: string, value: string, createdAt = 1, id = `ev-${day}-${field}`) => ({
  eventId: id, changeId: `ch-${id}`, fieldCode: field, newValue: value, newReferenceId: null, effectiveDate: day, createdAt,
});
const salary = (segs: PlannedSegment[]) => segs.filter((s) => s.itemCode === 'CTR.SUELDO_BASE').map((s) => [s.validFrom, s.validTo, s.value.value, s.origin]);

const rules: Record<string, ItemRules> = Object.fromEntries(
  ['CTR.EMPLEADOR', 'CTR.REGIMEN', 'CTR.CALIDAD', 'CTR.ESTAMENTO', 'CTR.POSICION', 'CTR.CENTRO_COSTO', 'CTR.AREA', 'PRE.AFP']
    .map((code) => [code, { code, valueType: 'REFERENCE', storage: 'COMMON', isActive: true, minValue: null, maxValue: null, maxLength: null, allowedValues: [] } as ItemRules])
    .concat([
      ['CTR.SUELDO_BASE', { code: 'CTR.SUELDO_BASE', valueType: 'DECIMAL', storage: 'COMMON', isActive: true, minValue: '0', maxValue: null, maxLength: null, allowedValues: [] }],
      ['CTR.JORNADA_SEMANAL', { code: 'CTR.JORNADA_SEMANAL', valueType: 'INTEGER', storage: 'COMMON', isActive: true, minValue: '1', maxValue: '168', maxLength: null, allowedValues: [] }],
      ['CTR.FECHA_INICIO', { code: 'CTR.FECHA_INICIO', valueType: 'DATE', storage: 'COMMON', isActive: true, minValue: null, maxValue: null, maxLength: null, allowedValues: [] }],
      ['CTR.FECHA_TERMINO', { code: 'CTR.FECHA_TERMINO', valueType: 'DATE', storage: 'COMMON', isActive: true, minValue: null, maxValue: null, maxLength: null, allowedValues: [] }],
      ['PRE.FONDO', { code: 'PRE.FONDO', valueType: 'TEXT', storage: 'COMMON', isActive: true, minValue: null, maxValue: null, maxLength: 1, allowedValues: ['A', 'B', 'C', 'D', 'E'] }],
    ]),
);

const asExisting = (segs: PlannedSegment[]): ExistingRecord[] => segs.map((s, i) => ({ id: `r${i}`, ...s }));

describe('vigencias del contrato (clase CTR)', () => {
  it('sin cambios: cada atributo rige todo el contrato', () => {
    const segs = contractTimeline(contract({ endDate: '2026-12-31' }), [], [], { P1: 'D1' });
    expect(salary(segs)).toEqual([['2026-01-01', '2026-12-31', '1000000', 'CONTRACT']]);
    expect(valueOn(segs, 'CTR.AREA', '2026-06-01')?.value.value).toBe('D1');
    expect(valueOn(segs, 'CTR.FECHA_TERMINO', '2026-06-01')?.value.value).toBe('2026-12-31');
  });

  it('cambio de sueldo a mitad de mes: tramos contiguos sin traslape y el contrato no se reescribe', () => {
    const c = contract();
    const segs = contractTimeline(c, [], [event('2026-03-16', 'BASE_SALARY', '1200000')], {});
    expect(salary(segs)).toEqual([
      ['2026-01-01', '2026-03-15', '1000000', 'CONTRACT'],
      ['2026-03-16', null, '1200000', 'EMPLOYEE_EVENT'],
    ]);
    expect(valueOn(segs, 'CTR.SUELDO_BASE', '2026-03-15')?.value.value).toBe('1000000');
    expect(valueOn(segs, 'CTR.SUELDO_BASE', '2026-03-16')?.value.value).toBe('1200000');
    expect(c.baseSalary).toBe('1000000.00');
  });

  it('un anexo con término vuelve al valor anterior al vencer; a igual fecha prevalece el registrado después', () => {
    const annex = { id: 'av1', annexId: 'A1', imputationTarget: 'CONTRACT_WEEKLY_HOURS', newValue: '30', newReferenceId: null, effectiveFrom: '2026-02-01', effectiveTo: '2026-02-28', createdAt: 5 };
    const segs = contractTimeline(contract(), [annex], [event('2026-02-01', 'WEEKLY_HOURS', '40', 1)], {});
    const hours = segs.filter((s) => s.itemCode === 'CTR.JORNADA_SEMANAL').map((s) => [s.validFrom, s.validTo, s.value.value]);
    expect(hours).toEqual([['2026-01-01', '2026-01-31', '44'], ['2026-02-01', '2026-02-28', '30'], ['2026-03-01', null, '40']]);
  });

  it('el área sigue a la posición vigente (anexo de cambio de posición)', () => {
    const annex = { id: 'av2', annexId: 'A2', imputationTarget: 'CONTRACT_POSITION', newValue: null, newReferenceId: 'P2', effectiveFrom: '2026-05-01', effectiveTo: null, createdAt: 1 };
    const segs = contractTimeline(contract(), [annex], [], { P1: 'D1', P2: 'D2' });
    expect(valueOn(segs, 'CTR.AREA', '2026-04-30')?.value.value).toBe('D1');
    expect(valueOn(segs, 'CTR.AREA', '2026-05-01')?.value.value).toBe('D2');
  });

  it('los cambios fuera del contrato se acotan a su vigencia; valores inválidos se ignoran', () => {
    const segs = contractTimeline(contract({ startDate: '2026-03-01', endDate: '2026-06-30' }), [], [
      event('2026-01-01', 'BASE_SALARY', '900000'), event('2026-07-01', 'BASE_SALARY', '2000000'), event('2026-04-01', 'BASE_SALARY', 'abc'),
    ], {});
    expect(salary(segs)).toEqual([['2026-03-01', '2026-06-30', '900000', 'EMPLOYEE_EVENT']]);
    expect(clampToContract({ startDate: '2026-03-01', endDate: '2026-06-30' }, '2026-12-01')).toBe('2026-06-30');
  });

  it('dos contratos de estamentos distintos coexisten: son sujetos distintos sin conflicto', () => {
    const a = contractTimeline(contract({ id: 'K1', staffCategoryId: 'ADM' }), [], [], {});
    const b = contractTimeline(contract({ id: 'K2', staffCategoryId: 'TEC', baseSalary: '500000' }), [], [], {});
    expect(overlapConflicts([...a, ...b])).toEqual([]);
    expect(valueOn(b, 'CTR.SUELDO_BASE', '2026-02-01')?.contractId).toBe('K2');
  });

  it('capas: sin base y sin cambios no genera tramos', () => {
    expect(layered({ from: '2026-01-01', to: null }, null, [])).toEqual([]);
    expect(canonicalNumber('001200000.500')).toBe('1200000.5');
    expect(canonicalNumber('1.200.000')).toBeNull();
  });
});

describe('conciliación idempotente', () => {
  it('recargar lo mismo no inserta ni supera nada', () => {
    const planned = contractTimeline(contract(), [], [], { P1: 'D1' });
    const plan = planReconcile(planned, asExisting(planned), rules);
    expect(plan.insert).toEqual([]);
    expect(plan.supersede).toEqual([]);
    expect(plan.keep).toHaveLength(planned.length);
  });

  it('un nuevo evento supera solo el tramo afectado y conserva el resto; el nuevo tramo referencia al reemplazado', () => {
    const before = contractTimeline(contract(), [], [], {});
    const existing = asExisting(before);
    const after = contractTimeline(contract(), [], [event('2026-03-16', 'BASE_SALARY', '1200000')], {});
    const plan = planReconcile(after, existing, rules);
    const old = existing.find((e) => e.itemCode === 'CTR.SUELDO_BASE')!;
    expect(plan.supersede.map((s) => s.id)).toEqual([old.id]);
    expect(plan.insert.map((i) => [i.validFrom, i.validTo, i.replacesId])).toEqual([['2026-01-01', '2026-03-15', old.id], ['2026-03-16', null, old.id]]);
    expect(plan.keep).toHaveLength(existing.length - 1);
  });

  it('anular el evento restituye el valor del contrato superando los tramos del evento', () => {
    const withEvent = asExisting(contractTimeline(contract(), [], [event('2026-03-16', 'BASE_SALARY', '1200000')], {}));
    const plan = planReconcile(contractTimeline(contract(), [], [], {}), withEvent, rules);
    expect(plan.supersede).toHaveLength(2);
    expect(plan.insert.map((i) => [i.validFrom, i.validTo, i.value.value])).toEqual([['2026-01-01', null, '1000000']]);
  });

  it('vigencias traslapadas: se informan con sus vigencias y los días ambiguos quedan sin valor', () => {
    const prov = (id: string): Provenance => ({ origin: 'AFP_AFFILIATION', sourceTable: 'EmployeeAfp', sourceId: id, sourceEventType: null, sourceEventId: null });
    const subject = { employeeId: 'E1', contractId: null, legalEntityId: null };
    const planned = [
      ...rowSegment('PRE.AFP', subject, '2026-01-01', null, { kind: 'ref', value: 'AFP1' }, prov('a1')),
      ...rowSegment('PRE.AFP', subject, '2026-06-01', null, { kind: 'ref', value: 'AFP2' }, prov('a2')),
    ];
    const plan = planReconcile(planned, [], rules);
    expect(plan.conflicts[0].message).toMatch(/EmployeeAfp a1 \[2026-01-01 a vigente\] y EmployeeAfp a2 \[2026-06-01 a vigente\] se superponen del 2026-06-01 a vigente/);
    // Desde el 01-06 ambas rigen: ninguna se elige. Antes, solo a1 es válida y se integra.
    expect(plan.insert.map((i) => [i.sourceId, i.validFrom, i.validTo])).toEqual([['a1', '2026-01-01', '2026-05-31']]);
  });

  it('INT-001: un traslape de un día no impide integrar la cuenta corregida', () => {
    // Cuenta antigua 01-01..01-01, segunda 01-01..30-09 (traslapan el 01-01) y la corregida desde 01-10.
    const prov = (id: string): Provenance => ({ origin: 'BANK_ACCOUNT', sourceTable: 'EmployeeBankAccount', sourceId: id, sourceEventType: null, sourceEventId: null });
    const s = { employeeId: 'E1', contractId: null, legalEntityId: null };
    const planned = [
      ...rowSegment('PRE.AFP', s, '2026-01-01', '2026-01-01', { kind: 'ref', value: 'old' }, prov('old')),
      ...rowSegment('PRE.AFP', s, '2026-01-01', '2026-09-30', { kind: 'ref', value: 'second' }, prov('second')),
      ...rowSegment('PRE.AFP', s, '2026-10-01', null, { kind: 'ref', value: 'fixed' }, prov('fixed')),
    ];
    const plan = planReconcile(planned, [], rules);
    expect(plan.conflicts).toHaveLength(1);
    expect(plan.conflicts[0].message).toMatch(/se superponen del 2026-01-01 a 2026-01-01.*Días sin valor hasta regularizar: 2026-01-01 a 2026-01-01/);
    expect(plan.insert.map((i) => [i.sourceId, i.validFrom, i.validTo])).toEqual([['second', '2026-01-02', '2026-09-30'], ['fixed', '2026-10-01', null]]);
  });

  it('INT-001: sin traslapes no hay incidencia (origen regularizado)', () => {
    const prov = (id: string): Provenance => ({ origin: 'BANK_ACCOUNT', sourceTable: 'EmployeeBankAccount', sourceId: id, sourceEventType: null, sourceEventId: null });
    const s = { employeeId: 'E1', contractId: null, legalEntityId: null };
    const plan = planReconcile([
      ...rowSegment('PRE.AFP', s, '2026-01-01', '2026-09-30', { kind: 'ref', value: 'second' }, prov('second')),
      ...rowSegment('PRE.AFP', s, '2026-10-01', null, { kind: 'ref', value: 'fixed' }, prov('fixed')),
    ], [], rules);
    expect(plan.conflicts).toEqual([]);
    expect(plan.insert).toHaveLength(2);
  });

  it('un valor que no cumple las reglas del elemento se informa y no se carga', () => {
    const subject = { employeeId: 'E1', contractId: null, legalEntityId: null };
    const prov: Provenance = { origin: 'AFP_AFFILIATION', sourceTable: 'EmployeeAfp', sourceId: 'a1', sourceEventType: null, sourceEventId: null };
    const plan = planReconcile(rowSegment('PRE.FONDO', subject, '2026-01-01', null, { kind: 'text', value: 'Z' }, prov), [], rules);
    expect(plan.conflicts[0].message).toMatch(/no permitido/);
    expect(plan.insert).toEqual([]);
  });
});

describe('consulta histórica (vigente a la fecha y conocido al corte)', () => {
  const t = (s: string) => new Date(s);
  const rows = [
    { id: 'v1', validFrom: t('2026-01-01'), validTo: null, recordedAt: t('2026-01-05T10:00:00Z'), supersededAt: t('2026-03-20T09:00:00Z') },
    { id: 'v2a', validFrom: t('2026-01-01'), validTo: t('2026-03-15'), recordedAt: t('2026-03-20T09:00:00Z'), supersededAt: null },
    { id: 'v2b', validFrom: t('2026-03-16'), validTo: null, recordedAt: t('2026-03-20T09:00:00Z'), supersededAt: null },
  ];
  it('con corte anterior al registro del cambio se lee lo que se sabía entonces', () => {
    expect(validOn(knownAt(rows, t('2026-03-19T00:00:00Z')), '2026-03-31').map((r) => r.id)).toEqual(['v1']);
  });
  it('con corte posterior se lee el tramo nuevo, y la historia anterior sigue disponible', () => {
    expect(validOn(knownAt(rows, t('2026-03-21T00:00:00Z')), '2026-03-31').map((r) => r.id)).toEqual(['v2b']);
    expect(validOn(knownAt(rows, t('2026-03-21T00:00:00Z')), '2026-03-10').map((r) => r.id)).toEqual(['v2a']);
  });
  it('en el instante exacto del reemplazo rige el registro nuevo, nunca ambos', () => {
    expect(validOn(knownAt(rows, t('2026-03-20T09:00:00Z')), '2026-03-31').map((r) => r.id)).toEqual(['v2b']);
  });
});

describe('reemplazo en el registro (INT-001)', () => {
  const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
  const row = (id: string, status: string, from: string, to: string | null, created: string) => ({ id, status, effectiveFrom: d(from), effectiveTo: to ? d(to) : null, createdAt: new Date(created) });

  it('excluye la anterior cerrada [D a D] por una registrada después que rige desde D', () => {
    const rows = [row('old', 'FINISHED', '2026-01-01', '2026-01-01', '2026-09-02T21:18:41Z'), row('new', 'FINISHED', '2026-01-01', '2026-09-30', '2026-09-02T21:19:15Z'), row('oct', 'ACTIVE', '2026-10-01', null, '2026-10-21T15:26:33Z')];
    expect(withoutSameDayReplaced(rows).map((r) => r.id)).toEqual(['new', 'oct']);
  });

  it('conserva los traslapes reales y las vigencias de un día que nadie reemplazó', () => {
    const overlap = [row('a', 'ACTIVE', '2026-01-01', null, '2026-01-01T10:00:00Z'), row('b', 'ACTIVE', '2026-03-01', null, '2026-03-01T10:00:00Z')];
    expect(withoutSameDayReplaced(overlap)).toHaveLength(2);
    const oneDay = [row('a', 'FINISHED', '2026-01-01', '2026-01-01', '2026-01-01T10:00:00Z'), row('b', 'ACTIVE', '2026-01-02', null, '2026-01-02T10:00:00Z')];
    expect(withoutSameDayReplaced(oneDay)).toHaveLength(2);
    const olderSuccessor = [row('a', 'FINISHED', '2026-01-01', '2026-01-01', '2026-02-01T10:00:00Z'), row('b', 'ACTIVE', '2026-01-01', null, '2026-01-01T10:00:00Z')];
    expect(withoutSameDayReplaced(olderSuccessor)).toHaveLength(2);
  });
});
