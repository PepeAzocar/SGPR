import { canTransition, evaluateGates, resolveCalendar, windowErrors, type CalendarRow, type ProcessForGates } from './gates.js';

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const cal = (over: Partial<CalendarRow> = {}): CalendarRow => ({
  id: 'c', legalEntityId: null, laborRegimeId: null,
  integrationFrom: d('2026-10-01'), integrationTo: d('2026-10-20'),
  regularFrom: d('2026-10-15'), regularTo: d('2026-10-28'),
  correctionFrom: d('2026-11-01'), correctionTo: d('2026-11-30'), ...over,
});
const proc = (over: Partial<ProcessForGates> = {}): ProcessForGates => ({ type: 'REGULAR', status: 'CALCULATION_OPEN', activeRunId: null, paymentLockedAt: null, ...over });

describe('calendario de nómina', () => {
  it('la programación específica prevalece sobre la común', () => {
    const common = cal({ id: 'comun' });
    const regime = cal({ id: 'reg', laborRegimeId: 'CT' });
    const exact = cal({ id: 'exacta', legalEntityId: 'LE1', laborRegimeId: 'CT' });
    expect(resolveCalendar([common, regime, exact], 'LE1', 'CT')?.id).toBe('exacta');
    expect(resolveCalendar([common, regime], 'LE1', 'CT')?.id).toBe('reg');
    expect(resolveCalendar([common, regime], 'LE1', 'HON')?.id).toBe('comun');
    expect(resolveCalendar([cal({ id: 'otra', legalEntityId: 'LE2' })], 'LE1', 'CT')).toBeNull();
  });
  it('valida las tres ventanas y que la corrección no preceda al cálculo regular', () => {
    const ok = { integrationFrom: '2026-10-01', integrationTo: '2026-10-20', regularFrom: '2026-10-15', regularTo: '2026-10-28', correctionFrom: '2026-11-01', correctionTo: '2026-11-30' };
    expect(windowErrors(ok)).toEqual([]);
    expect(windowErrors({ ...ok, regularTo: '2026-10-10' })).toHaveLength(1);
    expect(windowErrors({ ...ok, correctionFrom: '2026-10-10' })[0]).toMatch(/corrección no puede comenzar/);
  });
});

describe('transiciones de estado', () => {
  it('regular: PLANNED → INTEGRATION_OPEN → CALCULATION_OPEN → CALCULATED → CLOSED', () => {
    expect(canTransition('REGULAR', 'PLANNED', 'INTEGRATION_OPEN')).toBe(true);
    expect(canTransition('REGULAR', 'INTEGRATION_OPEN', 'CALCULATION_OPEN')).toBe(true);
    expect(canTransition('REGULAR', 'CALCULATED', 'CLOSED')).toBe(true);
    expect(canTransition('REGULAR', 'PLANNED', 'CLOSED')).toBe(false);
    expect(canTransition('REGULAR', 'CLOSED', 'CALCULATION_OPEN')).toBe(false);
  });
  it('corrección: DRAFT → CALCULATED → APPROVED → CLOSED, o anulación', () => {
    expect(canTransition('CORRECTION', 'DRAFT', 'CANCELLED')).toBe(true);
    expect(canTransition('CORRECTION', 'APPROVED', 'CLOSED')).toBe(true);
    expect(canTransition('CORRECTION', 'CLOSED', 'DRAFT')).toBe(false);
  });
});

describe('puertas de nómina', () => {
  it('cálculo regular habilitado dentro de la ventana y en estado de cálculo', () => {
    expect(evaluateGates(proc(), cal(), '2026-10-20').regularCalculation.allowed).toBe(true);
    expect(evaluateGates(proc({ status: 'CALCULATED' }), cal(), '2026-10-28').regularCalculation.allowed).toBe(true);
  });
  it('fuera de ventana o en estado previo, el cálculo está cerrado con su motivo', () => {
    expect(evaluateGates(proc(), cal(), '2026-10-29').regularCalculation.reasons[0]).toMatch(/cerró el 2026-10-28/);
    expect(evaluateGates(proc(), cal(), '2026-10-14').regularCalculation.reasons[0]).toMatch(/abre el 2026-10-15/);
    expect(evaluateGates(proc({ status: 'INTEGRATION_OPEN' }), cal(), '2026-10-20').regularCalculation.allowed).toBe(false);
  });
  it('integración: requiere estado abierto y ventana vigente; los límites son inclusivos', () => {
    expect(evaluateGates(proc({ status: 'INTEGRATION_OPEN' }), cal(), '2026-10-01').integration.allowed).toBe(true);
    expect(evaluateGates(proc({ status: 'INTEGRATION_OPEN' }), cal(), '2026-10-21').integration.allowed).toBe(false);
    expect(evaluateGates(proc({ status: 'PLANNED' }), cal(), '2026-10-10').integration.allowed).toBe(false);
  });
  it('un proceso cerrado no reabre ninguna puerta aunque las fechas lo permitan', () => {
    const g = evaluateGates(proc({ status: 'CLOSED' }), cal(), '2026-10-20');
    expect(g.integration.allowed || g.regularCalculation.allowed || g.close.allowed).toBe(false);
    expect(g.regularCalculation.reasons[0]).toMatch(/cerrado definitivamente/);
  });
  it('pagos autorizados bloquean integración y cálculo aunque la ventana siga abierta', () => {
    const g = evaluateGates(proc({ status: 'CALCULATED', paymentLockedAt: d('2026-10-20') }), cal(), '2026-10-20');
    expect(g.regularCalculation.allowed).toBe(false);
    expect(g.integration.allowed).toBe(false);
  });
  it('cierre: solo una nómina calculada, sin ejecución en curso', () => {
    expect(evaluateGates(proc({ status: 'CALCULATED' }), cal(), '2026-10-28').close.allowed).toBe(true);
    expect(evaluateGates(proc({ status: 'CALCULATION_OPEN' }), cal(), '2026-10-28').close.allowed).toBe(false);
    expect(evaluateGates(proc({ status: 'CALCULATED', activeRunId: 'run1' }), cal(), '2026-10-28').close.allowed).toBe(false);
  });
  it('correcciones: solo con regular cerrada y dentro de la ventana de corrección', () => {
    expect(evaluateGates(proc({ status: 'CLOSED' }), cal(), '2026-11-05').correction.allowed).toBe(true);
    expect(evaluateGates(proc({ status: 'CALCULATED' }), cal(), '2026-11-05').correction.allowed).toBe(false);
    expect(evaluateGates(proc({ status: 'CLOSED' }), cal(), '2026-10-25').correction.allowed).toBe(false);
  });
  it('sin calendario ninguna puerta se abre', () => {
    const g = evaluateGates(proc(), null, '2026-10-20');
    expect(g.regularCalculation.reasons).toContain('El período no tiene calendario de nómina para este empleador y régimen');
  });
});
