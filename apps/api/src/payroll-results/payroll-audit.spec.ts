import { describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import { fmt, lineOperation, reconcile } from './payroll-audit.js';

const D = (v: number | string) => new Prisma.Decimal(v);
const line = (conceptCode: string, amount: number, o: Partial<{ base: number; rate: number | string; quantity: number; formula: string; origin: string; algorithmCode: string }> = {}) => ({
  conceptCode, amount: D(amount), baseAmount: o.base === undefined ? null : D(o.base), rate: o.rate === undefined ? null : D(o.rate), quantity: o.quantity === undefined ? null : D(o.quantity),
  formula: o.formula ?? null, origin: o.origin ?? 'SYSTEM_CALCULATION', algorithmCode: o.algorithmCode ?? 'CT-04', employerCost: false,
});

describe('auditoría del cálculo: operación de cada concepto con lo registrado', () => {
  it('porcentaje con redondeo al peso (mitad hacia arriba)', () => {
    const op = lineOperation(line('AFP', 371229, { base: 3712287, rate: 10 }));
    expect(op.matches).toBe(true);
    expect(op.raw).toBe('371228.7');
    expect(lineOperation(line('AFP', 3, { base: 25, rate: 10 })).matches).toBe(true);    // 2,5 → 3
    expect(lineOperation(line('AFP', 2, { base: 25, rate: 10 })).matches).toBe(false);   // descuadre detectado
  });

  it('sueldo base prorrateado por días del mes comercial', () => {
    expect(lineOperation(line('SUELDO_BASE', 960000, { base: 1800000, quantity: 16, algorithmCode: 'CT-01' })).matches).toBe(true);
    expect(lineOperation(line('SUELDO_BASE', 1000000, { base: 1000000, quantity: 30, algorithmCode: 'CT-01' })).matches).toBe(true);
  });

  it('gratificación art. 50 con tope registrado', () => {
    const l = line('GRATIFICACION', 219115, { base: 1050000, rate: 25, formula: 'mín(25 % × remuneraciones devengadas; 4,75 IMM / 12 = 219115) — art. 50', algorithmCode: 'CT-02' });
    const op = lineOperation(l);
    expect(op.matches).toBe(true);
    expect(op.text).toMatch(/tope mensual \$219\.115/);
  });

  it('Impuesto Único: base × factor − rebaja × UTM, y tramo exento', () => {
    const l = line('IMPUESTO_UNICO', 314964, { base: 4732754, rate: '0.135', formula: 'base tributable × 0.135 − 4.49 UTM (tramo 50–70 UTM)', algorithmCode: 'CT-08' });
    expect(lineOperation(l, { utm: D(72151) }).matches).toBe(true);
    expect(lineOperation(l).matches).toBe(null); // sin UTM registrada no se presenta como verificado
    const exempt = line('IMPUESTO_UNICO', 0, { base: 777216, rate: 0, formula: 'base tributable × 0 − 0 UTM (tramo 0–13.5 UTM)', algorithmCode: 'CT-08' });
    expect(lineOperation(exempt, { utm: D(72151) }).matches).toBe(true);
  });

  it('salud adicional Isapre: plan en UF × UF − cotización legal', () => {
    const l = line('SALUD_ADICIONAL', 47488, { base: 6, rate: 41248, algorithmCode: 'CT-05' });
    expect(lineOperation(l, { legalHealth: D(200000) }).matches).toBe(true);
  });

  it('imputación aprobada y fórmula configurable: se explican sin presentarlas como recalculadas', () => {
    expect(lineOperation(line('1010', 30000, { quantity: 3, rate: 10000, origin: 'VARIABLE_MOVEMENT' })).matches).toBe(true);
    expect(lineOperation(line('BONO', 50000, { origin: 'VARIABLE_MOVEMENT' })).matches).toBe(null);
    const f = lineOperation(line('BONO_FX', 50000, { formula: 'Fórmula configurable v1: ROUND(SUELDO_BASE * 0.05) con SUELDO_BASE=1000000', algorithmCode: 'CORE-FORMULAS' }));
    expect(f.matches).toBe(null);
    expect(f.note).toMatch(/motor de expresiones/);
  });

  it('formato chileno', () => {
    expect(fmt(D('3712287'))).toBe('3.712.287');
    expect(fmt(D('53456.9328'))).toBe('53.456,9328');
  });
});

describe('resumen y conciliación', () => {
  const rl = (conceptCode: string, conceptType: 'EARNING' | 'DEDUCTION', amount: number, o: Partial<{ employerCost: boolean; pensionable: boolean; base: number }> = {}) => ({
    ...line(conceptCode, amount, { base: o.base }), conceptName: conceptCode, conceptType, employerCost: o.employerCost ?? false,
    pensionable: o.pensionable ?? conceptType === 'EARNING', healthTaxable: o.pensionable ?? conceptType === 'EARNING', unemploymentTaxable: o.pensionable ?? conceptType === 'EARNING', incomeTaxable: o.pensionable ?? conceptType === 'EARNING',
  });
  const lines = [rl('SUELDO_BASE', 'EARNING', 5450000), rl('AFP', 'DEDUCTION', 371229), rl('AFP_COMISION', 'DEDUCTION', 53457), rl('SALUD', 'DEDUCTION', 259860), rl('AFC', 'DEDUCTION', 32700, { base: 5450000 }), rl('IMPUESTO_UNICO', 'DEDUCTION', 314964), rl('SIS_EMPLEADOR', 'DEDUCTION', 66079, { employerCost: true })];
  const totals = {
    totalEarnings: D(5450000), taxableEarnings: D(5450000), nonTaxableEarnings: D(0), totalPensionable: D(3712287), totalHealthBase: D(3712287), totalTaxable: D(4732754),
    totalLegalDeductions: D(1032210), totalOtherDeductions: D(0), totalDeductions: D(1032210), netAmount: D(4417790), totalEmployerCost: D(66079),
  };
  const caps = { afp: { cap: D(3712287), text: '90 UF' }, afc: { cap: D(5576680), text: '135,2 UF' } };

  it('concilia topes, base tributable, descuentos, líquido y aportes con sus componentes', () => {
    const checks = reconcile(lines, totals, { difference: false, caps });
    expect(checks.filter((c) => c.ok === false)).toEqual([]);
    expect(checks.find((c) => c.label === 'Base tributable')?.expected).toBe('$4.732.754');
    expect(checks.find((c) => c.label === 'Líquido a pagar')?.operation).toMatch(/\$5\.450\.000 − total descuentos \$1\.032\.210/);
    expect(checks.find((c) => c.label.startsWith('Descuentos legales'))?.components).toHaveLength(5);
  });

  it('detecta un subtotal registrado que no cuadra', () => {
    const checks = reconcile(lines, { ...totals, netAmount: D(4417791) }, { difference: false, caps });
    expect(checks.find((c) => c.label === 'Líquido a pagar')?.ok).toBe(false);
  });

  it('corrección por diferencias: bases y topes no se presentan como verificados', () => {
    const checks = reconcile(lines, totals, { difference: true, caps });
    expect(checks.find((c) => c.label === 'Bases imponibles y topes')?.ok).toBe(null);
  });
});
