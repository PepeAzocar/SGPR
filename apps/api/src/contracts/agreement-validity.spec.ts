import { annexValidity, contractValidity } from './agreement-validity.js';

const d = (s: string) => new Date(`${s}T03:00:00.000Z`);
const today = '2026-09-29';

describe('agreement-validity', () => {
  it('contrato: vigente, futuro, finalizado y no vigente según fechas', () => {
    expect(contractValidity({ startDate: d('2026-01-01'), endDate: null, isActive: true }, today)).toBe('VIGENTE');
    expect(contractValidity({ startDate: d('2026-10-01'), endDate: null, isActive: true }, today)).toBe('FUTURO');
    expect(contractValidity({ startDate: d('2025-01-01'), endDate: d('2026-09-28'), isActive: true }, today)).toBe('FINALIZADO');
    expect(contractValidity({ startDate: d('2026-01-01'), endDate: d('2026-09-29'), isActive: true }, today)).toBe('VIGENTE');
    expect(contractValidity({ startDate: d('2026-01-01'), endDate: null, isActive: false }, today)).toBe('NO_VIGENTE');
  });

  it('anexo: anulado, futuro, finalizado y vigente', () => {
    expect(annexValidity({ effectiveFrom: d('2026-01-01'), effectiveTo: null, status: 'INACTIVE' }, today)).toBe('ANULADO');
    expect(annexValidity({ effectiveFrom: d('2027-01-01'), effectiveTo: null, status: 'ACTIVE' }, today)).toBe('FUTURO');
    expect(annexValidity({ effectiveFrom: d('2026-01-01'), effectiveTo: d('2026-06-30'), status: 'ACTIVE' }, today)).toBe('FINALIZADO');
    expect(annexValidity({ effectiveFrom: d('2026-01-01'), effectiveTo: null, status: 'ACTIVE' }, today)).toBe('VIGENTE');
  });
});
