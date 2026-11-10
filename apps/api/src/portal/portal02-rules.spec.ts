import { describe, expect, it } from 'vitest';
import { sameOperation, validKey } from './services/idempotency.js';
import { backoffSeconds, containsSensitive, maxAttempts, nextState, safeTitle } from './services/mail-queue-rules.js';

describe('ARQ-PORTAL-02 · E-4 idempotencia', () => {
  const prior = { employeeId: 'e1', requestedByUserId: 'u1', typeCode: 'FERIADO_LEGAL', startDate: '2026-12-07', endDate: '2026-12-09', legalEntityId: 'le1' };
  const inc = { employeeId: 'e1', userId: 'u1', typeCode: 'FERIADO_LEGAL', startDate: '2026-12-07', endDate: '2026-12-09', legalEntityId: 'le1' };
  it('misma operación del mismo usuario → reutiliza', () => {
    expect(sameOperation(prior, inc)).toBe(true);
    expect(sameOperation(prior, { ...inc, legalEntityId: null })).toBe(true);
  });
  it('otro usuario, otro colaborador u otros datos → conflicto', () => {
    expect(sameOperation(prior, { ...inc, userId: 'u2' })).toBe(false);
    expect(sameOperation(prior, { ...inc, employeeId: 'e2' })).toBe(false);
    expect(sameOperation(prior, { ...inc, endDate: '2026-12-10' })).toBe(false);
    expect(sameOperation(prior, { ...inc, typeCode: 'PERMISO_CON_GOCE' })).toBe(false);
    expect(sameOperation(prior, { ...inc, legalEntityId: 'le2' })).toBe(false);
  });
  it('formato de la clave', () => {
    expect(validKey('3f2b9c1e-1111-4a4a-9b9b-123456789abc')).toBe(true);
    for (const k of ['', 'corta', 'con espacio 123', 'x'.repeat(81), "'; drop--", null, undefined]) expect(validKey(k as string)).toBe(false);
  });
});

describe('ARQ-PORTAL-02 · E-5 cola de correo', () => {
  it('espera creciente con tope y configurable', () => {
    expect([1, 2, 3, 4, 5, 9].map((n) => backoffSeconds(n, {}))).toEqual([60, 300, 900, 3600, 14400, 14400]);
    expect(backoffSeconds(2, { PORTAL_MAIL_BACKOFF_SECONDS: '1,2' })).toBe(2);
    expect(maxAttempts({})).toBe(6);
    expect(maxAttempts({ PORTAL_MAIL_MAX_ATTEMPTS: '99' })).toBe(6);
    expect(maxAttempts({ PORTAL_MAIL_MAX_ATTEMPTS: '3' })).toBe(3);
  });
  it('transiciones: enviado, reintento y agotado', () => {
    const now = new Date('2026-11-10T12:00:00Z');
    expect(nextState(1, 6, 'ENVIADO', now, {}).status).toBe('ENVIADO');
    const r = nextState(2, 6, 'ERROR', now, {});
    expect(r.status).toBe('PENDIENTE'); expect(r.notification).toBe('REINTENTO'); expect(r.nextAttemptAt!.getTime() - now.getTime()).toBe(300_000);
    expect(nextState(6, 6, 'ERROR', now, {})).toMatchObject({ status: 'FALLIDO', notification: 'FALLIDO', nextAttemptAt: null });
  });
  it('nunca encola montos, RUT, enlaces de un solo uso ni diagnósticos', () => {
    for (const s of ['Liquidación $ 1.234.567', 'Monto 850.000', 'RUT 12345678-9', 'https://x/colaborador/restablecer#token=abc', 'Diagnóstico J11']) expect(containsSensitive(s), s).toBe(true);
    expect(safeTitle('Tu liquidación por $ 1.234.567')).toBe('Tienes una novedad en el Portal del Colaborador');
    expect(safeTitle('Solicitud AUS-2026-000001 aprobada')).toBe('Solicitud AUS-2026-000001 aprobada');
  });
});
