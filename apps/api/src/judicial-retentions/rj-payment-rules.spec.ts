import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import { blindIndex, lastFour, maskAccount, maskName, maskRun, openJson, sealJson } from './rj-crypto.js';
import { renderCertificate } from './rj-certificate.js';
import { accountIssues, afterPayment, committed, conciliation, distribute, dueDate, inForce, reviewIssue, type AccountRequest } from './rj-payment-rules.js';

const D = (v: string | number) => new Prisma.Decimal(v);
const account = (o: Partial<AccountRequest> = {}): AccountRequest => ({ orderType: 'PENSION_ALIMENTOS', modality: 'TRANSFERENCIA', productType: 'CUENTA_ALIMENTOS', bankId: 'b', accountNumber: '0001234', resolutionId: 'r', resolutionApproved: true, equivalentInstrument: null, ...o });

describe('medios de pago autorizados', () => {
  it('cuenta exclusiva de alimentos válida', () => expect(accountIssues(account())).toEqual([]));
  it('pensión a cuenta particular sin instrumento: rechazada', () => expect(accountIssues(account({ productType: 'CUENTA_VISTA' }))[0]).toMatch(/cuenta exclusiva/));
  it('pensión con instrumento equivalente dispuesto judicialmente', () => expect(accountIssues(account({ productType: 'CUENTA_VISTA', equivalentInstrument: 'Punto 3 de la resolución' }))).toEqual([]));
  it('embargo admite otra cuenta con resolución', () => expect(accountIssues(account({ orderType: 'EMBARGO', productType: 'CUENTA_CORRIENTE' }))).toEqual([]));
  it('sin resolución aprobada: rechazada aunque el beneficiario la declare', () => expect(accountIssues(account({ resolutionApproved: false }))[0]).toMatch(/resolución aprobada/));
  it('depósito judicial no exige cuenta bancaria', () => expect(accountIssues(account({ modality: 'DEPOSITO_JUDICIAL', productType: null, bankId: null, accountNumber: null }))).toEqual([]));
  it('otro mecanismo debe describirse', () => expect(accountIssues(account({ modality: 'OTRO_AUTORIZADO' }))[0]).toMatch(/mecanismo/));
  it('revisión y aprobación por personas distintas', () => { expect(reviewIssue(['a', 'b'], 'b')).toMatch(/Segregación/); expect(reviewIssue(['a', 'b'], 'c')).toBeNull(); });
  it('vigencia', () => { expect(inForce('2026-01-01', '2026-06-30', '2026-07-01')).toBe(false); expect(inForce('2026-01-01', null, '2026-07-01')).toBe(true); });
});

describe('distribución entre destinatarios', () => {
  it('un destinatario recibe todo', () => expect(distribute(D(100000), [{ id: 'a', pct: null }]).allocations[0].amount.toString()).toBe('100000'));
  it('varios reparten exacto sin perder pesos', () => {
    const { allocations } = distribute(D(100001), [{ id: 'a', pct: D('33.33') }, { id: 'b', pct: D('33.33') }, { id: 'c', pct: D('33.34') }]);
    expect(allocations.reduce((s, x) => s.plus(x.amount), D(0)).toString()).toBe('100001');
  });
  it('varios sin porcentaje judicial: no se presume el reparto', () => expect(distribute(D(100), [{ id: 'a', pct: null }, { id: 'b', pct: null }]).issue).toMatch(/porcentaje/));
  it('porcentajes que no suman 100', () => expect(distribute(D(100), [{ id: 'a', pct: D(50) }, { id: 'b', pct: D(40) }]).issue).toMatch(/suman 90/));
  it('un destinatario con porcentaje parcial no recibe el total', () => expect(distribute(D(100), [{ id: 'a', pct: D(60) }]).issue).toMatch(/suman 60/));
  it('sin destinatario', () => expect(distribute(D(100), []).issue).toMatch(/sin|no tiene/));
});

describe('pagos', () => {
  it('pago completo y parcial', () => { expect(afterPayment(D(100), D(0), D(100)).status).toBe('PAGADA'); expect(afterPayment(D(100), D(0), D(40))).toMatchObject({ status: 'PARCIAL', issue: null }); expect(afterPayment(D(100), D(40), D(60)).status).toBe('PAGADA'); });
  it('no paga de más', () => expect(afterPayment(D(100), D(60), D(41)).issue).toMatch(/excede/));
  it('rechazada compromete solo lo pagado', () => { expect(committed({ status: 'RECHAZADA', amount: D(100), paidAmount: D(30) }).toString()).toBe('30'); expect(committed({ status: 'ENVIADA', amount: D(100), paidAmount: D(0) }).toString()).toBe('100'); });
  it('conciliación correcta, parcial e incorrecta', () => {
    expect(conciliation(D(100), D(0), D(100), D(100))).toMatchObject({ ok: true, status: 'CONCILIADA' });
    expect(conciliation(D(100), D(0), D(40), D(40))).toMatchObject({ ok: true, status: null });
    expect(conciliation(D(100), D(0), D(100), D(99))).toMatchObject({ ok: false });
  });
  it('vencimiento en el mes siguiente, ajustado al último día', () => { expect(dueDate('2026-10', 10)).toBe('2026-11-10'); expect(dueDate('2026-01', 31)).toBe('2026-02-28'); expect(dueDate('2026-10', null)).toBeNull(); });
});

describe('protección de datos', () => {
  const prior = process.env.RJ_BANK_KEY;
  beforeEach(() => { process.env.RJ_BANK_KEY = 'clave-de-prueba-solo-para-unitarias-000000'; });
  afterEach(() => { process.env.RJ_BANK_KEY = prior; });
  it('cifra y recupera; el texto cifrado no contiene el dato', () => {
    const blob = sealJson({ accountNumber: '00099887766' });
    expect(blob).not.toContain('00099887766');
    expect(openJson<{ accountNumber: string }>(blob).accountNumber).toBe('00099887766');
  });
  it('cifrados distintos para el mismo dato; índice ciego estable', () => { expect(sealJson({ a: 1 })).not.toBe(sealJson({ a: 1 })); expect(blindIndex('12.345.678-5')).toBe(blindIndex('12345678-5')); });
  it('manipulación detectada', () => { const b = sealJson({ a: 1 }).split('.'); b[3] = `${b[3].slice(0, -2)}AA`; expect(() => openJson(b.join('.'))).toThrow(); });
  it('sin clave no cifra: nunca guarda en claro', () => { delete process.env.RJ_BANK_KEY; expect(() => sealJson({ a: 1 })).toThrow(/RJ_BANK_KEY/); });
  it('máscaras', () => { expect(maskAccount(lastFour('0009 9887'))).toBe('•••• 9887'); expect(maskName('Ana Pérez')).toBe('A. P.'); expect(maskRun('12345678-k')).toBe('••••••-K'); });
});

describe('certificado', () => {
  it('declara su naturaleza, escapa HTML y separa las magnitudes', () => {
    const html = renderCertificate({ employerName: '<E>', employee: 'Persona de Prueba', run: '1-9', periodLabel: '2026-10', issuedBy: 'x', issuedAt: 'y', docNumber: (i) => i ?? '—', sections: [{ order: { number: 1, type: 'EMBARGO', court: 'T', rit: 'C-1', ruc: null, status: 'VIGENTE', resolutions: [] }, apps: [{ periodKey: '2026-10', resultType: 'REGULAR', version: 1, payrollResultId: 'r', ordered: D(100), applied: D(100), resultStatus: 'FINAL' }], accruals: [{ amount: D(100) }], pays: [], moves: [] }] });
    expect(html).toMatch(/No es una certificación del tribunal/);
    expect(html).toContain('&lt;E&gt;');
    for (const c of ['Ordenado', 'Descontado', 'Registrado por pagar', 'Transferido', 'Conciliado', 'Saldo pendiente']) expect(html).toContain(c);
  });
});
