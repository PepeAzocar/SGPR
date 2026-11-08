import { describe, expect, it } from 'vitest';
import { classify, paymentDate, requirements, retention, retentionCheck, validPeriod, verificationMismatches, verificationStale, yearChangeWarning } from './hon-rules.js';

const none = new Set<string>();
describe('calendario de honorarios', () => {
  it('paga el día configurado del mes siguiente', () => { expect(paymentDate('2026-11', 5, 'MISMO_DIA', none)).toBe('2026-12-05'); expect(paymentDate('2026-12', 5, 'MISMO_DIA', none)).toBe('2027-01-05'); });
  it('sábado o domingo se mueve según la política', () => { expect(paymentDate('2026-11', 5, 'ANTERIOR', none)).toBe('2026-12-04'); expect(paymentDate('2026-11', 5, 'SIGUIENTE', none)).toBe('2026-12-07'); });
  it('considera feriados', () => expect(paymentDate('2026-11', 5, 'SIGUIENTE', new Set(['2026-12-07']))).toBe('2026-12-08'));
  it('valida el período', () => { expect(validPeriod('2026-13')).toBe(false); expect(validPeriod('2026-01')).toBe(true); });
});
describe('retención', () => {
  it('calcula bruto, retención y líquido', () => { const r = retention(1000000, '10'); expect([r.retained.toString(), r.net.toString()]).toEqual(['100000', '900000']); });
  it('redondea al peso', () => expect(retention(1005, '10').retained.toString()).toBe('101'));
  it('tolera un peso y bloquea más', () => { expect(retentionCheck({ gross: 1005, retained: 100, net: 905 }, 10)).toBeNull(); expect(retentionCheck({ gross: 1000, retained: 50, net: 950 }, 10)).toMatch(/difiere/); });
  it('exige que la boleta cuadre', () => expect(retentionCheck({ gross: 1000, retained: 100, net: 800 }, 10)).toMatch(/no cuadra/));
});
const contract = { status: 'VIGENTE', startDate: new Date('2026-11-01'), endDate: new Date('2026-11-30') };
const full = { periodKey: '2026-11', contract, invoice: { validatedAt: new Date() }, report: { id: 'r' }, reception: { decision: 'CONFORME', reportId: 'r' } };
describe('cuatro requisitos', () => {
  it('completos', () => expect(requirements(full).every((r) => r.ok)).toBe(true));
  for (const [k, patch, code] of [['boleta', { invoice: null }, 'BOLETA'], ['validación', { invoice: { validatedAt: null } }, 'BOLETA'], ['informe', { report: null }, 'INFORME'], ['recepción', { reception: null }, 'RECEPCION'], ['contrato', { contract: { ...contract, status: 'BORRADOR' } }, 'CONTRATO']] as const) {
    it(`sin ${k} no cumple`, () => expect(requirements({ ...full, ...patch } as never).find((r) => r.code === code)?.ok).toBe(false));
  }
  it('la recepción de otro informe no sirve', () => expect(requirements({ ...full, report: { id: 'nuevo' } }).find((r) => r.code === 'RECEPCION')?.ok).toBe(false));
  it('período fuera del contrato bloquea', () => expect(requirements({ ...full, periodKey: '2026-12' })[0].blocking).toBe(true));
});
describe('clasificación', () => {
  const ok = requirements(full), base = { status: 'HABILITADA', requirements: ok, transfers: [], extraActive: false, net: 900 };
  it('habilitada', () => expect(classify(base).state).toBe('HABILITADA'));
  it('pagada prevalece', () => expect(classify({ ...base, transfers: ['RECHAZADA', 'CONCILIADA'] }).state).toBe('PAGADA'));
  it('en pago si hay extraordinario', () => expect(classify({ ...base, extraActive: true }).state).toBe('EN_PAGO'));
  it('un rechazo vuelve a quedar disponible', () => expect(classify({ ...base, transfers: ['RECHAZADA'] }).state).toBe('HABILITADA'));
  it('discrepancia bloquea', () => expect(classify({ ...base, transfers: ['DISCREPANCIA'] }).state).toBe('BLOQUEADA'));
  it('sin requisitos queda pendiente con causas', () => { const r = classify({ ...base, status: 'ABIERTA', requirements: requirements({ ...full, report: null, reception: null }) }); expect(r.state).toBe('PENDIENTE'); expect(r.causes.length).toBe(2); });
  it('recepción rechazada bloquea', () => expect(classify({ ...base, status: 'ABIERTA', requirements: requirements({ ...full, reception: { decision: 'RECHAZADA', reportId: 'r' } }) }).state).toBe('BLOQUEADA'));
});
describe('tasas oficiales y redondeo', () => {
  it('15,25 % de 2026', () => { const r = retention(1000000, '15.25'); expect([r.retained.toString(), r.net.toString()]).toEqual(['152500', '847500']); });
  it('16 % de 2027', () => expect(retention(1000000, '16').net.toString()).toBe('840000'));
  it('media unidad sube', () => expect(retention(200, '15.25').retained.toString()).toBe('31'));
  it('bajo media unidad baja', () => expect(retention(1000003, '15.25').retained.toString()).toBe('152500'));
  it('líquido + retención = bruto', () => { for (const g of [1, 333, 123457, 9999999]) { const r = retention(g, '15.25'); expect(r.retained.plus(r.net).toString()).toBe(String(g)); } });
  it('advierte cambio de año', () => { expect(yearChangeWarning(new Date('2026-12-31'), '2027-01-05')).toMatch(/otro/); expect(yearChangeWarning(new Date('2027-01-02'), '2027-01-05')).toBeNull(); });
});
describe('verificación manual', () => {
  const today = new Date('2026-11-20T15:00:00Z');
  it('dentro del plazo', () => expect(verificationStale(new Date('2026-11-15'), 5, today)).toBe(false));
  it('vencida', () => expect(verificationStale(new Date('2026-11-14'), 5, today)).toBe(true));
  it('sin verificación', () => expect(verificationStale(null, 5, today)).toBe(true));
  it('detecta datos distintos', () => expect(verificationMismatches({ issuerRut: '1-9', number: '5', issueDate: new Date('2026-11-01'), grossAmount: 100 }, { issuerRut: '2-7', number: '6', issueDate: '2026-11-02', grossAmount: '90' }, (r) => r)).toHaveLength(4));
});
