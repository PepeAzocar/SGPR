import { describe, expect, it } from 'vitest';
import { Dec } from '../payroll-run/calculation-types.js';
import { doubleProportionality, roundAmount } from './configurable-formulas.js';

describe('conceptos configurables: redondeo configurado', () => {
  it('al peso, decena y centena con mitad hacia arriba; sin redondeo conserva centavos', () => {
    expect(roundAmount(new Dec('208333.3333'), 'PESO').toString()).toBe('208333');
    expect(roundAmount(new Dec('208333.5'), 'PESO').toString()).toBe('208334');
    expect(roundAmount(new Dec('208335'), 'DECENA').toString()).toBe('208340');
    expect(roundAmount(new Dec('208349.99'), 'CENTENA').toString()).toBe('208300');
    expect(roundAmount(new Dec('208333.3333'), 'NINGUNO').toString()).toBe('208333.33');
  });
});

describe('conceptos configurables: doble proporcionalidad (BIE-003)', () => {
  it('una versión proporcional usa montos teóricos', () => {
    expect(doubleProportionality(['SUELDO_BASE', 'ASIGNACION_FUNCION_TEORICO'], new Set(['ASIGNACION_FUNCION']))).toEqual([]);
    expect(doubleProportionality(['SUELDO_DEVENGADO'], new Set())[0]).toMatch(/ya está proporcionado/);
    expect(doubleProportionality(['DIAS_TRABAJADOS'], new Set())[0]).toMatch(/ya está proporcionado/);
    expect(doubleProportionality(['ASIGNACION_FUNCION'], new Set(['ASIGNACION_FUNCION']))[0]).toMatch(/use ASIGNACION_FUNCION_TEORICO/);
    expect(doubleProportionality(['BONO_FIJO'], new Set(['ASIGNACION_FUNCION']))).toEqual([]);
  });
});
