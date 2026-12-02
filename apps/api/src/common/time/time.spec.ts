import { formatCivil, formatInstant, todayCivil, zoneLabel } from './time.js';

describe('TZ-01 política de fechas y horas', () => {
  it('presenta instantes en America/Santiago con horario de verano (UTC-3) e invierno (UTC-4), sin desfases fijos', () => {
    expect(formatInstant('2026-12-01T23:07:55.869Z')).toBe('01-12-2026 20:07'); // verano: UTC-3
    expect(formatInstant('2026-07-01T23:07:00.000Z')).toBe('01-07-2026 19:07'); // invierno: UTC-4
    expect(zoneLabel('2026-12-01T12:00:00Z')).toBe('GMT-3'); expect(zoneLabel('2026-07-01T12:00:00Z')).toBe('GMT-4');
  });
  it('cambio de hora de abril (fin de horario de verano) y septiembre (inicio): la hora civil salta según IANA', () => {
    // 2026-04-05 03:00 UTC-3 → 2026-04-05 02:00 UTC-4 (la hora 23:00–24:00 del sábado se repite en UTC)
    expect(formatInstant('2026-04-05T02:30:00Z')).toBe('04-04-2026 23:30');
    expect(formatInstant('2026-04-05T03:30:00Z')).toBe('04-04-2026 23:30');
    // 2026-09-06: de UTC-4 a UTC-3 (no existe la hora 00:00–01:00 local)
    expect(formatInstant('2026-09-06T03:59:00Z')).toBe('05-09-2026 23:59');
    expect(formatInstant('2026-09-06T04:00:00Z')).toBe('06-09-2026 01:00');
  });
  it('«hoy» es la fecha civil de la empresa, no la UTC', () => {
    expect(todayCivil(undefined, new Date('2026-12-02T01:30:00Z'))).toBe('2026-12-01'); // 22:30 en Chile
    expect(todayCivil('UTC', new Date('2026-12-02T01:30:00Z'))).toBe('2026-12-02');
    expect(todayCivil('Zona/Inexistente', new Date('2026-12-02T01:30:00Z'))).toBe('2026-12-01');
  });
  it('fechas civiles no se convierten de zona', () => {
    expect(formatCivil('2026-11-30T00:00:00.000Z')).toBe('30-11-2026'); expect(formatCivil(new Date('9999-12-31T00:00:00Z'))).toBe('31-12-9999');
  });
});
