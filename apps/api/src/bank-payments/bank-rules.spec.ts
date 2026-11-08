import { describe, expect, it } from 'vitest';
import { applyOutcome, batchDone, canRetry, maskAccount, sharedAccounts, validAccount } from './bank-rules.js';

describe('reglas de transferencias', () => {
  it('sigue la secuencia del banco', () => {
    expect(applyOutcome('CARGADA', 'ACEPTADA', '100')).toEqual({ status: 'ACEPTADA' });
    expect(applyOutcome('ACEPTADA', 'EJECUTADA', '100', '100')).toEqual({ status: 'EJECUTADA' });
    expect(applyOutcome('EJECUTADA', 'DEVUELTA', '100')).toEqual({ status: 'DEVUELTA' });
  });
  it('no acepta saltos ni ejecución sin monto', () => {
    expect(applyOutcome('PENDIENTE', 'EJECUTADA', '1', '1')).toHaveProperty('error');
    expect(applyOutcome('RECHAZADA', 'EJECUTADA', '1', '1')).toHaveProperty('error');
    expect(applyOutcome('CARGADA', 'EJECUTADA', '1')).toHaveProperty('error');
  });
  it('un monto distinto es discrepancia', () => expect(applyOutcome('CARGADA', 'EJECUTADA', '100', '90')).toEqual({ status: 'DISCREPANCIA' }));
  it('solo se reintenta lo rechazado o devuelto', () => { expect(canRetry('RECHAZADA')).toBe(true); expect(canRetry('DEVUELTA')).toBe(true); expect(canRetry('EJECUTADA')).toBe(false); expect(canRetry('CONCILIADA')).toBe(false); });
  it('el lote termina sin transferencias en curso', () => { expect(batchDone(['CONCILIADA', 'RECHAZADA'])).toBe(true); expect(batchDone(['CONCILIADA', 'EJECUTADA'])).toBe(false); });
  it('enmascara la cuenta', () => { expect(maskAccount('1234567890')).toBe('******7890'); expect(maskAccount('12')).toBe('****'); });
  it('valida el formato de cuenta', () => { expect(validAccount('00-123-456')).toBe(true); expect(validAccount('ABC')).toBe(false); });
  it('detecta una cuenta compartida entre personas', () => {
    expect([...sharedAccounts([{ employeeId: 'a', bankId: 'b', accountNumber: '1' }, { employeeId: 'c', bankId: 'b', accountNumber: '1' }, { employeeId: 'd', bankId: 'b', accountNumber: '2' }])]).toEqual(['a', 'c']);
  });
});
