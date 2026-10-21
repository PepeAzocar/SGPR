import { describe, expect, it } from 'vitest';
import { dayOfDate, toDateOnly } from './date-only.js';

describe('fechas sin hora (vigencias)', () => {
  it('guarda exactamente el día informado, a las 00:00 UTC', () => {
    expect((toDateOnly('2026-10-01') as Date).toISOString()).toBe('2026-10-01T00:00:00.000Z');
    expect(dayOfDate(toDateOnly('2026-11-01T00:00:00-03:00') as Date)).toBe('2026-11-01');
    expect(dayOfDate(toDateOnly('2026-10-01T03:00:00.000Z') as Date)).toBe('2026-10-01');
  });

  it('rechaza días inexistentes y textos que no son fecha', () => {
    expect(Number.isNaN((toDateOnly('2026-02-30') as Date).getTime())).toBe(true);
    expect(Number.isNaN((toDateOnly('30-09-2026') as Date).getTime())).toBe(true);
  });

  it('respeta los vacíos (campo opcional) y el null (vigente)', () => {
    expect(toDateOnly(undefined)).toBeUndefined();
    expect(toDateOnly('')).toBeUndefined();
    expect(toDateOnly(null)).toBeNull();
  });
});
