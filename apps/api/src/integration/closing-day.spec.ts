import { closingDayFor } from './closing-day.js';

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);

describe('cierre de la vigencia reemplazada', () => {
  it('termina el día previo al inicio de la nueva (sin día compartido)', () => {
    expect(closingDayFor(d('2026-01-01'), d('2026-11-01')).toISOString().slice(0, 10)).toBe('2026-10-31');
    expect(closingDayFor(d('2026-01-01'), '2026-03-01').toISOString().slice(0, 10)).toBe('2026-02-28');
  });
  it('reemplazo el mismo día: conserva el criterio previo (queda como incidencia, no se elige una)', () => {
    expect(closingDayFor(d('2026-01-01'), d('2026-01-01')).toISOString().slice(0, 10)).toBe('2026-01-01');
  });
});
