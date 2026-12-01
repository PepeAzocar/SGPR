import { describe, expect, it } from 'vitest';
import { exclusiveScopeErrors, linkErrors, periodsOverlap, scopeOf, type ItemRef } from './profession-specialty.rules.js';

const P = (id: string, extra: Partial<ItemRef> = {}): ItemRef => ({ id, catalogType: 'PROFESSION', code: id, name: `Prof ${id}`, status: 'ACTIVE', effectiveFrom: '2026-01-01', effectiveTo: null, ...extra });
const S = (id: string, alcance?: string, extra: Partial<ItemRef> = {}): ItemRef => ({ id, catalogType: 'PROFESSIONAL_SPECIALTY', code: id, name: `Esp ${id}`, status: 'ACTIVE', effectiveFrom: '2026-01-01', effectiveTo: null, attributes: alcance ? { alcance } : {}, ...extra });
const L = (professionId: string, extra: Record<string, unknown> = {}) => ({ id: `l_${professionId}`, professionId, specialtyId: 's1', status: 'ACTIVE', effectiveFrom: '2026-01-01', effectiveTo: null, ...extra });

describe('PROF-ESP-01 asociación profesión ↔ especialidad', () => {
  it('alcance por defecto ESPECIFICA; reconoce EXCLUSIVA y TRANSVERSAL', () => {
    expect(scopeOf(null)).toBe('ESPECIFICA'); expect(scopeOf({ alcance: 'X' })).toBe('ESPECIFICA');
    expect(scopeOf({ alcance: 'EXCLUSIVA' })).toBe('EXCLUSIVA'); expect(scopeOf({ alcance: 'TRANSVERSAL' })).toBe('TRANSVERSAL');
  });
  it('una especialidad específica admite varias profesiones', () => {
    expect(linkErrors({ link: { professionId: 'p2', specialtyId: 's1', status: 'ACTIVE', effectiveFrom: '2026-06-01', effectiveTo: null }, others: [L('p1')], profession: P('p2'), specialty: S('s1'), activating: true })).toEqual([]);
  });
  it('rechaza el duplicado activo superpuesto de la misma profesión, pero no uno sucesivo', () => {
    expect(linkErrors({ link: { professionId: 'p1', specialtyId: 's1', status: 'ACTIVE', effectiveFrom: '2026-06-01', effectiveTo: null }, others: [L('p1')], profession: P('p1'), specialty: S('s1'), activating: true }).join()).toMatch(/Ya existe una asociación activa/);
    expect(linkErrors({ link: { professionId: 'p1', specialtyId: 's1', status: 'ACTIVE', effectiveFrom: '2026-06-01', effectiveTo: null }, others: [L('p1', { effectiveTo: '2026-05-31' })], profession: P('p1'), specialty: S('s1'), activating: true })).toEqual([]);
  });
  it('una especialidad exclusiva no admite otra profesión en el mismo período', () => {
    const e = linkErrors({ link: { professionId: 'p2', specialtyId: 's1', status: 'ACTIVE', effectiveFrom: '2026-06-01', effectiveTo: null }, others: [L('p1')], profession: P('p2'), specialty: S('s1', 'EXCLUSIVA'), activating: true, professionName: () => 'Enfermería' });
    expect(e.join()).toMatch(/exclusiva y ya está asociada a «Enfermería»/);
    expect(linkErrors({ link: { professionId: 'p2', specialtyId: 's1', status: 'ACTIVE', effectiveFrom: '2026-06-01', effectiveTo: null }, others: [L('p1', { effectiveTo: '2026-05-31' })], profession: P('p2'), specialty: S('s1', 'EXCLUSIVA'), activating: true })).toEqual([]);
  });
  it('no asocia elementos inactivos al activar, pero sí conserva/inactiva asociaciones existentes', () => {
    expect(linkErrors({ link: { professionId: 'p1', specialtyId: 's1', status: 'ACTIVE', effectiveFrom: '2026-06-01', effectiveTo: null }, others: [], profession: P('p1', { status: 'INACTIVE' }), specialty: S('s1'), activating: true }).join()).toMatch(/profesión .* está inactiva/);
    expect(linkErrors({ link: { id: 'x', professionId: 'p1', specialtyId: 's1', status: 'INACTIVE', effectiveFrom: '2026-06-01', effectiveTo: '2026-07-01' }, others: [], profession: P('p1', { status: 'INACTIVE' }), specialty: S('s1'), activating: false })).toEqual([]);
  });
  it('valida tipos y vigencias', () => {
    expect(linkErrors({ link: { professionId: 'p1', specialtyId: 's1', status: 'ACTIVE', effectiveFrom: '2026-06-01', effectiveTo: '2026-05-01' }, others: [], profession: P('p1'), specialty: S('s1'), activating: true }).join()).toMatch(/no puede ser anterior/);
    expect(linkErrors({ link: { professionId: 's9', specialtyId: 's1', status: 'ACTIVE', effectiveFrom: '2026-06-01', effectiveTo: null }, others: [], profession: S('s9'), specialty: S('s1'), activating: true }).join()).toMatch(/no existe en el catálogo de Profesiones/);
    expect(linkErrors({ link: { professionId: 'p1', specialtyId: 's1', status: 'ACTIVE', effectiveFrom: '2025-01-01', effectiveTo: '2025-12-31' }, others: [], profession: P('p1'), specialty: S('s1'), activating: true }).join()).toMatch(/no coincide con la vigencia/);
  });
  it('marcar exclusiva exige no tener asociaciones activas simultáneas con varias profesiones', () => {
    expect(exclusiveScopeErrors('X', [L('p1'), L('p2')]).length).toBe(1);
    expect(exclusiveScopeErrors('X', [L('p1'), L('p2', { status: 'INACTIVE' })])).toEqual([]);
    expect(exclusiveScopeErrors('X', [L('p1', { effectiveTo: '2026-03-31' }), L('p2', { effectiveFrom: '2026-04-01' })])).toEqual([]);
    expect(periodsOverlap({ effectiveFrom: '2026-01-01', effectiveTo: null }, { effectiveFrom: '2030-01-01', effectiveTo: null })).toBe(true);
  });
});
