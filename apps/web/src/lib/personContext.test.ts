// Se ejecuta con el vitest del API:  node ../api/node_modules/vitest/vitest.mjs run --root . src/lib/personContext.test.ts
import { describe, expect, it } from 'vitest';
import { ACCESS_RULES, accessAllowed, contextMatches, contractState, employersLabel, groupAccesses, onlyOwn, readReturn, requestedAccess, returnPath, returnState, simultaneous, type PersonContextData } from './personContext';

const rule = (k: string) => ACCESS_RULES.find((r) => r.key === k)!;
const ctx = (id: string, extra: Partial<PersonContextData> = {}): PersonContextData => ({
  person: { id, kind: 'PERSONA_NATURAL', name: 'Ana Pérez', rut: '111111111', rutDisplay: '11.111.111-1', rutValid: true, documentType: 'CI', documentNumber: '111111111', status: 'ACTIVE' },
  relationType: 'LABORAL', relationLabel: '', labor: { total: 1, active: 1 }, honorarios: null, employers: [], scopeRestricted: false, ...extra,
});

describe('FICHA-ACC: diez accesos agrupados', () => {
  it('once accesos: los cinco originales, los cinco de FICHA-ACC y el Historial Laboral (MOV-01)', () => {
    expect(ACCESS_RULES.map((r) => r.key).sort()).toEqual(['addresses', 'bankAccounts', 'contracts', 'familyGroup', 'honorarios', 'judicialRetentions', 'laborHistory', 'medicalLeaves', 'phones', 'separation', 'training'].sort());
  });
  it('se agrupan según la organización visual pedida', () => {
    const g = groupAccesses(ACCESS_RULES);
    expect(g.map((x) => [x.label, x.items.map((i) => i.label)])).toEqual([
      ['Información personal y familiar', ['Domicilios', 'Teléfonos', 'Grupo Familiar']],
      ['Relaciones laborales y desarrollo', ['Historial Laboral', 'Contratos', 'Capacitación', 'Desvinculación']],
      ['Remuneraciones y situaciones especiales', ['Registro Bancario', 'Retenciones Judiciales', 'Licencias Médicas']],
      ['Prestación de servicios', ['Honorarios']],
    ]);
  });
  it('un grupo sin accesos permitidos no se muestra', () => {
    expect(groupAccesses(ACCESS_RULES.filter((r) => r.group !== 'servicios')).map((g) => g.group)).not.toContain('servicios');
  });
});

describe('FICHA-ACC: permisos (mismo criterio que cada módulo)', () => {
  const consult = { role: 'EMPLOYEE', permissions: ['people.view'] };
  it('usuario de solo consulta ve Contratos y Capacitación, no Honorarios ni Licencias', () => {
    expect(accessAllowed(rule('contracts'), consult)).toBe(true);
    expect(accessAllowed(rule('training'), consult)).toBe(true);
    expect(accessAllowed(rule('honorarios'), consult)).toBe(false);
    expect(accessAllowed(rule('medicalLeaves'), consult)).toBe(false);
  });
  it('usuario sin autorización para Honorarios no ve el acceso; con cualquier permiso del módulo sí', () => {
    expect(accessAllowed(rule('honorarios'), { role: 'RRHH', permissions: [] })).toBe(false);
    expect(accessAllowed(rule('honorarios'), { role: 'EMPLOYEE', permissions: ['honorarios.reception'] })).toBe(true);
  });
  it('Grupo Familiar exige el permiso de datos de terceros: el rol RRHH no basta', () => {
    expect(accessAllowed(rule('familyGroup'), { role: 'RRHH', permissions: [] })).toBe(false);
    expect(accessAllowed(rule('familyGroup'), { role: 'EMPLOYEE', permissions: ['people.family.view'] })).toBe(true);
  });
  it('los accesos existentes conservan su regla', () => {
    expect(accessAllowed(rule('addresses'), consult)).toBe(true);
    expect(accessAllowed(rule('judicialRetentions'), consult)).toBe(false);
    expect(accessAllowed(rule('separation'), { role: 'EMPLOYEE', permissions: ['finiquito.view'] })).toBe(true);
    // CIERRE: el registro bancario exige el permiso granular, como su API (antes se ofrecía y respondía 403).
    expect(accessAllowed(rule('bankAccounts'), consult)).toBe(false);
    expect(accessAllowed(rule('bankAccounts'), { role: 'RRHH', permissions: [] })).toBe(false);
    expect(accessAllowed(rule('bankAccounts'), { role: 'EMPLOYEE', permissions: ['people.bank.view'] })).toBe(true);
    expect(accessAllowed(rule('bankAccounts'), { role: 'ADMIN', permissions: [] })).toBe(true);
  });
  it('sin usuario no hay accesos', () => expect(accessAllowed(rule('addresses'), null)).toBe(false));
});

describe('FICHA-ACC: contexto de navegación', () => {
  it('ida y vuelta conservan la persona y el acceso', () => {
    const st = returnState({ employeeId: 'emp_1', personLabel: 'Ana Pérez', rut: '11.111.111-1', access: 'honorarios' });
    const r = readReturn(st)!;
    expect(returnPath(r)).toBe('/employees/emp_1?acceso=honorarios');
    expect(requestedAccess('?acceso=honorarios')).toBe('honorarios');
  });
  it('estados manipulados se descartan', () => {
    expect(readReturn({ fichaReturn: { employeeId: '../../admin', access: 'contracts' } })).toBeNull();
    expect(readReturn({ fichaReturn: { employeeId: 'emp_1', access: 'inexistente' } })).toBeNull();
    expect(readReturn({ fichaReturn: { employeeId: 'x'.repeat(65), access: 'contracts' } })).toBeNull();
    expect(readReturn(null)).toBeNull();
    expect(requestedAccess('?acceso=<script>')).toBeNull();
  });
  it('un contexto de otra persona no se usa (cambio de colaborador sin arrastre)', () => {
    expect(contextMatches(ctx('emp_1'), 'emp_1')).toBe(true);
    expect(contextMatches(ctx('emp_1'), 'emp_2')).toBe(false);
    expect(contextMatches(null, 'emp_1')).toBe(false);
  });
  it('registros de otra persona se descartan aunque la API los devolviera', () => {
    const r = onlyOwn([{ employeeId: 'a' }, { employeeId: 'b' }, { employeeId: 'a' }], 'a');
    expect(r.rows).toHaveLength(2);
    expect(r.foreign).toBe(1);
  });
  it('cabecera: empleador y tipo de relación', () => {
    expect(employersLabel(ctx('e', { employers: [{ legalEntityId: 'E1', name: 'Municipalidad', rut: null, relations: ['LABORAL', 'HONORARIOS'] }] }))).toBe('Municipalidad (laboral y honorarios)');
    expect(employersLabel(ctx('e'))).toBe('Sin empleador vinculado');
  });
});

describe('FICHA-ACC: contratos laborales', () => {
  const T = '2026-11-17';
  it('vigencia con la regla del backend', () => {
    expect(contractState({ id: '1', startDate: '2020-01-01', endDate: null }, T)).toBe('VIGENTE');
    expect(contractState({ id: '2', startDate: '2020-01-01', endDate: '2024-12-31' }, T)).toBe('FINALIZADO');
    expect(contractState({ id: '3', startDate: '2027-01-01', endDate: null }, T)).toBe('FUTURO');
    expect(contractState({ id: '4', startDate: '2020-01-01', endDate: null, isActive: false }, T)).toBe('NO_VIGENTE');
    expect(contractState({ id: '5', startDate: '2020-01-01', endDate: null, validity: 'FINALIZADO' }, T)).toBe('FINALIZADO');
  });
  it('varios contratos históricos no son simultáneos; dos vigentes sí', () => {
    expect(simultaneous([{ id: 'a', startDate: '2010-01-01', endDate: '2012-01-01' }, { id: 'b', startDate: '2013-01-01', endDate: '2015-01-01' }, { id: 'c', startDate: '2016-01-01', endDate: null }], T).size).toBe(0);
    expect([...simultaneous([{ id: 'a', startDate: '2020-01-01', endDate: null }, { id: 'b', startDate: '2021-01-01', endDate: null }], T)].sort()).toEqual(['a', 'b']);
  });
});
