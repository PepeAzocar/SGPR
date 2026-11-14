// Pruebas del menú lateral. Se ejecutan con el vitest del API:
//   node ../api/node_modules/vitest/vitest.mjs run --root . src/navigation
import { describe, expect, it } from 'vitest';
import type { AuthUser } from '../auth/AuthContext';
import { landingPath } from '../auth/landing';
import { visibleLinks } from './menu';

const user = (role: AuthUser['role'], accessRoles: string[], permissions: string[]): AuthUser => ({ id: 'u', email: 'u@x.cl', role, accessRoles, permissions });
const approver = user('EMPLOYEE', ['SIGNATURE_APPROVER'], ['documents.view', 'signature.view', 'signature.approve']);

describe('Menú lateral — aprobador de firmas (SIGNATURE_APPROVER)', () => {
  const links = visibleLinks(approver);

  it('muestra las opciones de Firma Electrónica autorizadas por signature.view', () => {
    for (const p of ['/electronic-signature/requests', '/electronic-signature/in-progress', '/electronic-signature/completed', '/electronic-signature/rejected']) expect(links).toContain(p);
  });

  it('no muestra la configuración de proveedores (exige signature.config)', () => {
    expect(links).not.toContain('/electronic-signature/providers');
  });

  it('no expone opciones administrativas de Gestión de Personas, Nómina, Utilidades ni Seguridad', () => {
    for (const p of ['/employees', '/contracts', '/positions', '/leaves', '/concept-master', '/payroll-periods', '/legal-entities', '/catalogs', '/security/users', '/security/roles', '/']) expect(links).not.toContain(p);
  });

  it('mantiene el Portal del Colaborador y aterriza en Solicitudes de firma', () => {
    expect(links).toContain('/portal');
    expect(landingPath(approver)).toBe('/electronic-signature/requests');
  });
});

describe('Menú lateral — sin regresiones', () => {
  it('colaborador legado sin roles: solo el portal', () => {
    expect(visibleLinks(user('EMPLOYEE', [], []))).toEqual(['/portal']);
  });

  it('administrador: ve todo, incluida la configuración de proveedores', () => {
    const l = visibleLinks(user('ADMIN', [], []));
    for (const p of ['/', '/employees', '/electronic-signature/providers', '/security/users', '/document-management/employee-files']) expect(l).toContain(p);
  });

  it('operador con people.view y signature.config ve Gestión de Personas y proveedores', () => {
    const l = visibleLinks(user('EMPLOYEE', ['HR_OPERATOR', 'SIGNATURE_ADMIN'], ['people.view', 'signature.view', 'signature.config']));
    expect(l).toContain('/employees');
    expect(l).toContain('/electronic-signature/providers');
    expect(l).not.toContain('/security/users');
  });

  it('usuario con solo documents.view: Gestión Documental sin Firma Electrónica', () => {
    const l = visibleLinks(user('EMPLOYEE', ['DOCUMENT_QUERY'], ['documents.view']));
    expect(l).toContain('/document-management/employee-files');
    expect(l.some((p) => p.startsWith('/electronic-signature'))).toBe(false);
    expect(l).not.toContain('/employees');
  });
});

describe('Menú lateral — MNT-01 perfiles granulares de mantenedores', () => {
  it('un perfil solo con permisos masterdata ve «Mantenedores y parámetros» y nada más de Utilidades', () => {
    const l = visibleLinks(user('EMPLOYEE', ['MNT_POS'], ['masterdata.positions.view', 'masterdata.positions.create']));
    expect(l).toContain('/system-parameters');
    expect(l).not.toContain('/catalogs');
    expect(l).not.toContain('/legal-parameters');
  });
  it('sin permisos masterdata no aparece para un perfil RBAC sin Utilidades', () => {
    expect(visibleLinks(user('EMPLOYEE', ['SIGNATURE_APPROVER'], ['signature.view']))).not.toContain('/system-parameters');
  });
  it('ADMIN lo ve', () => {
    expect(visibleLinks(user('ADMIN', [], []))).toContain('/system-parameters');
  });
});
