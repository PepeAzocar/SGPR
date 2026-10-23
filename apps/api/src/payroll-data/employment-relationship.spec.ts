import { describe, expect, it } from 'vitest';
import { employmentRelationship, type RelationshipContract } from './employment-relationship.js';

const C = (id: string, start: string, end: string | null, eventType: string | null, eventReason: string | null = null, o: Partial<RelationshipContract> = {}): RelationshipContract =>
  ({ id, legalEntityId: 'LE', start, end, eventType, eventReason, terminationReason: null, ...o });

describe('relación laboral del contrato (Seguro de cesantía: límite por relación)', () => {
  it('ingreso: relación nueva desde el inicio del contrato', () => {
    const k = C('K', '2026-01-01', null, 'HIRE', 'INGRESO');
    expect(employmentRelationship(k, [k])).toMatchObject({ start: '2026-01-01', continuity: 'NUEVA', chain: ['K'] });
  });
  it('cambio de contrato en relación continua (plazo fijo → indefinido): la relación parte en el primer contrato', () => {
    const a = C('A', '2014-03-01', '2016-02-29', 'HIRE', 'INGRESO');
    const b = C('B', '2016-03-01', '9999-12-31', 'CONTRACT_RENEWAL', 'CONVERSION_A_INDEFINIDO');
    expect(employmentRelationship(b, [a, b])).toMatchObject({ start: '2014-03-01', continuity: 'CONTINUA', chain: ['A', 'B'] });
    const r = C('R', '2015-01-01', '2015-12-31', 'CONTRACT_RENEWAL', 'RENOVACION_PLAZO_FIJO');
    const a2 = C('A', '2014-01-01', '2014-12-31', 'HIRE', 'INGRESO', { terminationReason: 'VENCIMIENTO_DE_PLAZO' });
    expect(employmentRelationship(r, [a2, r]).start).toBe('2014-01-01');
  });
  it('término y recontratación: reingreso inicia una relación nueva, aun sin interrupción de días', () => {
    const a = C('A', '2010-01-01', '2014-12-31', 'HIRE', 'INGRESO');
    expect(employmentRelationship(C('B', '2016-01-01', null, 'REHIRE', 'REINGRESO'), [a])).toMatchObject({ start: '2016-01-01', continuity: 'NUEVA' });
    expect(employmentRelationship(C('B', '2015-01-01', null, 'REHIRE', 'REINGRESO'), [a])).toMatchObject({ start: '2015-01-01', continuity: 'NUEVA' });
  });
  it('otro empleador no forma parte de la relación', () => {
    const other = C('O', '2005-01-01', '2025-12-31', 'HIRE', 'INGRESO', { legalEntityId: 'OTRO' });
    const k = C('K', '2026-01-01', null, 'CONTRACT_RENEWAL', 'OTRO');
    expect(employmentRelationship(k, [other, k]).continuity).toBe('NO_ACREDITADA');
  });
  it('continuidad no acreditada: sin motivo con contrato contiguo, o renovación tras renuncia', () => {
    const a = C('A', '2013-01-01', '2015-12-31', 'HIRE', 'INGRESO');
    expect(employmentRelationship(C('B', '2016-01-01', null, null), [a])).toMatchObject({ start: '2013-01-01', continuity: 'NO_ACREDITADA' });
    const quit = C('A', '2013-01-01', '2015-12-31', 'HIRE', 'INGRESO', { terminationReason: 'RENUNCIA_VOLUNTARIA' });
    expect(employmentRelationship(C('B', '2016-01-01', null, 'CONTRACT_RENEWAL', 'CONVERSION_A_INDEFINIDO'), [quit])).toMatchObject({ start: '2013-01-01', continuity: 'NO_ACREDITADA' });
    expect(employmentRelationship(C('B', '2017-01-01', null, null), [a])).toMatchObject({ start: '2017-01-01', continuity: 'NUEVA' });
  });
});
