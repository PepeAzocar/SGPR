import { describe, expect, it } from 'vitest';
import { bucketOf, calculationStale, circuitErrors, compareConcepts, nextApproval, wizardSteps, type CircuitLevel } from './correction-workflow.js';

const LEVELS: CircuitLevel[] = [
  { level: 1, label: 'Revisión', permissionCode: 'payroll.correction.review' },
  { level: 2, label: 'Aprobación', permissionCode: 'payroll.correction.approve' },
];
const actor = (userId: string, email: string, permissions: string[] = [], role = 'EMPLOYEE') => ({ userId, email, role, permissions });

describe('COR-01 etapas del asistente', () => {
  const base = { status: 'DRAFT', reason: 'Motivo suficientemente descrito', selectedCount: 0, lastRun: null, selectionChangedAt: null };
  it('borrador con motivo insuficiente queda en la etapa 1', () => {
    expect(wizardSteps({ ...base, reason: 'ddd' }).current).toBe('create');
  });
  it('borrador con motivo y sin colaboradores queda en la etapa 2', () => {
    expect(wizardSteps(base).current).toBe('employees');
  });
  it('con colaboradores y sin cálculo queda en la etapa 3', () => {
    expect(wizardSteps({ ...base, selectedCount: 2 }).current).toBe('calculate');
  });
  it('calculada y vigente pasa a la etapa 4', () => {
    const f = { ...base, status: 'CALCULATED', selectedCount: 2, lastRun: { status: 'COMPLETED', createdAt: new Date('2026-11-07T12:00:00Z') }, selectionChangedAt: new Date('2026-11-07T11:00:00Z') };
    expect(wizardSteps(f).current).toBe('review');
  });
  it('un cambio de selección posterior al cálculo exige recalcular', () => {
    const f = { ...base, status: 'CALCULATED', selectedCount: 2, lastRun: { status: 'COMPLETED', createdAt: new Date('2026-11-07T12:00:00Z') }, selectionChangedAt: new Date('2026-11-07T13:00:00Z') };
    expect(calculationStale(f)).toBe(true);
    expect(wizardSteps(f).current).toBe('calculate');
  });
  it('cerrada: todas las etapas cumplidas; anulada: sin etapa pendiente', () => {
    expect(wizardSteps({ ...base, status: 'CLOSED' }).steps.every((s) => s.status === 'done')).toBe(true);
    expect(wizardSteps({ ...base, status: 'CANCELLED' }).current).toBeNull();
  });
});

describe('COR-01 circuito de aprobación', () => {
  it('exige al menos dos niveles correlativos', () => {
    expect(circuitErrors([LEVELS[0]])).not.toHaveLength(0);
    expect(circuitErrors([LEVELS[0], { ...LEVELS[1], level: 3 }])).not.toHaveLength(0);
    expect(circuitErrors(LEVELS)).toHaveLength(0);
  });
  it('quien solicitó o calculó no aprueba', () => {
    const r = nextApproval(LEVELS, [], actor('u1', 'a@x.cl', [], 'ADMIN'), ['a@x.cl']);
    expect(r.canDecide).toBe(false);
  });
  it('una misma persona no decide dos niveles', () => {
    const r = nextApproval(LEVELS, [{ level: 1, decision: 'APROBADA', userId: 'u2', userEmail: 'b@x.cl' }], actor('u2', 'b@x.cl', [], 'ADMIN'), ['a@x.cl']);
    expect(r.next?.level).toBe(2);
    expect(r.canDecide).toBe(false);
  });
  it('requiere el permiso del nivel', () => {
    expect(nextApproval(LEVELS, [], actor('u2', 'b@x.cl', ['payroll.correction.approve']), ['a@x.cl']).canDecide).toBe(false);
    expect(nextApproval(LEVELS, [], actor('u2', 'b@x.cl', ['payroll.correction.review']), ['a@x.cl']).canDecide).toBe(true);
  });
  it('dos personas distintas completan el circuito; un rechazo lo detiene', () => {
    const ok = nextApproval(LEVELS, [{ level: 1, decision: 'APROBADA', userId: 'u2', userEmail: 'b' }, { level: 2, decision: 'APROBADA', userId: 'u3', userEmail: 'c' }], actor('u4', 'd', []), ['a']);
    expect(ok.complete).toBe(true);
    const ko = nextApproval(LEVELS, [{ level: 1, decision: 'RECHAZADA', userId: 'u2', userEmail: 'b' }], actor('u3', 'c', [], 'ADMIN'), ['a']);
    expect(ko.next).toBeNull();
    expect(ko.complete).toBe(false);
    expect(ko.canDecide).toBe(false);
  });
});

describe('COR-01 comparación por concepto', () => {
  it('clasifica rubros', () => {
    expect(bucketOf({ conceptCode: 'AFP', conceptType: 'DEDUCTION' })).toBe('IMPOSICION');
    expect(bucketOf({ conceptCode: 'IMPUESTO_UNICO', conceptType: 'DEDUCTION' })).toBe('IMPUESTO');
    expect(bucketOf({ conceptCode: 'SIS_EMPLEADOR', conceptType: 'DEDUCTION', employerCost: true })).toBe('APORTE_EMPLEADOR');
    expect(bucketOf({ conceptCode: 'BONO', conceptType: 'EARNING' })).toBe('HABER');
  });
  it('recalculado = original + diferencia, y el líquido cuadra', () => {
    const c = compareConcepts(
      [{ conceptCode: 'SUELDO_BASE', conceptName: 'Sueldo', conceptType: 'EARNING', amount: '1000000' }, { conceptCode: 'AFP', conceptName: 'AFP', conceptType: 'DEDUCTION', amount: '100000' }],
      [{ conceptCode: 'SUELDO_BASE', conceptName: 'Sueldo', conceptType: 'EARNING', amount: '50000' }, { conceptCode: 'AFP', conceptName: 'AFP', conceptType: 'DEDUCTION', amount: '5000' }],
    );
    expect(c.totals.recalculated.haberes.toString()).toBe('1050000');
    expect(c.totals.recalculated.imposiciones.toString()).toBe('105000');
    expect(c.totals.difference.liquido.toString()).toBe('45000');
    expect(c.totals.original.liquido.plus(c.totals.difference.liquido).toString()).toBe(c.totals.recalculated.liquido.toString());
  });
});
