import { describe, expect, it } from 'vitest';
import { canSeePerson, employersOf, honActive, inScope, laborActive, relationType, type HonRow, type LaborRow } from './person-context.js';

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const L = (id: string, le: string, from: string, to: string | null, isActive = true): LaborRow => ({ id, legalEntityId: le, startDate: d(from), endDate: to ? d(to) : null, isActive });
const H = (id: string, le: string, status: string): HonRow => ({ id, legalEntityId: le, status, startDate: d('2026-01-01'), endDate: d('2026-12-31') });
const TODAY = '2026-11-17';

describe('FICHA-ACC contexto de persona: tipo de relación', () => {
  it('colaborador solo con contrato de trabajo', () => expect(relationType(1, 0)).toBe('LABORAL'));
  it('colaborador con contrato laboral y honorarios: ambas relaciones, una sola identidad', () => expect(relationType(2, 1)).toBe('LABORAL_Y_HONORARIOS'));
  it('profesional externo exclusivamente a honorarios: no se le atribuye contrato laboral', () => expect(relationType(0, 3)).toBe('HONORARIOS'));
  it('persona sin relaciones', () => expect(relationType(0, 0)).toBe('SIN_RELACION'));
  it('usuario sin permiso de Honorarios: los honorarios no se revelan (null) ni cambian el tipo', () => {
    expect(relationType(1, null)).toBe('LABORAL');
    expect(relationType(0, null)).toBe('SIN_RELACION');
  });
});

describe('FICHA-ACC vigencias', () => {
  it('contrato laboral vigente, terminado, futuro e inactivo', () => {
    expect(laborActive(L('a', 'E1', '2020-01-01', null), TODAY)).toBe(true);
    expect(laborActive(L('b', 'E1', '2020-01-01', '2025-12-31'), TODAY)).toBe(false);
    expect(laborActive(L('c', 'E1', '2027-01-01', null), TODAY)).toBe(false);
    expect(laborActive(L('d', 'E1', '2020-01-01', null, false), TODAY)).toBe(false);
    expect(laborActive(L('e', 'E1', '2020-01-01', TODAY), TODAY)).toBe(true);
  });
  it('honorarios: solo el estado VIGENTE del módulo cuenta como vigente', () => {
    expect(honActive(H('h', 'E1', 'VIGENTE'))).toBe(true);
    for (const s of ['BORRADOR', 'FINALIZADO', 'ANULADO']) expect(honActive(H('h', 'E1', s))).toBe(false);
  });
});

describe('FICHA-ACC alcance por empleador', () => {
  const labor = [L('l1', 'E1', '2020-01-01', null)];
  const hon = [H('h1', 'E2', 'VIGENTE')];
  it('sin restricción ve todo', () => {
    expect(canSeePerson(labor, hon, null)).toBe(true);
    expect(inScope(labor, null)).toHaveLength(1);
  });
  it('otro empleador: sin relaciones en el alcance se rechaza', () => expect(canSeePerson(labor, hon, ['E3'])).toBe(false));
  it('alcance vacío (cuenta sin empresas) se rechaza si la persona tiene relaciones', () => expect(canSeePerson(labor, hon, [])).toBe(false));
  it('prestador exclusivo a honorarios en el alcance es visible aunque no tenga contrato laboral', () => expect(canSeePerson([], hon, ['E2'])).toBe(true));
  it('solo se informan las relaciones del alcance', () => {
    expect(inScope(labor, ['E2'])).toHaveLength(0);
    expect(inScope(hon, ['E2'])).toHaveLength(1);
  });
  it('persona sin relaciones registradas sigue el criterio de la ficha (visible)', () => expect(canSeePerson([], [], ['E1'])).toBe(true));
});

describe('FICHA-ACC empleadores vinculados', () => {
  it('una empresa con ambas relaciones aparece una vez, con los dos tipos', () => {
    const names = new Map([['E1', { name: 'Municipalidad Demo', rut: '69.000.000-0' }], ['E2', { name: 'Corporación', rut: null }]]);
    const out = employersOf([L('l1', 'E1', '2020-01-01', null), L('l2', 'E1', '2010-01-01', '2015-01-01')], [H('h1', 'E1', 'VIGENTE'), H('h2', 'E2', 'FINALIZADO')], names);
    expect(out).toEqual([
      { legalEntityId: 'E2', name: 'Corporación', rut: null, relations: ['HONORARIOS'] },
      { legalEntityId: 'E1', name: 'Municipalidad Demo', rut: '69.000.000-0', relations: ['LABORAL', 'HONORARIOS'] },
    ]);
  });
  it('sin permiso de Honorarios no se listan sus empresas', () => {
    expect(employersOf([], null, new Map())).toEqual([]);
  });
});
