import { describe, expect, it } from 'vitest';
import { addDays, chronologyErrors, closedPeriodsIn, dayOf, overlapping, parseDay, recordIssues, toDate } from './afp-rules.js';

describe('AFP — fechas civiles exactas', () => {
  it('conserva día, mes y año ingresados (ISO y DD-MM-AAAA)', () => {
    expect(parseDay('2026-11-01', 'x')).toBe('2026-11-01');
    expect(parseDay('01-11-2026', 'x')).toBe('2026-11-01');
    expect(parseDay('2026-11-01T00:00:00.000Z', 'x')).toBe('2026-11-01');
    expect(dayOf(toDate(parseDay('1999-06-01', 'x')))).toBe('1999-06-01');
    expect(dayOf(toDate('2026-11-01'))).toBe('2026-11-01');
  });
  it('rechaza fechas inexistentes, con hora, fuera de rango o vacías (nunca las ajusta)', () => {
    for (const v of ['2026-02-30', '2026-13-01', '9999-12-31', '1850-01-01', '', '2026-11-01T15:30:00Z', '2026/11/01x', null]) expect(() => parseDay(v, 'Vigente desde')).toThrow();
  });
  it('acepta 29 de febrero solo en año bisiesto', () => {
    expect(parseDay('2000-02-29', 'x')).toBe('2000-02-29');
    expect(() => parseDay('1999-02-29', 'x')).toThrow();
  });
  it('cierra el día anterior aun con cambio de mes y de año', () => {
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
    expect(addDays('2000-03-01', -1)).toBe('2000-02-29');
    expect(addDays('1999-01-01', -1)).toBe('1998-12-31');
  });
});

describe('AFP — cronología y vigencias', () => {
  const ok = { affiliationDate: '1998-03-01', afpJoinDate: '2005-07-01', effectiveFrom: '2026-01-01', effectiveTo: null };
  it('acepta un orden coherente', () => expect(chronologyErrors(ok, '2026-11-07')).toEqual([]));
  it('detecta incorporación anterior a la afiliación, vigencia anterior a la incorporación y fechas futuras', () => {
    expect(chronologyErrors({ ...ok, afpJoinDate: '1990-01-01' }, '2026-11-07').join()).toMatch(/anterior a la afiliación/);
    expect(chronologyErrors({ ...ok, effectiveFrom: '2004-01-01' }, '2026-11-07').join()).toMatch(/Vigente desde/);
    expect(chronologyErrors({ ...ok, affiliationDate: '2027-01-01', afpJoinDate: '2027-01-01', effectiveFrom: '2027-01-01' }, '2026-11-07').join()).toMatch(/futura/);
    expect(chronologyErrors({ ...ok, effectiveTo: '2025-12-31' }, '2026-11-07').join()).toMatch(/Vigente hasta/);
  });
  it('detecta superposición de vigencias (abiertas y cerradas)', () => {
    const others = [{ id: 'a', from: '2020-01-01', to: '2025-12-31' }, { id: 'b', from: '2026-01-01', to: null }];
    expect(overlapping({ id: 'c', from: '2025-06-01', to: '2025-12-31' }, others).map((o) => o.id)).toEqual(['a']);
    expect(overlapping({ id: 'c', from: '2027-01-01', to: null }, others).map((o) => o.id)).toEqual(['b']);
    expect(overlapping({ id: 'c', from: '2019-01-01', to: '2019-12-31' }, others)).toEqual([]);
  });
  it('identifica los períodos de liquidaciones cerradas alcanzados por una vigencia', () => {
    const closed = [{ year: 2026, month: 9 }, { year: 2026, month: 10 }, { year: 2025, month: 12 }];
    expect(closedPeriodsIn({ from: '2026-10-15', to: null }, closed)).toEqual(['2026-10']);
    expect(closedPeriodsIn({ from: '2026-11-01', to: null }, closed)).toEqual([]);
    expect(closedPeriodsIn({ from: '2025-12-31', to: '2026-01-01' }, closed)).toEqual(['2025-12']);
  });
});

describe('AFP — informe de integridad', () => {
  const base = { affiliationDate: toDate('2026-01-01'), afpJoinDate: toDate('2026-01-01'), effectiveFrom: toDate('2026-01-01'), effectiveTo: null, status: 'ACTIVE', afpCommissionPct: 1.44, mandatoryContributionPct: 10, fundType: 'A' };
  it('registro coherente sin observaciones', () => expect(recordIssues(base, '2026-11-07')).toEqual([]));
  it('detecta fechas con hora, año 9999, comisión en cero y estado inconsistente', () => {
    const issues = recordIssues({ ...base, effectiveFrom: new Date('9999-12-31T00:00:00Z'), affiliationDate: new Date('2026-09-01T19:33:38.206Z'), afpCommissionPct: 0, status: 'FINISHED' }, '2026-11-07').join(' | ');
    expect(issues).toMatch(/tiene hora/);
    expect(issues).toMatch(/fuera de rango \(9999\)/);
    expect(issues).toMatch(/Comisión AFP vacía o en 0/);
    expect(issues).toMatch(/FINALIZADA sin fecha de término/);
  });
});
