import { describe, expect, it } from 'vitest';
import { formatRut, markHomonyms, normalize, parseQuery, searchable, situation, sqlNormalize } from './people-search.js';

describe('buscador de personas: términos', () => {
  it('ignora mayúsculas y tildes', () => expect(normalize('MARÍA José Núñez')).toBe('maria jose nunez'));
  it('RUT completo con formato', () => expect(parseQuery('12.345.678-5')).toEqual({ rut: '123456785', words: [] }));
  it('RUT parcial', () => expect(parseQuery('1234')).toEqual({ rut: '1234', words: [] }));
  it('RUT con K', () => expect(parseQuery('9.876.543-k').rut).toBe('9876543k'));
  it('nombres y apellidos parciales', () => expect(parseQuery('Mar Gonz')).toEqual({ rut: null, words: ['mar', 'gonz'] }));
  it('nombre compuesto y segundo apellido', () => expect(parseQuery('María José Soto').words).toEqual(['maria', 'jose', 'soto']));
  it('combinado nombre y RUT', () => expect(parseQuery('gonzalez 1234')).toEqual({ rut: '1234', words: ['gonzalez'] }));
  it('neutraliza comodines SQL', () => expect(parseQuery('a%b_c').words).toEqual(['abc']));
  it('nombres con apóstrofo y guion', () => expect(parseQuery("O'Higgins Pérez-Cotapos").words).toEqual(["o'higgins", 'perez-cotapos']));
  it('SQL quita tildes de mayúsculas antes de lower()', () => { const sql = sqlNormalize('x'); expect(sql.startsWith('lower(translate(x')).toBe(true); expect(sql).toContain('Ñ'); expect(sql).toContain('Á'); });
  it('evita búsquedas de una letra', () => { expect(searchable(parseQuery('m'))).toBe(false); expect(searchable(parseQuery('ma'))).toBe(true); expect(searchable(parseQuery(''))).toBe(false); });
});

describe('buscador de personas: resultados', () => {
  const today = '2026-11-09';
  it('activo, futuro ingreso y desvinculado', () => {
    expect(situation([{ startDate: '2020-01-01', endDate: null }], today)).toBe('ACTIVO');
    expect(situation([{ startDate: '2026-12-01', endDate: null }], today)).toBe('FUTURO_INGRESO');
    expect(situation([{ startDate: '2020-01-01', endDate: '2025-01-31' }], today)).toBe('DESVINCULADO');
    expect(situation([], today)).toBe('SIN_CONTRATO');
  });
  it('un contrato vigente prima sobre uno terminado', () => expect(situation([{ startDate: '2018-01-01', endDate: '2019-01-01' }, { startDate: '2020-01-01', endDate: null }], today)).toBe('ACTIVO'));
  it('formato de RUT para mostrar', () => { expect(formatRut('123456785')).toBe('12.345.678-5'); expect(formatRut('9876543-k')).toBe('9.876.543-K'); expect(formatRut(null)).toBeNull(); });
  it('marca homónimos para diferenciarlos', () => {
    const r = markHomonyms([{ fullName: 'María González Pérez' }, { fullName: 'MARIA GONZALEZ PEREZ' }, { fullName: 'María González Soto' }]);
    expect(r.map((x) => x.similarName)).toEqual([true, true, false]);
  });
});
