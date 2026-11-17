// Se ejecuta con el vitest del API:  node ../api/node_modules/vitest/vitest.mjs run --root . src/lib
import { describe, expect, it } from 'vitest';
import { historyQuery } from './laborHistory';

describe('MOV-01 consulta del historial', () => {
  it('sin filtros solo envía el RUN de control', () => {
    expect(historyQuery({ dateMode: 'effective' }, '12345678-5')).toBe('?rut=12345678-5');
    expect(historyQuery({ dateMode: 'effective' })).toBe('');
  });
  it('Fecha Efectiva (por defecto) o fecha de registro', () => {
    expect(historyQuery({ dateMode: 'registered', from: '2026-06-01', to: '2026-06-30' })).toBe('?dateMode=registered&from=2026-06-01&to=2026-06-30');
    expect(historyQuery({ dateMode: 'effective', from: '2026-06-01' })).toBe('?from=2026-06-01');
  });
  it('descarta fechas mal formadas y codifica valores', () => {
    expect(historyQuery({ dateMode: 'effective', from: '15-06-2026', event: 'PAY CHANGE&x=1' })).toBe('?event=PAY+CHANGE%26x%3D1');
  });
  it('marcas booleanas solo cuando están activas', () => {
    expect(historyQuery({ dateMode: 'effective', onlyFuture: true, onlyPayroll: false, onlyRectifications: true })).toBe('?onlyFuture=true&onlyRectifications=true');
  });
});
