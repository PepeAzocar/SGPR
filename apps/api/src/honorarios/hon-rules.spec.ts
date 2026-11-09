import { describe, expect, it } from 'vitest';
import { classify, paymentDate, requirements, retention, activationMissing, functionDate, imputationErrors, invoiceSquareError, retentionDifference, taxReviewCause, taxDates, releaseVerificationOk, validPeriod, verificationMismatches, verificationStale } from './hon-rules.js';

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
  it('tolera un peso y marca más', () => { expect(retentionDifference({ gross: 1005, retained: 100 }, 10)).toBeNull(); expect(retentionDifference({ gross: 1000, retained: 50 }, 10)).toMatch(/difiere/); });
  it('exige que la boleta cuadre', () => expect(invoiceSquareError({ gross: 1000, retained: 100, net: 800 })).toMatch(/no cuadra/));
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
});
describe('verificación manual', () => {
  const today = new Date('2026-11-20T15:00:00Z');
  it('dentro del plazo', () => expect(verificationStale(new Date('2026-11-15'), 5, today)).toBe(false));
  it('vencida', () => expect(verificationStale(new Date('2026-11-14'), 5, today)).toBe(true));
  it('sin verificación', () => expect(verificationStale(null, 5, today)).toBe(true));
  it('detecta datos distintos', () => expect(verificationMismatches({ issuerRut: '1-9', number: '5', issueDate: new Date('2026-11-01'), grossAmount: 100 }, { issuerRut: '2-7', number: '6', issueDate: '2026-11-02', grossAmount: '90' }, (r) => r)).toHaveLength(4));
});
describe('cambio de año', () => {
  const rate = (d: Date) => ({ 2026: 15.25, 2027: 16, 2028: 17 } as Record<number, number>)[d.getUTCFullYear()] ?? null;
  const dec = { gross: 1000000, retained: 152500, issueDate: new Date('2026-12-31') };
  it('emitida y pagada el mismo año: sin revisión', () => expect(taxReviewCause(dec, rate, new Date('2026-12-31'))).toBeNull());
  it('emitida en dic. y pagada en ene. con tasa distinta: revisión', () => expect(taxReviewCause(dec, rate, new Date('2027-01-05'))).toMatch(/15.25 % y pagada.*16 %/));
  it('sin año de pago conocido: no anticipa', () => expect(taxReviewCause(dec, rate, null)).toBeNull());
  it('emitida en ene. por servicio de dic.: sin revisión', () => expect(taxReviewCause({ gross: 1000000, retained: 160000, issueDate: new Date('2027-01-05') }, rate, new Date('2027-01-05'))).toBeNull());
  it('retención distinta: revisión', () => expect(taxReviewCause({ ...dec, retained: 100000 }, rate, null)).toMatch(/difiere/));
  it('año sin tasa aprobada: revisión', () => expect(taxReviewCause({ ...dec, issueDate: new Date('2025-06-01') }, rate, null)).toMatch(/Sin tasa/));
  it('separa las fechas y sigue al pago efectivo', () => expect(taxDates({ periodKey: '2026-12', issue: new Date('2026-12-31'), scheduled: '2027-01-05', effective: new Date('2027-01-06') })).toEqual({ servicePeriod: '2026-12', issueDate: '2026-12-31', scheduledPayment: '2027-01-05', effectivePayment: '2027-01-06', retentionPeriod: '2027-01', dj1879TaxYear: 2028 }));
});
describe('comprobación inmediata', () => {
  const since = new Date('2026-11-20T10:00:00Z');
  it('del día y posterior al lote', () => expect(releaseVerificationOk({ verifiedOn: new Date('2026-11-20'), performedAt: new Date('2026-11-20T11:00:00Z') }, '2026-11-20', since)).toBe(true));
  it('anterior al lote no sirve', () => expect(releaseVerificationOk({ verifiedOn: new Date('2026-11-20'), performedAt: new Date('2026-11-20T09:00:00Z') }, '2026-11-20', since)).toBe(false));
  it('de otro día no sirve', () => expect(releaseVerificationOk({ verifiedOn: new Date('2026-11-19'), performedAt: new Date('2026-11-20T11:00:00Z') }, '2026-11-20', since)).toBe(false));
});
describe('antecedentes para activar', () => {
  const full = { departmentId: 'd', ministerEmployeeId: 'r', imputationOk: true, serviceObject: 'o', activities: 'a', deliverables: 'e', totalAmount: 1, economicTerms: 't', documentId: 'x' };
  it('completo', () => expect(activationMissing(full)).toEqual([]));
  it('lista lo que falta', () => expect(activationMissing({ ...full, ministerEmployeeId: null, documentId: null })).toEqual(['Ministro de fe', 'Documento original del contrato']));
  it('todo vacío', () => expect(activationMissing({ departmentId: null, ministerEmployeeId: null, serviceObject: null, activities: null, deliverables: null, totalAmount: null, economicTerms: null, documentId: null })).toHaveLength(9));
});
describe('imputaciones y ministro', () => {
  it('una al 100', () => expect(imputationErrors([{ costCenterId: 'a', percentage: 100 }], false)).toEqual([]));
  it('debe sumar 100', () => expect(imputationErrors([{ costCenterId: 'a', percentage: 90 }], false)[0]).toMatch(/100/));
  it('varias exigen regla', () => expect(imputationErrors([{ costCenterId: 'a', percentage: 50 }, { costCenterId: 'b', percentage: 50 }], false)[0]).toMatch(/regla/));
  it('varias con regla', () => expect(imputationErrors([{ costCenterId: 'a', percentage: 33.33 }, { costCenterId: 'b', percentage: 66.67 }], true)).toEqual([]));
  it('sin repetidos', () => expect(imputationErrors([{ costCenterId: 'a', percentage: 50 }, { costCenterId: 'a', percentage: 50 }], true)[0]).toMatch(/repetidos/));
  it('fecha de la función', () => { const s = new Date('2026-01-01'), e = new Date('2026-12-31'); expect(functionDate(s, e, new Date('2025-06-01'))).toBe(s); expect(functionDate(s, e, new Date('2027-06-01'))).toBe(e); expect(functionDate(s, e, new Date('2026-06-01')).toISOString().slice(0, 7)).toBe('2026-06'); });
});
