import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { operativeVersion, legacyPositionVersionsAllowed, allocationErrors, classificationDeviations, regimeSelectionErrors, validityOverlaps, wouldCreateCycle, specialtyCompatibilityErrors } from './position-rules.js';
import { PositionsService } from './positions.service.js';
import { PositionCatalogsService } from '../position-catalogs/position-catalogs.service.js';

// POS-04 — Reglas de la posición: distribución de centros de costo, herencia desde el cargo, dependencia y vigencias.
describe('POS-04 distribución entre centros de costo', () => {
  it('sin distribución: 100 % al principal, sin errores', () => expect(allocationErrors('cc1', [])).toEqual([]));
  it('un solo centro al 100 % (el principal) es válido', () => expect(allocationErrors('cc1', [{ costCenterId: 'cc1', percentage: 100 }])).toEqual([]));
  it('varios centros que suman exactamente 100 % e incluyen el principal', () => expect(allocationErrors('cc1', [{ costCenterId: 'cc1', percentage: 60.5 }, { costCenterId: 'cc2', percentage: 39.5 }])).toEqual([]));
  it('informa lo pendiente cuando la suma no llega a 100 %', () => expect(allocationErrors('cc1', [{ costCenterId: 'cc1', percentage: 70 }]).join()).toMatch(/pendiente 30 %/));
  it('informa el exceso', () => expect(allocationErrors('cc1', [{ costCenterId: 'cc1', percentage: 70 }, { costCenterId: 'cc2', percentage: 40 }]).join()).toMatch(/exceso 10 %/));
  it('rechaza duplicados, negativos y ceros', () => {
    expect(allocationErrors('cc1', [{ costCenterId: 'cc1', percentage: 50 }, { costCenterId: 'cc1', percentage: 50 }]).join()).toMatch(/más de una vez/);
    expect(allocationErrors('cc1', [{ costCenterId: 'cc1', percentage: 110 }, { costCenterId: 'cc2', percentage: -10 }]).join()).toMatch(/mayores que 0/);
    expect(allocationErrors('cc1', [{ costCenterId: 'cc1', percentage: 100 }, { costCenterId: 'cc2', percentage: 0 }]).join()).toMatch(/mayores que 0/);
  });
  it('exige incluir el principal y que exista principal', () => {
    expect(allocationErrors('cc1', [{ costCenterId: 'cc2', percentage: 100 }]).join()).toMatch(/principal debe formar parte/);
    expect(allocationErrors(null, [{ costCenterId: 'cc2', percentage: 100 }]).join()).toMatch(/Indique el centro de costo principal/);
  });
});

describe('POS-04 herencia de clasificación desde el cargo', () => {
  const cargo = { occupationalFamilyId: 'fam', responsibilityLevelId: 'niv' };
  it('igual al cargo: sin excepción', () => expect(classificationDeviations(cargo, { occupationalFamilyId: 'fam', responsibilityLevelId: 'niv' })).toEqual([]));
  it('distinta familia o nivel: excepción', () => {
    expect(classificationDeviations(cargo, { occupationalFamilyId: 'otra', responsibilityLevelId: 'niv' })).toEqual(['Familia ocupacional']);
    expect(classificationDeviations(cargo, { occupationalFamilyId: null, responsibilityLevelId: 'x' })).toEqual(['Familia ocupacional', 'Nivel de responsabilidad']);
  });
  it('si el cargo no define el dato, la posición es libre', () => expect(classificationDeviations({ occupationalFamilyId: null, responsibilityLevelId: null }, { occupationalFamilyId: 'a', responsibilityLevelId: 'b' })).toEqual([]));
});

describe('POS-04 dependencia jerárquica y vigencias', () => {
  // SG (raíz) ← DIR-SAL ← DIR-CESFAM ← SUBDIR
  const up: Record<string, string | null> = { SG: null, DIRSAL: 'SG', DIRCES: 'DIRSAL', SUB: 'DIRCES' };
  const parentOf = (id: string) => up[id];
  it('admite reportar a cualquier nivel superior', () => { expect(wouldCreateCycle('SUB', 'SG', parentOf)).toBe(false); expect(wouldCreateCycle('DIRCES', 'DIRSAL', parentOf)).toBe(false); });
  it('detecta autorreferencia y ciclos', () => { expect(wouldCreateCycle('SG', 'SG', parentOf)).toBe(true); expect(wouldCreateCycle('SG', 'SUB', parentOf)).toBe(true); expect(wouldCreateCycle('DIRSAL', 'DIRCES', parentOf)).toBe(true); });
  it('una posición nueva nunca forma ciclo', () => expect(wouldCreateCycle(null, 'SUB', parentOf)).toBe(false));
  it('vigencias: superposición', () => {
    expect(validityOverlaps({ from: '2026-01-01', to: null }, { from: '2026-06-01', to: null })).toBe(true);
    expect(validityOverlaps({ from: '2026-01-01', to: '2026-03-31' }, { from: '2026-04-01', to: null })).toBe(false);
    expect(validityOverlaps({ from: new Date('2026-01-01T00:00:00Z'), to: new Date('2026-12-31T00:00:00Z') }, { from: '2026-12-31', to: null })).toBe(true);
  });
});

// Servicio con Prisma simulado: empresa, ciclos y vigencias se rechazan antes de escribir.
function positionsWith(db: Record<string, unknown>, scope: string[] | null = null) {
  const prisma = {
    position: { findUnique: vi.fn(), findMany: vi.fn().mockResolvedValue([]), create: vi.fn(), update: vi.fn() },
    department: { findUnique: vi.fn() }, cargo: { findUnique: vi.fn() }, costCenter: { findMany: vi.fn().mockResolvedValue([]) },
    positionCatalogItem: { findUnique: vi.fn(), count: vi.fn() }, positionCostCenterAllocation: { findMany: vi.fn().mockResolvedValue([]) },
    salaryBand: { findUnique: vi.fn() }, laborRegime: { count: vi.fn() }, $transaction: vi.fn(),
    userLegalEntityScope: { findMany: vi.fn().mockResolvedValue((scope ?? []).map((legalEntityId) => ({ legalEntityId }))) },
    ...db,
  } as any;
  const svc = new PositionsService(prisma, {} as any, {} as any, {} as any);
  if (scope) (svc as any).scope = async () => scope;
  return { svc, prisma };
}
const base = { code: 'SG-T', title: 'Prueba', departmentId: 'u1', cargoId: 'c1', effectiveFrom: '2026-01-01' };

describe('POS-04 servicio de posiciones (sin base)', () => {
  it('rechaza crear en una empresa fuera del alcance del usuario', async () => {
    const { svc, prisma } = positionsWith({}, ['LE-OTRA']);
    prisma.department.findUnique.mockResolvedValue({ legalEntityId: 'LE1' });
    await expect(svc.create(base as any, 'x@y', { userId: 'u', role: 'RRHH' } as any)).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it('exige justificación si la familia o el nivel difieren del cargo', async () => {
    const { svc, prisma } = positionsWith({});
    prisma.department.findUnique.mockResolvedValue({ legalEntityId: 'LE1' });
    prisma.cargo.findUnique.mockResolvedValue({ code: 'C', status: 'ACTIVE', effectiveFrom: new Date('2020-01-01'), effectiveTo: null, occupationalFamilyId: 'fam', responsibilityLevelId: 'niv' });
    prisma.positionCatalogItem.findUnique.mockResolvedValue({ catalogType: 'OCCUPATIONAL_FAMILY', status: 'ACTIVE', legalEntityId: 'LE1', effectiveFrom: new Date('2020-01-01'), effectiveTo: null, code: 'F2' });
    await expect(svc.create({ ...base, occupationalFamilyId: 'otra' } as any, 'x@y')).rejects.toThrow(/justificación de la excepción/);
  });
  it('rechaza una posición superior de otra empresa', async () => {
    const { svc, prisma } = positionsWith({});
    prisma.department.findUnique.mockResolvedValue({ legalEntityId: 'LE1' });
    prisma.cargo.findUnique.mockResolvedValue({ code: 'C', status: 'ACTIVE', effectiveFrom: new Date('2020-01-01'), effectiveTo: null, occupationalFamilyId: null, responsibilityLevelId: null });
    prisma.position.findUnique.mockResolvedValue({ code: 'P', legalEntityId: 'LE2', status: 'ACTIVE', effectiveFrom: null, effectiveTo: null });
    await expect(svc.create({ ...base, parentPositionId: 'p2' } as any, 'x@y')).rejects.toThrow(/otra empresa/);
  });
  it('rechaza un ciclo al modificar la dependencia', async () => {
    const { svc, prisma } = positionsWith({});
    const cur = { id: 'SG', legalEntityId: 'LE1', departmentId: 'u1', cargoId: null, parentPositionId: null, effectiveFrom: new Date('2026-01-01'), effectiveTo: null, occupancyMode: 'INDIVIDUAL', authorizedSlots: 1, sectorProfileId: null, sectorAttributes: null };
    prisma.position.findUnique.mockImplementation(({ where }: any) => (where.id === 'SG' ? cur : { code: 'SUB', legalEntityId: 'LE1', status: 'ACTIVE', effectiveFrom: null, effectiveTo: null }));
    prisma.position.findMany.mockResolvedValue([{ id: 'SG', parentPositionId: null }, { id: 'DIR', parentPositionId: 'SG' }, { id: 'SUB', parentPositionId: 'DIR' }]);
    await expect(svc.update('SG', { parentPositionId: 'SUB' } as any, 'x@y')).rejects.toThrow(/Dependencia circular/);
    await expect(svc.update('SG', { parentPositionId: 'SG' } as any, 'x@y')).rejects.toThrow(/sí misma/);
  });
  it('rechaza centros de costo de otra empresa y distribución incompleta', async () => {
    const { svc, prisma } = positionsWith({});
    prisma.department.findUnique.mockResolvedValue({ legalEntityId: 'LE1' });
    prisma.cargo.findUnique.mockResolvedValue({ code: 'C', status: 'ACTIVE', effectiveFrom: new Date('2020-01-01'), effectiveTo: null, occupationalFamilyId: null, responsibilityLevelId: null });
    prisma.costCenter.findMany.mockResolvedValue([{ id: 'cc1', code: 'CC1', legalEntityId: 'LE1', status: 'ACTIVE', effectiveFrom: new Date('2020-01-01'), effectiveTo: null }, { id: 'cc2', code: 'CC2', legalEntityId: 'LE2', status: 'ACTIVE', effectiveFrom: new Date('2020-01-01'), effectiveTo: null }]);
    const e = await svc.create({ ...base, costCenterId: 'cc1', costCenterAllocations: [{ costCenterId: 'cc1', percentage: 50 }, { costCenterId: 'cc2', percentage: 30 }] } as any, 'x@y').catch((x) => x);
    expect(e).toBeInstanceOf(BadRequestException);
    expect(String(e.message)).toMatch(/pendiente 20 %/);
    expect(String(e.message)).toMatch(/«CC2» pertenece a otra empresa/);
  });
});

describe('POS-04 perfiles de competencias y ubicaciones (atributos)', () => {
  const svcWith = (items: any[], extra: Record<string, unknown> = {}) => new PositionCatalogsService({ positionCatalogItem: { findMany: vi.fn().mockResolvedValue(items) }, ...extra } as any) as any;
  const comp = (id: string, o: Record<string, unknown> = {}) => ({ id, code: id.toUpperCase(), catalogType: 'COMPETENCY', status: 'ACTIVE', legalEntityId: 'LE1', ...o });
  it('normaliza las competencias y conserva las demás claves', async () => {
    const out = await svcWith([comp('c1'), comp('c2')]).checkAttributes('COMPETENCY_PROFILE', { competencias: [{ id: 'c1', tipo: 'Transversal' }, { id: 'c2' }] }, 'LE1', { lote: 'X' });
    expect(out).toEqual({ lote: 'X', competencias: [{ id: 'c1', codigo: 'C1', tipo: 'Transversal' }, { id: 'c2', codigo: 'C2' }] });
  });
  it('rechaza duplicados, otra empresa y competencias inactivas nuevas', async () => {
    await expect(svcWith([comp('c1')]).checkAttributes('COMPETENCY_PROFILE', { competencias: [{ id: 'c1' }, { id: 'c1' }] }, 'LE1', null)).rejects.toThrow(/más de una vez/);
    await expect(svcWith([comp('c1', { legalEntityId: 'LE2' })]).checkAttributes('COMPETENCY_PROFILE', { competencias: [{ id: 'c1' }] }, 'LE1', null)).rejects.toThrow(/otra empresa/);
    await expect(svcWith([comp('c1', { status: 'INACTIVE' })]).checkAttributes('COMPETENCY_PROFILE', { competencias: [{ id: 'c1' }] }, 'LE1', null)).rejects.toThrow(/inactiva/);
    // ya asociada antes: se conserva aunque se haya desactivado
    await expect(svcWith([comp('c1', { status: 'INACTIVE' })]).checkAttributes('COMPETENCY_PROFILE', { competencias: [{ id: 'c1' }] }, 'LE1', { competencias: [{ id: 'c1' }] })).resolves.toBeTruthy();
  });
  it('ubicación: tipo válido y comuna coherente con la región', async () => {
    const geo = { country: { findUnique: vi.fn().mockResolvedValue({ id: 'cl', name: 'Chile' }) }, region: { findUnique: vi.fn().mockResolvedValue({ id: 'r5', name: 'Valparaíso', countryId: 'cl' }) }, commune: { findUnique: vi.fn().mockResolvedValue({ id: 'k1', name: 'Puchuncaví', regionId: 'r13' }) } };
    await expect(svcWith([], geo).checkAttributes('WORKPLACE', { tipo: 'NAVE' }, 'LE1', null)).rejects.toThrow(/Tipo de ubicación/);
    await expect(svcWith([], geo).checkAttributes('WORKPLACE', { tipo: 'CESFAM', paisId: 'cl', regionId: 'r5', comunaId: 'k1' }, 'LE1', null)).rejects.toThrow(/comuna no pertenece/);
    geo.commune.findUnique.mockResolvedValue({ id: 'k1', name: 'Puchuncaví', regionId: 'r5' });
    const ok = await svcWith([], geo).checkAttributes('WORKPLACE', { tipo: 'CESFAM', paisId: 'cl', regionId: 'r5', comunaId: 'k1', direccion: ' Av. 1 ' }, 'LE1', { unidadOrganizacionalId: 'u' });
    expect(ok).toMatchObject({ unidadOrganizacionalId: 'u', tipo: 'CESFAM', pais: 'Chile', region: 'Valparaíso', comuna: 'Puchuncaví', direccion: 'Av. 1' });
  });
});

// REG-POS — Regímenes laborales permitidos de la posición.
describe('REG-POS regímenes laborales permitidos', () => {
  const R = (id: string, extra: Partial<{ isActive: boolean; effectiveFrom: string | null; effectiveTo: string | null }> = {}) => ({ id, name: `Régimen ${id}`, isActive: true, effectiveFrom: null, effectiveTo: null, ...extra });
  const base = { previous: [] as string[], inUse: [] as string[], today: '2026-12-01' };
  it('selección vacía (sin restricción) siempre es válida, aunque haya contratos vigentes', () => expect(regimeSelectionErrors({ ...base, selected: [], inUse: ['a'], regimes: [] })).toEqual([]));
  it('uno o varios regímenes activos son válidos', () => expect(regimeSelectionErrors({ ...base, selected: ['a', 'b'], regimes: [R('a'), R('b')] })).toEqual([]));
  it('duplicados no generan error', () => expect(regimeSelectionErrors({ ...base, selected: ['a', 'a'], regimes: [R('a')] })).toEqual([]));
  it('régimen inexistente', () => expect(regimeSelectionErrors({ ...base, selected: ['x'], regimes: [] }).join()).toMatch(/no existe/));
  it('no se agrega un régimen inactivo o fuera de vigencia', () => {
    expect(regimeSelectionErrors({ ...base, selected: ['a'], regimes: [R('a', { isActive: false })] }).join()).toMatch(/no está activo/);
    expect(regimeSelectionErrors({ ...base, selected: ['a'], regimes: [R('a', { effectiveTo: '2026-01-31' })] }).join()).toMatch(/no está activo/);
    expect(regimeSelectionErrors({ ...base, selected: ['a'], regimes: [R('a', { effectiveFrom: '2027-01-01' })] }).join()).toMatch(/no está activo/);
  });
  it('un régimen ya asignado que luego se desactivó se conserva', () => expect(regimeSelectionErrors({ ...base, previous: ['a'], selected: ['a'], regimes: [R('a', { isActive: false })] })).toEqual([]));
  it('se puede desmarcar un régimen sin contratos vigentes', () => expect(regimeSelectionErrors({ ...base, previous: ['a', 'b'], inUse: ['a'], selected: ['a'], regimes: [R('a')] })).toEqual([]));
  it('no se excluye el régimen de un contrato vigente (inmutable)', () => expect(regimeSelectionErrors({ ...base, previous: ['a', 'b'], inUse: ['a'], selected: ['b'], regimes: [R('a'), R('b')] }).join()).toMatch(/contratos vigentes con el régimen «Régimen a»/));
});

describe('PROF-ESP-01 especialidades compatibles con las profesiones de la posición', () => {
  const items = [{ id: 'p1', catalogType: 'PROFESSION', name: 'Enfermería' }, { id: 'p2', catalogType: 'PROFESSION', name: 'Kinesiología' },
    { id: 's1', catalogType: 'PROFESSIONAL_SPECIALTY', name: 'Cuidados críticos' }, { id: 'st', catalogType: 'PROFESSIONAL_SPECIALTY', name: 'Gestión', scope: 'TRANSVERSAL' },
    { id: 'r1', catalogType: 'PROFESSIONAL_REQUIREMENT', name: 'Registro SIS' }];
  const links = [{ professionId: 'p1', specialtyId: 's1' }, { professionId: 'p2', specialtyId: 's1' }];
  it('acepta especialidades asociadas a alguna profesión exigida y las transversales', () => {
    expect(specialtyCompatibilityErrors({ selected: ['p2', 's1', 'st', 'r1'], previous: [], items, links })).toEqual([]);
    expect(specialtyCompatibilityErrors({ selected: ['st'], previous: [], items, links })).toEqual([]);
  });
  it('rechaza agregar una especialidad sin profesión asociada', () => {
    expect(specialtyCompatibilityErrors({ selected: ['s1'], previous: [], items, links })[0]).toMatch(/requiere exigir primero una profesión/);
    expect(specialtyCompatibilityErrors({ selected: ['s1'], previous: [], items, links: [] }).length).toBe(1);
    expect(specialtyCompatibilityErrors({ selected: ['p1', 's1'], previous: [], items, links: [{ professionId: 'p2', specialtyId: 's1' }] })[0]).toMatch(/no está asociada a ninguna/);
  });
  it('conserva especialidades guardadas sin sustento previo y bloquea quitar la profesión que las sustentaba', () => {
    expect(specialtyCompatibilityErrors({ selected: ['s1'], previous: ['s1'], items, links: [] })).toEqual([]);
    expect(specialtyCompatibilityErrors({ selected: ['s1'], previous: ['p1', 's1'], items, links })[0]).toMatch(/deja sin sustento/);
    expect(specialtyCompatibilityErrors({ selected: ['p2', 's1'], previous: ['p1', 's1'], items, links })).toEqual([]);
  });
});

describe('DOC-02 versión operativa (aprobación ≠ vigencia)', () => {
  const v = (version: number, approvalStatus: string, effectiveDate: string) => ({ version, approvalStatus, effectiveDate });
  it('usa la última aprobada que ya rige', () => {
    expect(operativeVersion([v(1, 'APROBADA', '2026-01-01'), v(2, 'APROBADA', '2026-06-01'), v(3, 'PENDIENTE_REVISION', '2026-07-01')], '2026-06-15').version?.version).toBe(2);
  });
  it('una aprobada con fecha efectiva futura no rige todavía', () => {
    expect(operativeVersion([v(1, 'APROBADA', '2026-01-01'), v(2, 'APROBADA', '2026-12-31')], '2026-06-15').version?.version).toBe(1);
    expect(operativeVersion([v(1, 'APROBADA', '2026-12-31')], '2026-06-15').version).toBeNull();
  });
  it('borradores, en trámite y rechazadas no tienen uso operacional', () => {
    expect(operativeVersion([v(1, 'BORRADOR', '2026-01-01'), v(2, 'RECHAZADA', '2026-01-01'), v(3, 'PENDIENTE_APROBACION', '2026-01-01')], '2026-06-15').version).toBeNull();
  });
  it('las versiones históricas no sometidas siguen operando (pendientes de regularización)', () => {
    const r = operativeVersion([v(16, 'NO_SOMETIDA', '2026-01-01'), v(17, 'BORRADOR', '2026-06-01')], '2026-06-15');
    expect(r.version?.version).toBe(16); expect(r.legacy).toBe(true);
  });
});

describe('POS-APROB cierre de la excepción «No sometida»', () => {
  const v = (version: number, approvalStatus: string, effectiveDate: string) => ({ version, approvalStatus, effectiveDate });
  it('con la excepción cerrada, una histórica no sometida no opera y se informa cuál bloquea', () => {
    const r = operativeVersion([v(16, 'NO_SOMETIDA', '2026-01-01'), v(17, 'BORRADOR', '2026-06-01')], '2026-06-15', { allowLegacy: false });
    expect(r.version).toBeNull(); expect(r.legacy).toBe(false); expect(r.legacyBlocked?.version).toBe(16);
  });
  it('con la excepción cerrada, la aprobada vigente sigue operando', () => {
    const r = operativeVersion([v(16, 'NO_SOMETIDA', '2026-01-01'), v(17, 'APROBADA', '2026-06-01')], '2026-06-15', { allowLegacy: false });
    expect(r.version?.version).toBe(17); expect(r.legacyBlocked).toBeNull();
  });
  it('sin versiones no sometidas no hay bloqueo «histórico» que informar', () => {
    expect(operativeVersion([v(1, 'BORRADOR', '2026-01-01')], '2026-06-15', { allowLegacy: false }).legacyBlocked).toBeNull();
  });
  it('el interruptor está apagado por defecto y solo se enciende con POSITION_REQUIRE_APPROVED=on', () => {
    expect(legacyPositionVersionsAllowed({})).toBe(true);
    expect(legacyPositionVersionsAllowed({ POSITION_REQUIRE_APPROVED: 'off' })).toBe(true);
    expect(legacyPositionVersionsAllowed({ POSITION_REQUIRE_APPROVED: 'si' })).toBe(true);
    expect(legacyPositionVersionsAllowed({ POSITION_REQUIRE_APPROVED: 'on' })).toBe(false);
    expect(legacyPositionVersionsAllowed({ POSITION_REQUIRE_APPROVED: ' ON ' })).toBe(false);
  });
});
