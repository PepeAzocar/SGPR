/**
 * CT-02 v2 — Remuneraciones con regla legal propia: horas extraordinarias (art. 32 CT) y semana corrida (art. 45 CT).
 * Valores esperados derivados a mano.
 */
import { describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import { overtimeHourValue, peso, sundaysAndHolidays, weeklyRestPay } from './ct-rules.js';

const D = (n: number | string) => new Prisma.Decimal(n);

describe('Horas extraordinarias (art. 32)', () => {
  it('sueldo convenido $900.000, jornada 44 h: hora ordinaria $4.772,73 y extraordinaria $7.159,09 (factor 0,0079545)', () => {
    const v = overtimeHourValue({ monthlySalary: D(900000), weeklyHours: 44, imm: D(539000), maxWeeklyHours: 42 });
    expect(v.floorApplied).toBe(false);
    expect(v.hourly.toFixed(2)).toBe('4772.73');
    expect(v.overtime.toFixed(2)).toBe('7159.09');
    expect(peso(v.overtime.times(10)).toNumber()).toBe(71591);
    expect(v.overtime.dividedBy(900000).toFixed(7)).toBe('0.0079545');
  });
  it('jornada 45 h: factor clásico 0,0077777', () => {
    const v = overtimeHourValue({ monthlySalary: D(1000000), weeklyHours: 45, imm: null, maxWeeklyHours: 45 });
    expect(v.overtime.dividedBy(1000000).toFixed(7)).toBe('0.0077778');
  });
  it('sueldo inferior al ingreso mínimo: la base es el ingreso mínimo (art. 32 inc. 3)', () => {
    const v = overtimeHourValue({ monthlySalary: D(400000), weeklyHours: 42, imm: D(539000), maxWeeklyHours: 42 });
    expect(v.floorApplied).toBe(true);
    expect(v.base.toNumber()).toBe(539000);
    expect(peso(v.overtime.times(5)).toNumber()).toBe(peso(D(539000).times(7).dividedBy(30 * 42).times(1.5).times(5)).toNumber());
  });
  it('jornada parcial de 21 h: ingreso mínimo proporcional (art. 40 bis)', () => {
    const v = overtimeHourValue({ monthlySalary: D(200000), weeklyHours: 21, imm: D(539000), maxWeeklyHours: 42 });
    expect(v.base.toNumber()).toBe(269500);
    expect(v.floorApplied).toBe(true);
  });
  it('sin jornada no se calcula', () => {
    expect(() => overtimeHourValue({ monthlySalary: D(900000), weeklyHours: 0, imm: D(539000), maxWeeklyHours: 42 })).toThrow();
  });
});

describe('Semana corrida (art. 45)', () => {
  it('domingos y festivos de noviembre 2026: el festivo en domingo no se cuenta dos veces', () => {
    const sundays = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 10, i + 1))).filter((d) => d.getUTCDay() === 0).length;
    expect(sundaysAndHolidays('2026-11-01', '2026-11-30', []).total).toBe(sundays);
    const firstSunday = Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2026, 10, i + 1))).find((d) => d.getUTCDay() === 0)!.toISOString().slice(0, 10);
    const weekday = Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2026, 10, i + 1))).find((d) => d.getUTCDay() === 3)!.toISOString().slice(0, 10);
    const r = sundaysAndHolidays('2026-11-01', '2026-11-30', [firstSunday, weekday]);
    expect(r).toEqual({ sundays, holidays: 1, total: sundays + 1 });
  });
  it('solo cuenta los días con contrato', () => {
    expect(sundaysAndHolidays('2026-11-16', '2026-11-30', []).total).toBe(sundaysAndHolidays('2026-11-01', '2026-11-30', []).total - sundaysAndHolidays('2026-11-01', '2026-11-15', []).total);
  });
  it('comisiones $600.000, 24 días trabajados y 6 domingos y festivos → $150.000', () => {
    expect(weeklyRestPay(D(600000), 24, 6).toNumber()).toBe(150000);
  });
  it('redondeo a pesos: $500.000 / 22 × 5 = $113.636', () => {
    expect(weeklyRestPay(D(500000), 22, 5).toNumber()).toBe(113636);
  });
  it('sin días trabajados o sin variable no hay semana corrida', () => {
    expect(weeklyRestPay(D(600000), 0, 6).toNumber()).toBe(0);
    expect(weeklyRestPay(D(0), 24, 6).toNumber()).toBe(0);
  });
});
