import { findOverlappingContract, periodsOverlap, type ContractPeriod } from './contract-overlap.js';

const d = (s: string) => new Date(`${s}T03:00:00.000Z`);
const base: ContractPeriod = { employeeId: 'E1', staffCategoryId: 'GENERAL', startDate: d('2026-01-01'), endDate: d('2026-06-30'), isActive: true };
const existing = [{ ...base, id: 'C1' }];

describe('contract-overlap (D10)', () => {
  it('creación: rechaza un contrato del mismo estamento que se traslapa', () => {
    expect(findOverlappingContract({ ...base, startDate: d('2026-06-01'), endDate: null }, existing)?.id).toBe('C1');
  });

  it('creación: el mismo día de término e inicio es traslape (extremos inclusivos)', () => {
    expect(findOverlappingContract({ ...base, startDate: d('2026-06-30'), endDate: null }, existing)?.id).toBe('C1');
  });

  it('contratos sucesivos: el día siguiente al término es válido', () => {
    expect(findOverlappingContract({ ...base, startDate: d('2026-07-01'), endDate: null }, existing)).toBeNull();
  });

  it('contratos simultáneos en estamentos distintos son válidos', () => {
    expect(findOverlappingContract({ ...base, staffCategoryId: 'PROFESIONAL' }, existing)).toBeNull();
  });

  it('colaboradores distintos no se comparan', () => {
    expect(findOverlappingContract({ ...base, employeeId: 'E2' }, existing)).toBeNull();
  });

  it('modificación: el propio contrato no se cuenta como conflicto', () => {
    expect(findOverlappingContract({ ...base, id: 'C1', endDate: d('2026-12-31') }, existing)).toBeNull();
  });

  it('prórroga: extender el término hasta traslapar el contrato sucesivo se rechaza', () => {
    const successive = [{ ...base, id: 'C1' }, { ...base, id: 'C2', startDate: d('2026-07-01'), endDate: null }];
    expect(findOverlappingContract({ ...base, id: 'C1', endDate: d('2026-07-15') }, successive)?.id).toBe('C2');
    expect(findOverlappingContract({ ...base, id: 'C1', endDate: d('2026-06-30') }, successive)).toBeNull();
  });

  it('prórroga a vigencia abierta (término NULL) se traslapa con cualquier contrato posterior', () => {
    const successive = [{ ...base, id: 'C2', startDate: d('2027-01-01'), endDate: null }];
    expect(findOverlappingContract({ ...base, id: 'C1', endDate: null }, successive)?.id).toBe('C2');
  });

  it('contratos inactivos no participan, ni como candidato ni como existente', () => {
    expect(findOverlappingContract({ ...base, isActive: false }, existing)).toBeNull();
    expect(findOverlappingContract(base, [{ ...base, id: 'C9', isActive: false }])).toBeNull();
  });

  it('periodsOverlap compara días calendario aunque la hora UTC difiera', () => {
    const a = { startDate: new Date('2026-01-01T00:00:00.000Z'), endDate: new Date('2026-01-31T00:00:00.000Z') };
    const b = { startDate: new Date('2026-02-01T03:00:00.000Z'), endDate: null };
    expect(periodsOverlap(a, b)).toBe(false);
  });
});
