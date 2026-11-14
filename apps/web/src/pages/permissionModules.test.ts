// Se ejecuta con el vitest del API:  node ../api/node_modules/vitest/vitest.mjs run --root . src/pages
import { describe, expect, it } from 'vitest';
import { MODULE_LABELS, permissionModules } from './permissionModules';

describe('AUT-01 Roles y perfiles: módulos de permisos', () => {
  it('muestra todos los módulos que existen, también los no previstos', () => {
    const mods = permissionModules([{ module: 'VACATIONS' }, { module: 'PEOPLE' }, { module: 'MASTERDATA' }, { module: 'NUEVO_MODULO' }, { module: 'PEOPLE' }]);
    expect(mods).toEqual(['PEOPLE', 'MASTERDATA', 'NUEVO_MODULO', 'VACATIONS']);
  });
  it('antes se ocultaban 9 módulos: ahora todos tienen denominación', () => {
    for (const m of ['CERTIFICATES', 'DOCUMENTS', 'FAMILY_ALLOWANCE', 'MEDICAL_LEAVES', 'ORGANIZATION', 'PORTAL', 'SIGNATURE', 'VACATIONS']) expect(MODULE_LABELS[m]).toBeTruthy();
  });
});
