import { describe, expect, it } from 'vitest';
import { inScope, masterScope } from './scope.js';

const db = (rows: string[]) => ({ userLegalEntityScope: { findMany: async () => rows.map((legalEntityId) => ({ legalEntityId })) } });

describe('MNT-01 alcance por empresa obligatorio', () => {
  it('ADMIN legado y payroll.scope.global: sin restricción (excepciones documentadas)', async () => {
    expect(await masterScope(db(['A']), { userId: 'u', role: 'ADMIN' })).toBeNull();
    expect(await masterScope(db(['A']), { role: 'ADMIN' })).toBeNull(); // llamada interna de servicio
    expect(await masterScope(db([]), { userId: 'u', role: 'EMPLOYEE', permissions: ['payroll.scope.global'] })).toBeNull();
  });
  it('usuario con empresas asignadas: solo esas', async () => {
    expect(await masterScope(db(['A', 'B']), { userId: 'u', role: 'EMPLOYEE' })).toEqual(['A', 'B']);
  });
  it('sin empresas asignadas o sin identidad: ninguna (antes: todas)', async () => {
    expect(await masterScope(db([]), { userId: 'u', role: 'RRHH' })).toEqual([]);
    expect(await masterScope(db(['A']), { role: 'EMPLOYEE' })).toEqual([]);
    expect(await masterScope(db(['A']), null)).toEqual([]);
  });
  it('los registros comunes (sin empresa) son visibles para cualquier alcance', () => {
    expect(inScope([], null)).toBe(true);
    expect(inScope(['A'], 'A')).toBe(true);
    expect(inScope(['A'], 'B')).toBe(false);
    expect(inScope(null, 'B')).toBe(true);
  });
});
