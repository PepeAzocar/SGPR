import { describe, expect, it } from 'vitest';
import { BY_KEY, granularAllows, granularRouteGrant, MAINTAINERS, opOf, resolveMaintainer } from './registry.js';

const u = (...p: string[]) => ({ role: 'EMPLOYEE', permissions: p });

describe('MNT-01 registro de mantenedores', () => {
  it('claves únicas y recursos únicos', () => {
    expect(new Set(MAINTAINERS.map((m) => m.key)).size).toBe(MAINTAINERS.length);
    expect(new Set(MAINTAINERS.map((m) => m.resource)).size).toBe(MAINTAINERS.length);
  });
  it('resuelve el mantenedor por el recurso más largo', () => {
    expect(resolveMaintainer('position-catalogs/GRADE/abc')?.def.key).toBe('pos.GRADE');
    expect(resolveMaintainer('position-catalogs')).toBeNull();
    expect(resolveMaintainer('cargos')?.rest).toEqual([]);
    expect(resolveMaintainer('employees/1')).toBeNull();
  });
  it('clasifica la operación de cada solicitud', () => {
    const d = BY_KEY.get('contract-types')!, p = BY_KEY.get('pos.GRADE')!;
    expect(opOf(d, 'GET', [], null)).toBe('view');
    expect(opOf(d, 'POST', [], {})).toBe('create');
    expect(opOf(d, 'PATCH', ['x'], { name: 'a' })).toBe('update');
    expect(opOf(d, 'PATCH', ['x'], { isActive: false })).toBe('status');
    expect(opOf(d, 'PATCH', ['x'], { status: 'INACTIVE', effectiveTo: '2026-01-01' })).toBe('status');
    expect(opOf(d, 'PATCH', ['x'], { effectiveTo: '2026-01-01' })).toBe('update');
    expect(opOf(d, 'DELETE', ['x'], null)).toBe('delete');
    expect(opOf(p, 'DELETE', ['x'], null)).toBe('status'); // el DELETE oficial solo desactiva
    expect(opOf(d, 'POST', ['x', 'otra-accion'], null)).toBeNull();
  });
  it('concesión granular explícita por área y operación; sensibles exigen masterdata.sensitive', () => {
    const grade = BY_KEY.get('pos.GRADE')!, afp = BY_KEY.get('afp-entities')!;
    expect(granularAllows(u('masterdata.positions.create'), grade, 'create')).toBe(true);
    expect(granularAllows(u('masterdata.positions.create'), grade, 'update')).toBe(false);
    expect(granularAllows(u('masterdata.org.create'), grade, 'create')).toBe(false);
    expect(granularAllows(u('masterdata.social.update'), afp, 'update')).toBe(false);
    expect(granularAllows(u('masterdata.social.update', 'masterdata.sensitive'), afp, 'update')).toBe(true);
    expect(granularAllows(u('masterdata.social.view'), afp, 'view')).toBe(true);
  });
  it('el rol ADMIN no obtiene permisos granulares implícitos', () => {
    expect(granularAllows({ role: 'ADMIN', permissions: [] } as never, BY_KEY.get('banks')!, 'export')).toBe(false);
    expect(granularRouteGrant({ role: 'ADMIN', permissions: [] } as never, 'POST', '/api/banks', {})).toBe(false);
  });
  it('rutas: concede solo la operación y el área autorizadas', () => {
    const user = u('masterdata.positions.create', 'masterdata.positions.view');
    expect(granularRouteGrant(user, 'POST', '/api/position-catalogs/COMPETENCY', { code: 'X' })).toBe(true);
    expect(granularRouteGrant(user, 'PATCH', '/api/position-catalogs/COMPETENCY/1', { name: 'X' })).toBe(false);
    expect(granularRouteGrant(user, 'POST', '/api/banks', {})).toBe(false);
    expect(granularRouteGrant(user, 'GET', '/api/position-catalogs/GRADE?status=ACTIVE', null)).toBe(true);
    expect(granularRouteGrant(user, 'GET', '/api/employees', null)).toBe(false);
  });
  it('ORG-DEL: eliminar o desactivar cargos con el permiso del área', () => {
    expect(granularRouteGrant(u('masterdata.org.delete'), 'POST', '/api/org-objects/cargo/1/execute', { mode: 'DELETE' })).toBe(true);
    expect(granularRouteGrant(u('masterdata.org.delete'), 'POST', '/api/org-objects/cargo/1/execute', { mode: 'DEACTIVATE' })).toBe(false);
    expect(granularRouteGrant(u('masterdata.org.delete'), 'POST', '/api/org-objects/unit/1/execute', { mode: 'DELETE' })).toBe(false);
  });
  it('historiales: solo con el permiso de consulta del mantenedor dueño de la entidad', () => {
    expect(granularRouteGrant(u('masterdata.org.view'), 'GET', 'master-data-history/CostCenter/1', null)).toBe(true);
    expect(granularRouteGrant(u('masterdata.payments.view'), 'GET', 'master-data-history/CostCenter/1', null)).toBe(false);
    expect(granularRouteGrant(u('masterdata.payments.view'), 'GET', 'maintainer-audit/banks/1', null)).toBe(true);
    expect(granularRouteGrant(u('masterdata.org.view'), 'GET', 'maintainer-audit/banks/1', null)).toBe(false);
    expect(granularRouteGrant(u('masterdata.org.view'), 'DELETE', 'master-data-history/CostCenter/1', null)).toBe(false);
  });
});

describe('PROF-ESP-01 asociaciones profesión ↔ especialidad (vía granular del mantenedor de especialidades)', () => {
  const u = (p: string[]) => ({ permissions: p });
  it('consultar exige ver; asociar/modificar exige modificar; desactivar exige cambio de estado', () => {
    expect(granularRouteGrant(u(['masterdata.positions.view']), 'GET', '/api/profession-specialties?status=ACTIVE', null)).toBe(true);
    expect(granularRouteGrant(u(['masterdata.positions.view']), 'POST', '/api/profession-specialties', {})).toBe(false);
    expect(granularRouteGrant(u(['masterdata.positions.update']), 'POST', '/api/profession-specialties', {})).toBe(true);
    expect(granularRouteGrant(u(['masterdata.positions.update']), 'PATCH', '/api/profession-specialties/x', {})).toBe(true);
    expect(granularRouteGrant(u(['masterdata.positions.update']), 'DELETE', '/api/profession-specialties/x', null)).toBe(false);
    expect(granularRouteGrant(u(['masterdata.positions.status']), 'DELETE', '/api/profession-specialties/x', null)).toBe(true);
    expect(granularRouteGrant(u(['masterdata.positions.view']), 'GET', '/api/master-data-history/ProfessionSpecialty/x', null)).toBe(true);
    expect(granularRouteGrant(u(['masterdata.org.view']), 'GET', '/api/profession-specialties', null)).toBe(false);
  });
});
