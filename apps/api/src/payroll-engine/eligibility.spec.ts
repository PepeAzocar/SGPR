import { describe, expect, it } from 'vitest';
import { coverageChecks, verdictOf } from './eligibility.js';

const reading = (value: string) => ({ itemCode: '', value: { kind: 'ref' as const, value }, validFrom: '2026-01-01', validTo: null, recordId: 'r', recordedAt: new Date(), origin: 'CONTRACT' });
const values = { 'CTR.REGIMEN': reading('reg-ct'), 'CTR.CALIDAD': reading('type-ind'), 'CTR.ESTAMENTO': reading('cat-gen') };

describe('aplicabilidad común (CORE-FORMULAS y procedimientos legales)', () => {
  it('régimen jurídico y tipo de contrato del contrato evaluado', () => {
    expect(verdictOf(coverageChecks(values, { laborRegimeIds: ['reg-ct'], contractTypeIds: ['type-ind', 'type-pf'] }, 'E1')).verdict).toBe('CUMPLE');
    const aps = coverageChecks({ ...values, 'CTR.REGIMEN': reading('reg-aps') }, { laborRegimeIds: ['reg-ct'] }, 'E1');
    expect(aps[0]).toMatchObject({ code: 'laborRegimeIds', result: 'NO CUMPLE', detail: 'Régimen jurídico fuera de la cobertura' });
    expect(verdictOf(aps)).toEqual({ verdict: 'NO CUMPLE', reason: 'No cumple: Régimen jurídico' });
  });
  it('sin el antecedente integrado: NO VERIFICABLE (nunca se supone); NO CUMPLE prevalece', () => {
    const missing = coverageChecks({ 'CTR.REGIMEN': reading('reg-ct') }, { contractTypeIds: ['type-ind'] }, 'E1');
    expect(verdictOf(missing).verdict).toBe('NO VERIFICABLE');
    const both = coverageChecks({ 'CTR.REGIMEN': reading('reg-aps') }, { laborRegimeIds: ['reg-ct'], contractTypeIds: ['type-ind'] }, 'E1');
    expect(verdictOf(both).verdict).toBe('NO CUMPLE');
    expect(verdictOf([]).verdict).toBe('CUMPLE');
  });
});
