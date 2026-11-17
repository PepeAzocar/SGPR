import { describe, expect, it } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { applyFilters, categoryOfFields, compareMovements, dayOf, flagsOf, knownLater, reconciliationStatus, situationKind, type Movement } from './labor-history.js';
import { assertEventReasonUsable } from '../employee-events/event-validation.js';

const mv = (p: Partial<Movement>): Movement => ({
  id: p.id ?? 'EVENTO:x', source: 'EVENTO', sourceLabel: '', sourceTable: 'EmployeeEvent', sourceId: 'x', category: 'REMUNERACIONAL',
  event: { code: 'CAMBIO', name: 'Cambio' }, reason: { code: 'AUM', name: 'Aumento' }, contractId: 'c1', contractNumber: '1', legalEntityId: 'E1', legalEntityName: 'Emp',
  effectiveFrom: '2026-06-15', effectiveTo: null, registeredAt: '2026-06-01T10:00:00.000Z', registeredBy: 'op', sequence: 1, status: 'APPLIED', statusLabel: '', active: true,
  description: null, document: null, changes: [], costCenterIds: [], rectifiesId: null, integration: null, integrationNote: null, retroactivity: [],
  flags: { future: false, registeredAfterEffective: false, closedPeriodImpact: false, payrollImpact: true, rectification: false }, ...p,
});

describe('MOV-01 Fecha Efectiva vs fecha de registro', () => {
  it('movimiento futuro, retroactivo e inmediato', () => {
    const T = '2026-11-17';
    expect(flagsOf(mv({ effectiveFrom: '2026-12-01', registeredAt: '2026-11-17T09:00:00Z' }), T, true).future).toBe(true);
    const retro = flagsOf(mv({ effectiveFrom: '2026-06-15', registeredAt: '2026-11-17T09:00:00Z' }), T, true);
    expect(retro.future).toBe(false);
    expect(retro.registeredAfterEffective).toBe(true);
    expect(flagsOf(mv({ effectiveFrom: T, registeredAt: `${T}T09:00:00Z` }), T, true).registeredAfterEffective).toBe(false);
  });
  it('la fecha 9999-12-31 es la marca técnica de vigencia abierta', () => {
    expect(dayOf('9999-12-31T00:00:00Z')).toBeNull();
    expect(dayOf(new Date('2026-06-15T00:00:00Z'))).toBe('2026-06-15');
  });
  it('impacto en período cerrado solo con retroactividad registrada por el monitor', () => {
    expect(flagsOf(mv({ retroactivity: [{ id: 'r', processId: 'p', period: '2026-06', processStatus: 'CLOSED', itemCode: 'CTR.SUELDO_BASE', impactFrom: '2026-06-15', impactTo: null, status: 'PENDING_CORRECTION' }] }), '2026-11-17', true).closedPeriodImpact).toBe(true);
  });
  it('un movimiento declarado sin efecto en Nómina no se marca como remuneracional', () => {
    expect(flagsOf(mv({ integration: { eventId: 'e', status: 'NOT_APPLICABLE', operation: 'CREATE', occurredAt: '', processedAt: null, attempts: 0, lastError: null, statusReason: null, records: 0 } }), '2026-11-17', true).payrollImpact).toBe(false);
  });
  it('anulación o corrección = rectificación (se conserva, no se borra)', () => {
    expect(flagsOf(mv({ active: false }), '2026-11-17', true).rectification).toBe(true);
    expect(flagsOf(mv({ rectifiesId: 'AFILIACION_SINDICAL:a' }), '2026-11-17', true).rectification).toBe(true);
  });
});

describe('MOV-01 orden determinista', () => {
  it('misma Fecha Efectiva y mismo atributo: decide la secuencia del origen, no el orden de llegada', () => {
    const a = mv({ id: 'EVENTO:a', sequence: 2, registeredAt: '2026-06-01T08:00:00Z' });
    const b = mv({ id: 'EVENTO:b', sequence: 1, registeredAt: '2026-06-01T09:00:00Z' });
    expect([a, b].sort(compareMovements).map((m) => m.id)).toEqual(['EVENTO:b', 'EVENTO:a']);
    expect([b, a].sort(compareMovements).map((m) => m.id)).toEqual(['EVENTO:b', 'EVENTO:a']);
  });
  it('fechas distintas: primero la Fecha Efectiva', () => {
    expect([mv({ id: 'x', effectiveFrom: '2026-07-01', sequence: 1 }), mv({ id: 'y', effectiveFrom: '2026-06-01', sequence: 9 })].sort(compareMovements).map((m) => m.id)).toEqual(['y', 'x']);
  });
});

describe('MOV-01 clasificación de movimientos', () => {
  it('por atributos cambiados', () => {
    expect(categoryOfFields(['BASE_SALARY'])).toBe('REMUNERACIONAL');
    expect(categoryOfFields(['WEEKLY_HOURS'])).toBe('JORNADA');
    expect(categoryOfFields(['CONTRACT_COST_CENTER'])).toBe('ORGANIZACIONAL');
    expect(categoryOfFields(['CONTRACT_POSITION'])).toBe('ORGANIZACIONAL');
    expect(categoryOfFields(['END_DATE'])).toBe('CONTRACTUAL');
    expect(categoryOfFields([], 'CONTRACTUAL')).toBe('CONTRACTUAL');
  });
});

describe('MOV-01 filtros del historial', () => {
  const rows = [
    mv({ id: '1', effectiveFrom: '2026-01-10', registeredAt: '2026-03-01T00:00:00Z', contractId: 'c1', costCenterIds: ['cc1'], category: 'ORGANIZACIONAL' }),
    mv({ id: '2', effectiveFrom: '2026-12-01', registeredAt: '2026-11-01T00:00:00Z', contractId: 'c2', flags: { future: true, registeredAfterEffective: false, closedPeriodImpact: false, payrollImpact: true, rectification: false } }),
    mv({ id: '3', effectiveFrom: '2026-05-01', registeredAt: '2026-05-01T00:00:00Z', active: false, reason: { code: 'ERR', name: 'Error' }, flags: { future: false, registeredAfterEffective: false, closedPeriodImpact: false, payrollImpact: false, rectification: true } }),
  ];
  it('por Fecha Efectiva o por fecha de registro', () => {
    expect(applyFilters(rows, { from: '2026-02-01', to: '2026-06-30' }).map((r) => r.id)).toEqual(['3']);
    expect(applyFilters(rows, { from: '2026-02-01', to: '2026-06-30', dateMode: 'registered' }).map((r) => r.id)).toEqual(['1', '3']);
  });
  it('por contrato, centro de costo, motivo, futuros, impacto y rectificaciones', () => {
    expect(applyFilters(rows, { contractId: 'c2' }).map((r) => r.id)).toEqual(['2']);
    expect(applyFilters(rows, { costCenterId: 'cc1' }).map((r) => r.id)).toEqual(['1']);
    expect(applyFilters(rows, { reason: 'ERR' }).map((r) => r.id)).toEqual(['3']);
    expect(applyFilters(rows, { onlyFuture: true }).map((r) => r.id)).toEqual(['2']);
    expect(applyFilters(rows, { onlyPayroll: true }).map((r) => r.id)).toEqual(['1', '2']);
    expect(applyFilters(rows, { onlyRectifications: true }).map((r) => r.id)).toEqual(['3']);
    expect(applyFilters(rows, { includeInactive: false }).map((r) => r.id)).toEqual(['1', '2']);
  });
});

describe('MOV-01 situación a fecha', () => {
  it('vigente, histórica o futura', () => {
    expect(situationKind('2026-11-17', '2026-11-17')).toBe('VIGENTE');
    expect(situationKind('2026-06-15', '2026-11-17')).toBe('HISTORICA');
    expect(situationKind('2027-01-01', '2026-11-17')).toBe('FUTURA');
  });
  it('lo registrado después de la fecha consultada se marca como reconstruido', () => {
    expect(knownLater('2026-11-17T10:00:00Z', '2026-06-15')).toBe(true);
    expect(knownLater(new Date('2026-06-10T10:00:00Z'), '2026-06-15')).toBe(false);
  });
  it('conciliado solo sin diferencias ni pendientes', () => {
    expect(reconciliationStatus({ a: [], b: [] })).toBe('CONCILIADO');
    expect(reconciliationStatus({ a: [], b: [1] })).toBe('CON_DIFERENCIAS');
  });
});

describe('MOV-01 Evento y Motivo', () => {
  const ev = { id: 't1', isActive: true, name: 'Cambio de renta' };
  const reason = { eventTypeId: 't1', isActive: true, name: 'Aumento', effectiveFrom: new Date('1900-01-01T00:00:00Z'), effectiveTo: null };
  const at = new Date('2026-06-15T00:00:00Z');
  it('relación válida', () => expect(() => assertEventReasonUsable(ev, reason, at)).not.toThrow());
  it('motivo de otro evento', () => expect(() => assertEventReasonUsable(ev, { ...reason, eventTypeId: 't2' }, at)).toThrow(BadRequestException));
  it('evento o motivo inactivo', () => {
    expect(() => assertEventReasonUsable({ ...ev, isActive: false }, reason, at)).toThrow(/inactivo/);
    expect(() => assertEventReasonUsable(ev, { ...reason, isActive: false }, at)).toThrow(/inactivo/);
  });
  it('motivo no vigente a la Fecha Efectiva (aunque lo esté hoy)', () => {
    expect(() => assertEventReasonUsable(ev, { ...reason, effectiveFrom: new Date('2026-07-01T00:00:00Z') }, at)).toThrow(/no está vigente al 15-06-2026/);
    expect(() => assertEventReasonUsable(ev, { ...reason, effectiveTo: new Date('2026-06-14T00:00:00Z') }, at)).toThrow(/no está vigente/);
    expect(() => assertEventReasonUsable(ev, { ...reason, effectiveTo: new Date('2026-06-15T00:00:00Z') }, at)).not.toThrow();
  });
  it('evento inexistente', () => expect(() => assertEventReasonUsable(null, reason, at)).toThrow(/no válido/));
});
