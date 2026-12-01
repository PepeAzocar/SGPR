import { describe, expect, it } from 'vitest';
import { allocationState, classificationDeviations, descendantsOf, regimeChoices, toggleRegime } from './positionRules';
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
