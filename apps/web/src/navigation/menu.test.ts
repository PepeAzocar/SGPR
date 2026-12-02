// Pruebas del menú lateral. Se ejecutan con el vitest del API:
//   node ../api/node_modules/vitest/vitest.mjs run --root . src/navigation
import { describe, expect, it } from 'vitest';
import type { AuthUser } from '../auth/AuthContext';
import { landingPath } from '../auth/landing';
import { HOME_LEVEL_1, HOME_LEVEL_2, HOME_LEVEL_3, visibleHomeModules } from './homeModules';
import { findTrail, menuTree, visibleLinks, type NavGroupNode, type NavNode } from './menu';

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
    expect(l).toContain('/verificar-documento'); // DOC-01: Verificación documental en Gestión Documental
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

describe('Menú — UI-01 reorganización (Estructura Organizacional y Gestión de Honorarios)', () => {
  const top = (label: string) => menuTree.find((n): n is NavGroupNode => n.type === 'group' && n.label === label);
  const paths = (nodes: NavNode[]): string[] => nodes.flatMap((n) => n.type === 'link' ? [n.to] : paths(n.children));

  it('Estructura Organizacional está en el primer nivel, con Posiciones y el permiso people.view', () => {
    const org = top('Estructura Organizacional');
    expect(org?.permission).toBe('people.view');
    expect(paths(org!.children)).toEqual(expect.arrayContaining(['/org-designer', '/org-structure', '/positions', '/cargos']));
    expect(paths(top('Gestión de Personas')!.children)).not.toContain('/positions');
  });

  it('Gestión de Honorarios es un módulo propio y los contratos a honorarios siguen en Contratos', () => {
    const hon = top('Gestión de Honorarios');
    expect(hon?.permission).toBe('honorarios.view');
    expect(paths(hon!.children)).toEqual(expect.arrayContaining(['/honorarios', '/honorarios/prestadores', '/honorarios/boletas', '/honorarios/nomina']));
    expect(paths(top('Gestión de Personas')!.children)).toEqual(expect.arrayContaining(['/contracts', '/honorarios']));
  });

  it('la ruta de navegación prioriza el módulo propio sobre el acceso repetido', () => {
    expect(findTrail('/honorarios')).toEqual(['Gestión de Honorarios', 'Contratos de honorarios']);
    expect(findTrail('/positions')).toEqual(['Estructura Organizacional', 'Posiciones']);
    expect(findTrail('/accumulators')).toEqual(['Nómina', 'Acumuladores']);
    expect(findTrail('/work-requests', '?tipo=OVERTIME')).toEqual(['Gestión de Personas', 'Reg. Hrs. Extras']);
  });

  it('un perfil solo de Honorarios no ve Gestión de Personas ni Estructura, pero sí sus contratos', () => {
    const l = visibleLinks(user('EMPLOYEE', ['HON_OPERATOR'], ['honorarios.view']));
    expect(l).toContain('/honorarios/prestadores');
    expect(l).toContain('/honorarios');
    for (const p of ['/employees', '/contracts', '/positions', '/org-structure']) expect(l).not.toContain(p);
  });

  it('un perfil de Gestión de Personas sin honorarios.view ve Posiciones pero no los contratos a honorarios', () => {
    const l = visibleLinks(user('EMPLOYEE', ['HR_OPERATOR'], ['people.view']));
    expect(l).toContain('/positions');
    expect(l).toContain('/contracts');
    expect(l).not.toContain('/honorarios');
  });
});

describe('Pantalla principal Bento — UI-01', () => {
  const all = [...HOME_LEVEL_1, ...HOME_LEVEL_2, ...HOME_LEVEL_3];
  const menuPaths = (nodes: NavNode[]): string[] => nodes.flatMap((n) => n.type === 'link' ? (n.pending ? [] : [n.to]) : menuPaths(n.children));
  const pendingLabels = (nodes: NavNode[]): string[] => nodes.flatMap((n) => n.type === 'link' ? (n.pending ? [n.label] : []) : pendingLabels(n.children));

  it('solo usa rutas que ya existen en el menú (no inventa accesos)', () => {
    const known = new Set(menuPaths(menuTree));
    for (const m of all) for (const x of m.shortcuts) {
      if (x.pending) expect(pendingLabels(menuTree)).toContain(x.label);
      else expect(known.has(x.to), `${m.title} → ${x.to}`).toBe(true);
    }
  });

  it('respeta los permisos del menú: un perfil de Gestión de Personas no ve Seguridad ni Honorarios', () => {
    const keys = (mods: typeof all) => mods.map((m) => m.key);
    const hr = user('EMPLOYEE', ['HR_OPERATOR'], ['people.view']);
    expect(keys(visibleHomeModules(HOME_LEVEL_1, hr))).toEqual(expect.arrayContaining(['people', 'org', 'contracts']));
    expect(keys(visibleHomeModules(HOME_LEVEL_1, hr))).not.toContain('honorarios');
    expect(keys(visibleHomeModules(HOME_LEVEL_3, hr))).not.toContain('security');
    const contracts = visibleHomeModules(HOME_LEVEL_1, hr).find((m) => m.key === 'contracts')!;
    expect(contracts.shortcuts.map((x) => x.to)).not.toContain('/honorarios');
  });

  it('el administrador ve los tres niveles completos', () => {
    const admin = user('ADMIN', [], []);
    expect(visibleHomeModules(HOME_LEVEL_1, admin)).toHaveLength(6);
    expect(visibleHomeModules(HOME_LEVEL_2, admin)).toHaveLength(6);
    expect(visibleHomeModules(HOME_LEVEL_3, admin)).toHaveLength(4);
  });
});
