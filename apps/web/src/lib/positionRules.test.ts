import { describe, expect, it } from 'vitest';
import { allocationState, classificationDeviations, descendantsOf, regimeChoices, toggleRegime, parentCandidates, parentPositionLabel, quickParentErrors, ROOT_POSITION_LABEL, specialtiesFor, specialtyCompatibilityErrors, specialtyScope } from './positionRules';
import { KIND_BY_CATALOG, MASTER } from '../components/MasterData';

// POS-04 — reglas de la ficha de Posiciones (mismo criterio que la API).
describe('Distribución de centros de costo', () => {
  it('un solo centro principal: 100 % sin «pendiente»', () => expect(allocationState('cc1', [])).toEqual({ mode: 'single', total: 100, pending: 0, errors: [] }));
  it('varios centros: suma exacta e incluye el principal', () => expect(allocationState('cc1', [{ costCenterId: 'cc1', percentage: '60' }, { costCenterId: 'cc2', percentage: '40' }]).errors).toEqual([]));
  it('muestra lo pendiente', () => expect(allocationState('cc1', [{ costCenterId: 'cc1', percentage: '70' }]).errors.join()).toMatch(/Pendiente por asignar: 30 %/));
  it('rechaza duplicados, negativos y la falta del principal', () => {
    expect(allocationState('cc1', [{ costCenterId: 'cc1', percentage: '50' }, { costCenterId: 'cc1', percentage: '50' }]).errors.join()).toMatch(/repetido/);
    expect(allocationState('cc1', [{ costCenterId: 'cc1', percentage: '110' }, { costCenterId: 'cc2', percentage: '-10' }]).errors.join()).toMatch(/mayores que 0/);
    expect(allocationState('cc1', [{ costCenterId: 'cc2', percentage: '100' }]).errors.join()).toMatch(/incluir el centro principal/);
  });
});

describe('Herencia desde el cargo y dependencia', () => {
  it('detecta la excepción a familia y nivel', () => {
    expect(classificationDeviations({ occupationalFamilyId: 'f', responsibilityLevelId: 'n' }, { occupationalFamilyId: 'f', responsibilityLevelId: 'n' })).toEqual([]);
    expect(classificationDeviations({ occupationalFamilyId: 'f', responsibilityLevelId: 'n' }, { occupationalFamilyId: 'x', responsibilityLevelId: 'n' })).toEqual(['Familia ocupacional']);
  });
  it('una posición no puede depender de sí misma ni de sus dependientes', () => {
    const rows = [{ id: 'SG' }, { id: 'DIRSAL', parentPositionId: 'SG' }, { id: 'CES', parentPositionId: 'DIRSAL' }, { id: 'SUB', parentPositionId: 'CES' }, { id: 'OTRA' }];
    expect([...descendantsOf('DIRSAL', rows)].sort()).toEqual(['CES', 'DIRSAL', 'SUB']);
  });
});

describe('Catálogos auxiliares: definición única', () => {
  it('Posiciones y Cargos acceden a sus catálogos auxiliares', () => {
    for (const t of ['POSITION_TYPE', 'OCCUPATIONAL_FAMILY', 'RESPONSIBILITY_LEVEL', 'GRADE', 'WORKPLACE', 'WORKDAY_MODALITY', 'CARGO_CLASSIFICATION', 'PROFESSIONAL_CATEGORY', 'COMPETENCY_PROFILE']) expect(KIND_BY_CATALOG[t]).toBeTruthy();
  });
  it('los catálogos técnicos protegidos no ofrecen creación', () => { expect(MASTER.positionType.protected).toBe(true); expect(MASTER.workdayModality.protected).toBe(true); expect(MASTER.family.protected).toBeFalsy(); });
  it('ubicación física: datos en attributes conservando las demás claves', () => {
    const body = MASTER.workplace.toPayload!({ code: 'X', tipo: 'CESFAM', direccion: 'Av 1' }, { tipo: 'CESFAM', paisId: '', regionId: '', comunaId: '', direccion: ' Av 1 ' }, { attributes: { unidadOrganizacionalId: 'u1' } }, {});
    expect(body).toEqual({ code: 'X', attributes: { unidadOrganizacionalId: 'u1', tipo: 'CESFAM', paisId: null, regionId: null, comunaId: null, direccion: 'Av 1' } });
  });
  it('perfil: competencias y cargo de referencia en attributes, sin perder las existentes', () => {
    const row = { attributes: { lote: 'L', competencias: [{ id: 'c1', codigo: 'C1', tipo: 'T' }], cargoReferencia: { codigo: 'OLD', area: 'Adm' } } };
    expect(MASTER.competencyProfile.toForm!(row)).toEqual({ competencyIds: 'c1', cargoRefCodigo: 'OLD', aplicabilidad: '' });
    const body = MASTER.competencyProfile.toPayload!({ code: 'P', competencyIds: ['c1', 'c2'] }, { competencyIds: 'c1,c2', cargoRefCodigo: 'DEMO-SECGEN', aplicabilidad: 'Estatuto' }, row, {});
    expect(body).toEqual({ code: 'P', attributes: { lote: 'L', competencias: [{ id: 'c1', codigo: 'C1', tipo: 'T' }, { id: 'c2' }], cargoReferencia: { codigo: 'DEMO-SECGEN', area: 'Adm', aplicabilidad: 'Estatuto' } } });
  });
});

describe('REG-POS selector de regímenes laborales permitidos', () => {
  const T = '2026-12-01';
  const all = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B', isActive: false }, { id: 'c', name: 'C', effectiveTo: '2026-01-31' }, { id: 'd', name: 'D' }];
  it('marca y desmarca varios regímenes libremente', () => {
    let s = toggleRegime([], 'a', []);
    s = toggleRegime(s, 'd', []);
    expect(s).toEqual(['a', 'd']);
    s = toggleRegime(s, 'a', []);
    expect(s).toEqual(['d']);
    expect(toggleRegime(s, 'd', [])).toEqual([]);
  });
  it('el régimen de un contrato vigente se incluye al restringir y no se desmarca', () => {
    const s = toggleRegime([], 'd', ['a']);
    expect(s.sort()).toEqual(['a', 'd']);
    expect(toggleRegime(s, 'a', ['a']).sort()).toEqual(['a', 'd']);
    expect(toggleRegime(s, 'd', ['a'])).toEqual(['a']);
  });
  it('ofrece solo regímenes activos y vigentes, más los ya asignados o en uso', () => {
    expect(regimeChoices(all, [], [], T).map((r) => r.id)).toEqual(['a', 'd']);
    expect(regimeChoices(all, ['b'], ['c'], T).map((r) => r.id)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('PROF-ESP-01 especialidades según profesiones (Posiciones)', () => {
  const all = [{ id: 's1' }, { id: 's2' }, { id: 'st', attributes: { alcance: 'TRANSVERSAL' } }];
  const links = [{ professionId: 'p1', specialtyId: 's1' }, { professionId: 'p2', specialtyId: 's1' }, { professionId: 'p2', specialtyId: 's2' }];
  it('filtra por las profesiones exigidas e incluye las transversales', () => {
    expect(specialtiesFor(all, [], links).map((x) => x.id)).toEqual(['st']);
    expect(specialtiesFor(all, ['p1'], links).map((x) => x.id)).toEqual(['s1', 'st']);
    expect(specialtiesFor(all, ['p1', 'p2'], links).map((x) => x.id)).toEqual(['s1', 's2', 'st']);
    expect(specialtyScope(all[2])).toBe('TRANSVERSAL'); expect(specialtyScope(all[0])).toBe('ESPECIFICA');
  });
  it('misma validación que la API', () => {
    const items = [{ id: 'p1', catalogType: 'PROFESSION', name: 'A' }, { id: 's2', catalogType: 'PROFESSIONAL_SPECIALTY', name: 'B' }];
    expect(specialtyCompatibilityErrors({ selected: ['p1', 's2'], previous: [], items, links })[0]).toMatch(/no está asociada/);
    expect(specialtyCompatibilityErrors({ selected: ['p1', 's2'], previous: ['s2'], items, links })).toEqual([]);
  });
});

describe('POS-SUP posiciones seleccionables como superior', () => {
  const all = [
    { id: 'A', status: 'ACTIVE', effectiveFrom: '2026-01-01', effectiveTo: null, parentPositionId: null },
    { id: 'B', status: 'ACTIVE', effectiveFrom: '2026-01-01', effectiveTo: null, parentPositionId: 'A' },
    { id: 'C', status: 'ACTIVE', effectiveFrom: '2026-01-01', effectiveTo: null, parentPositionId: 'B' },
    { id: 'D', status: 'INACTIVE', effectiveFrom: '2026-01-01', effectiveTo: null, parentPositionId: null },
    { id: 'E', status: 'ACTIVE', effectiveFrom: '2026-01-01', effectiveTo: '2026-06-30', parentPositionId: null },
  ];
  const ids = (x: Array<{ id: string }>) => x.map((p) => p.id).join(',');
  it('excluye la propia posición y sus dependientes directos e indirectos', () => {
    expect(ids(parentCandidates(all, 'A', null, { from: '2026-01-01' }))).toBe('E');
    expect(ids(parentCandidates(all, 'B', 'A', { from: '2026-01-01' }))).toBe('A,E');
  });
  it('nueva posición: cualquier activa vigente (varias pueden depender de la misma)', () => {
    expect(ids(parentCandidates(all, null, null, { from: '2026-01-01' }))).toBe('A,B,C,E');
  });
  it('respeta las fechas efectivas y conserva la superior ya registrada', () => {
    expect(ids(parentCandidates(all, null, null, { from: '2026-07-01' }))).toBe('A,B,C');
    expect(ids(parentCandidates(all, null, 'D', { from: '2026-07-01' }))).toBe('A,B,C,D');
  });
});

describe('POS-SUP alta rápida de la posición superior', () => {
  const ok = { code: 'SUP-1', title: 'Jefatura', departmentId: 'u1', cargoId: 'c1', effectiveFrom: '2026-11-30', effectiveTo: '' };
  it('exige los datos mínimos', () => {
    expect(quickParentErrors(ok, { effectiveFrom: '2026-11-30' })).toEqual([]);
    expect(quickParentErrors({ ...ok, code: ' ', departmentId: '', cargoId: '' }, {}).length).toBe(3);
  });
  it('exige vigencia compatible con la posición de origen', () => {
    expect(quickParentErrors({ ...ok, effectiveFrom: '2027-02-01' }, { effectiveFrom: '2026-11-30', effectiveTo: '2026-12-31' })[0]).toMatch(/no es compatible/);
    expect(quickParentErrors({ ...ok, effectiveFrom: '2026-01-01', effectiveTo: '2026-06-30' }, { effectiveFrom: '2026-11-30' })[0]).toMatch(/no es compatible/);
    expect(quickParentErrors({ ...ok, effectiveFrom: '2026-12-15' }, { effectiveFrom: '2026-11-30' })).toEqual([]);
    expect(quickParentErrors({ ...ok, effectiveTo: '2026-01-01' }, {})[0]).toMatch(/anterior/);
  });
});

describe('POS-RAIZ presentación de la posición superior', () => {
  it('sin superior: «Sin superior – Posición raíz»; con superior: código y denominación', () => {
    expect(ROOT_POSITION_LABEL).toBe('Sin superior – Posición raíz');
    expect(parentPositionLabel({ parentPosition: null })).toBe(ROOT_POSITION_LABEL);
    expect(parentPositionLabel({})).toBe(ROOT_POSITION_LABEL);
    expect(parentPositionLabel({ parentPosition: { code: 'DEMO-POS-SG-001', title: 'Secretario/a General' } })).toBe('DEMO-POS-SG-001 Secretario/a General');
  });
});
