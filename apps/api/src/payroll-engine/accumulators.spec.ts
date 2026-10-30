/** Motor parametrizable — acumuladores: proyecciones del sistema, miembros, sin duplicados, ciclos y disponibilidad. */
import { Prisma } from '../generated/prisma/client.js';
import type { OutLine } from '../payroll-run/calculation-types.js';
import { accumulatorCycle, computeAccumulators, type AccumulatorDef } from './accumulators.js';

const D = (v: string | number) => new Prisma.Decimal(v);
const line = (conceptCode: string, amount: number, extra: Partial<OutLine> = {}): OutLine => ({ conceptCode, amount: D(amount), contractId: 'k', origin: 'SYSTEM_CALCULATION', ...extra });
const def = (code: string, members: AccumulatorDef['members'], kind: AccumulatorDef['kind'] = 'CONFIGURABLE', source: string | null = null): AccumulatorDef => ({ code, name: code, kind, category: 'HABERES', source, versionId: `v-${code}`, version: 1, rounding: 'NINGUNO', members });
const m = (selector: string, value: string, include = true, sign = 1, factor = '1') => ({ selector, value, include, sign, factor });

const LINES = [
  line('SUELDO_BASE', 1200000, { pensionable: true, incomeTaxable: true, healthTaxable: true, unemploymentTaxable: true }),
  line('BONO_10', 120000, { pensionable: true, incomeTaxable: true }),
  line('COLACION', 50000),
  line('AFP', 132000, { contractId: null }), line('DESC_VOLUNTARIO', 25000),
  line('SIS_EMPLEADOR', 23496, { contractId: null, employerCost: true }),
  line('LICENCIA_MEDICA_DIAS', 0, { informative: true }),
];
const EARN = new Set(['SUELDO_BASE', 'BONO_10', 'COLACION']);
const values = new Map([['IMPONIBLE', D(1320000)], ['IMPONIBLE_TOPADO', D(1320000)], ['BASE_TRIBUTABLE', D(1080024)], ['AFC_BASE:k', D(1320000)], ['COSTO_EMPLEADOR', D(23496)]]);
const totals = { totalEarnings: D(1370000), taxableEarnings: D(0), nonTaxableEarnings: D(0), totalDeductions: D(157000), totalLegalDeductions: D(132000), totalOtherDeductions: D(25000), totalTaxable: D(0), totalPensionable: D(0), totalHealthBase: D(0), netAmount: D(1213000) };

describe('acumuladores parametrizables', () => {
  it('configurables por marca, tipo y concepto; una línea cuenta una vez aunque la seleccionen varios miembros', () => {
    const defs = [
      def('HABERES_IMPONIBLES', [m('MARCA', 'IMPONIBLE'), m('CONCEPTO', 'BONO_10')]),
      def('HABERES_NO_IMPONIBLES', [m('TIPO', 'HABER'), m('MARCA', 'IMPONIBLE', false)]),
      def('DESCUENTOS_VOLUNTARIOS', [m('TIPO', 'DESCUENTO'), m('MARCA', 'LEGAL', false)]),
      def('APORTES', [m('TIPO', 'APORTE')]),
    ];
    const r = computeAccumulators(defs, { lines: LINES, earningCodes: EARN, values, totals, stage: 'FINAL' }).values;
    expect(['HABERES_IMPONIBLES', 'HABERES_NO_IMPONIBLES', 'DESCUENTOS_VOLUNTARIOS', 'APORTES'].map((c) => r.get(c)!.value!.toString())).toEqual(['1320000', '50000', '25000', '23496']);
  });

  it('sistema: proyecciones de las bases y totales legales (no equivalentes entre sí) y disponibilidad por etapa', () => {
    const defs = [def('BASE_AFP', [], 'SISTEMA', 'IMPONIBLE_TOPADO'), def('BASE_TRIBUTABLE', [], 'SISTEMA', 'BASE_TRIBUTABLE'), def('BASE_AFC', [], 'SISTEMA', 'AFC_BASE'), def('LIQUIDO', [], 'SISTEMA', 'TOTAL:netAmount'), def('COSTO_TOTAL_EMPLEADOR', [], 'SISTEMA', 'COSTO_TOTAL')];
    const fin = computeAccumulators(defs, { lines: LINES, earningCodes: EARN, values, totals, stage: 'FINAL' }).values;
    expect(['BASE_AFP', 'BASE_TRIBUTABLE', 'BASE_AFC', 'LIQUIDO', 'COSTO_TOTAL_EMPLEADOR'].map((c) => fin.get(c)!.value!.toString())).toEqual(['1320000', '1080024', '1320000', '1213000', '1393496']);
    const post = computeAccumulators(defs, { lines: LINES, earningCodes: EARN, values, totals: null, stage: 'POST' }).values;
    expect(post.get('BASE_AFP')!.value!.toString()).toBe('1320000');
    expect(post.get('LIQUIDO')!.value).toBeNull();
    expect(String(post.get('LIQUIDO')!.detail.reason)).toMatch(/solo al final/);
  });

  it('acumuladores compuestos con signo y factor; ciclos detectados sin valor', () => {
    const defs = [
      def('A', [m('CONCEPTO', 'SUELDO_BASE')]), def('B', [m('CONCEPTO', 'BONO_10'), m('ACUMULADOR', 'A', true, -1, '0.5')]),
      def('X', [m('ACUMULADOR', 'Y')]), def('Y', [m('ACUMULADOR', 'X')]),
    ];
    const r = computeAccumulators(defs, { lines: LINES, earningCodes: EARN, values, totals, stage: 'FINAL' });
    expect(r.values.get('B')!.value!.toString()).toBe('-480000');
    expect(r.values.get('X')!.value).toBeNull();
    expect(r.errors[0]).toMatch(/circular/);
    expect(accumulatorCycle(defs)).toEqual(['X', 'Y', 'X']);
  });

  it('ejecución repetida: mismos valores', () => {
    const defs = [def('HABERES_IMPONIBLES', [m('MARCA', 'IMPONIBLE')])];
    const a = computeAccumulators(defs, { lines: LINES, earningCodes: EARN, values, totals, stage: 'FINAL' }).values.get('HABERES_IMPONIBLES');
    const b = computeAccumulators(defs, { lines: LINES, earningCodes: EARN, values, totals, stage: 'FINAL' }).values.get('HABERES_IMPONIBLES');
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});
