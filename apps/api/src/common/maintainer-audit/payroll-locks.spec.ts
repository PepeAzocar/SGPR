import { describe, expect, it } from 'vitest';
import { blockingLocks, describeLocks, locksIn, toLocks, type LockSource } from './payroll-locks.js';

const nov = { year: 2026, month: 11 };
const proc = (id: string, type: string, status: string, correctionNumber: number | null = null) => ({ id, type, status, correctionNumber, paymentLockedAt: null });
const r = (status: string, process: LockSource['process'], payrollPeriod = nov): LockSource => ({ status, process, payrollPeriod });

describe('bloqueos por nómina', () => {
  it('distingue calculada, aprobada y cerrada; solo las dos últimas bloquean', () => {
    const l = toLocks([r('CALCULATED', proc('a', 'REGULAR', 'CALCULATED')), r('CALCULATED', proc('b', 'CORRECTION', 'APPROVED', 1)), r('FINAL', proc('c', 'REGULAR', 'CLOSED'), { year: 2026, month: 10 })]);
    expect(l.map((x) => [x.period, x.state, x.blocking])).toEqual([['2026-10', 'CLOSED', true], ['2026-11', 'CALCULATED', false], ['2026-11', 'APPROVED', true]]);
    expect(blockingLocks(l)).toHaveLength(2);
  });
  it('una corrección aprobada no se presenta como cerrada', () => {
    expect(describeLocks(toLocks([r('CALCULATED', proc('b', 'CORRECTION', 'APPROVED', 1))]))).toBe('Corrección N° 1 2026-11 (Aprobada)');
  });
  it('los pagos autorizados bloquean sin marcarla como cerrada', () => {
    const [l] = toLocks([r('CALCULATED', { ...proc('a', 'REGULAR', 'CALCULATED'), paymentLockedAt: new Date() })]);
    expect([l.state, l.blocking, l.paymentLocked]).toEqual(['APPROVED', true, true]);
  });
  it('ignora procesos anulados y deja una fila por nómina', () => {
    expect(toLocks([r('CALCULATED', proc('x', 'CORRECTION', 'CANCELLED', 2))])).toEqual([]);
    expect(toLocks([r('CALCULATED', proc('a', 'REGULAR', 'CALCULATED')), r('FINAL', proc('a', 'REGULAR', 'CLOSED'))]).map((x) => x.state)).toEqual(['CLOSED']);
  });
  it('filtra por la vigencia del registro', () => {
    const l = toLocks([r('FINAL', proc('a', 'REGULAR', 'CLOSED'))]);
    expect(locksIn(l, { from: '2026-12-01', to: null })).toEqual([]);
    expect(locksIn(l, { from: '2026-11-15', to: null })).toHaveLength(1);
  });
});
