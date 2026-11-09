import { afterEach, describe, expect, it } from 'vitest';
import { decryptBuffer, encryptBuffer, isEncrypted, openStored, sealStored } from '../common/security/file-crypto.js';
import { resetKeyCache } from '../common/security/key-store.js';
import { sensitiveDecision } from '../common/guards/roles.guard.js';
import { maskAccounts } from '../employee-bank-accounts/employee-bank-accounts.controller.js';
import { addBusinessDays, canMove, classifyAccess, dueDate, extend, incidentCloseIssues, incidentDuties, responseIssues, retentionExpired, suppressionScope } from './privacy-rules.js';

describe('derechos de los titulares', () => {
  it('30 días corridos; bloqueo en 2 días hábiles', () => { expect(dueDate('ACCESO', '2026-11-10')).toBe('2026-12-10'); expect(dueDate('BLOQUEO', '2026-11-13')).toBe('2026-11-17'); });
  it('prórroga única de hasta 30 días', () => { expect(extend('2026-12-10', false)).toEqual({ ok: true, due: '2027-01-09' }); expect(extend('2026-12-10', true).ok).toBe(false); expect(extend('2026-12-10', false, 31).ok).toBe(false); });
  it('denegación fundada e informa la Agencia', () => {
    expect(responseIssues('RECHAZADA', 'Respuesta escrita suficientemente completa', null).length).toBe(2);
    expect(responseIssues('RECHAZADA', 'Se rechaza. Puede reclamar ante la Agencia de Protección de Datos Personales dentro de 30 días hábiles.', 'Obligación legal de conservación de la liquidación')).toEqual([]);
    expect(responseIssues('ACOGIDA', 'Se acoge y se entrega la copia de sus datos.', null)).toEqual([]);
    expect(responseIssues('RECHAZADA', 'Se rechaza. Puede reclamar ante la Agencia de Protección de Datos Personales.', 'Obligación legal de conservación de la liquidación').length).toBe(1);
  });
  it('flujo sin saltos', () => { expect(canMove('RECIBIDA', 'ACOGIDA')).toBe(false); expect(canMove('PROPUESTA', 'RECHAZADA')).toBe(true); expect(canMove('CERRADA', 'EN_ANALISIS')).toBe(false); });
  it('supresión respeta obligaciones legales', () => expect(suppressionScope([{ category: 'Liquidaciones', legalHold: true }, { category: 'Teléfono personal', legalHold: false }])).toEqual({ suppressible: ['Teléfono personal'], retained: ['Liquidaciones'] }));
  it('días hábiles saltan fin de semana y feriados', () => expect(addBusinessDays('2026-12-24', 1, new Set(['2026-12-25']))).toBe('2026-12-28'));
});

describe('incidentes (art. 14 sexies)', () => {
  it('aviso a titulares solo con datos sensibles, menores o financieros', () => {
    expect(incidentDuties({ riskReasonable: true, sensitive: false, minors: false, financial: false })).toEqual({ reportAgency: true, notifyTitulares: false });
    expect(incidentDuties({ riskReasonable: true, sensitive: false, minors: true, financial: false }).notifyTitulares).toBe(true);
    expect(incidentDuties({ riskReasonable: false, sensitive: true, minors: false, financial: false })).toEqual({ reportAgency: false, notifyTitulares: false });
  });
  it('no se cierra sin reporte, aviso y medidas', () => {
    expect(incidentCloseIssues({ riskReasonable: true, sensitive: true, minors: false, financial: false, reportedAgencyAt: null, notifiedTitularesAt: null, measures: null }).length).toBe(3);
    expect(incidentCloseIssues({ riskReasonable: true, sensitive: true, minors: false, financial: false, reportedAgencyAt: new Date(), notifiedTitularesAt: new Date(), measures: 'Rotación de credenciales y revisión' })).toEqual([]);
  });
});

describe('registro de accesos', () => {
  it('clasifica consultas, descargas y exportaciones de datos personales', () => {
    expect(classifyAccess('/api/employee-bank-accounts', 'GET')).toEqual({ category: 'BANCARIO', kind: 'CONSULTA' });
    expect(classifyAccess('/api/medical-leaves/abc/documents/x/download', 'GET')).toEqual({ category: 'SALUD', kind: 'DESCARGA' });
    expect(classifyAccess('/api/separations/report', 'GET')).toEqual({ category: 'DESVINCULACION', kind: 'EXPORTACION' });
    expect(classifyAccess('/api/payroll-results/r1/official-pdf', 'GET')?.kind).toBe('DESCARGA');
  });
  it('registra modificaciones y la exportación del archivo bancario; no el portal ni catálogos', () => {
    expect(classifyAccess('/api/employees', 'POST')).toEqual({ category: 'IDENTIFICACION', kind: 'MODIFICACION' });
    expect(classifyAccess('/api/employee-bank-accounts/x', 'PATCH')).toEqual({ category: 'BANCARIO', kind: 'MODIFICACION' });
    expect(classifyAccess('/api/bank-payments/batches/b1/file', 'POST')).toEqual({ category: 'BANCARIO', kind: 'EXPORTACION' });
    expect(classifyAccess('/api/bank-payments/batches/b1/download', 'GET')).toEqual({ category: 'BANCARIO', kind: 'EXPORTACION' });
    expect(classifyAccess('/api/bank-payments/formats', 'GET')).toBeNull();
    expect(classifyAccess('/api/employees', 'OPTIONS')).toBeNull();
    expect(classifyAccess('/api/portal/payslips', 'GET')).toBeNull(); expect(classifyAccess('/api/banks', 'GET')).toBeNull();
  });
  it('conservación vencida solo con plazo determinado', () => { expect(retentionExpired('2018-01-31', 6, '2026-11-10')).toBe(true); expect(retentionExpired('2018-01-31', null, '2026-11-10')).toBe(false); expect(retentionExpired('2022-01-31', 6, '2026-11-10')).toBe(false); });
});

describe('permisos granulares sobre datos sensibles', () => {
  const rrhh = { role: 'RRHH', permissions: [] }, admin = { role: 'ADMIN', permissions: [] };
  it('el rol legado RRHH ya no entra a cuentas ni familia', () => { expect(sensitiveDecision('employee-bank-accounts', 'GET', ['ADMIN', 'RRHH'], rrhh)).toBe(false); expect(sensitiveDecision('family-group', 'POST', ['ADMIN', 'RRHH'], rrhh)).toBe(false); });
  it('ADMIN conserva el acceso', () => expect(sensitiveDecision('employee-bank-accounts', 'GET', ['ADMIN', 'RRHH'], admin)).toBe(true));
  it('consulta y registro separados', () => {
    expect(sensitiveDecision('employee-bank-accounts', 'GET', ['ADMIN', 'RRHH'], { role: 'EMPLOYEE', permissions: ['people.bank.view'] })).toBe(true);
    expect(sensitiveDecision('employee-bank-accounts', 'PATCH', ['ADMIN', 'RRHH'], { role: 'EMPLOYEE', permissions: ['people.bank.view'] })).toBe(false);
    expect(sensitiveDecision('employee-bank-accounts', 'PATCH', ['ADMIN', 'RRHH'], { role: 'EMPLOYEE', permissions: ['people.bank.manage'] })).toBe(true);
  });
  it('rutas no sensibles siguen la regla anterior', () => expect(sensitiveDecision('contracts', 'GET', ['ADMIN', 'RRHH'], rrhh)).toBeNull());
  it('número de cuenta enmascarado salvo permiso; fechas y decimales intactos', () => {
    const d = new Date('2026-01-01');
    const m = maskAccounts([{ accountNumber: '000123456789', effectiveFrom: d, bank: { name: 'B' } }], false);
    expect(m[0].accountNumber).toBe('•••• 6789'); expect(m[0].effectiveFrom).toBe(d); expect(m[0].bank.name).toBe('B');
    expect(maskAccounts([{ accountNumber: '000123456789' }], true)[0].accountNumber).toBe('000123456789');
  });
});

describe('cifrado de documentos en reposo', () => {
  const prior = process.env.GPR_STORAGE_KEY;
  afterEach(() => { process.env.GPR_STORAGE_KEY = prior; resetKeyCache(); });
  it('sin clave el comportamiento no cambia', () => { delete process.env.GPR_STORAGE_KEY; resetKeyCache(); const b = Buffer.from('%PDF-1.4 x'); expect(sealStored(b)).toBe(b); expect(openStored(b)).toBe(b); });
  it('con clave cifra, descifra y lee históricos en claro', () => {
    process.env.GPR_STORAGE_KEY = 'clave-de-prueba-de-almacenamiento-solo-unitarias'; resetKeyCache();
    const b = Buffer.from('%PDF-1.4 contenido sensible');
    const s = sealStored(b);
    expect(isEncrypted(s)).toBe(true); expect(s.includes('contenido sensible')).toBe(false);
    expect(openStored(s).equals(b)).toBe(true); expect(openStored(b).equals(b)).toBe(true);
  });
  it('detecta manipulación', () => { const k = Buffer.alloc(32, 7); const e = encryptBuffer(Buffer.from('dato'), k); e[e.length - 1] ^= 1; expect(() => decryptBuffer(e, k)).toThrow(); });
});
