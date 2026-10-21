import { describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import { displayValue, maskAccount, paymentConsistency, receiptSections } from './payroll-receipt.js';

const D = (v: number) => new Prisma.Decimal(v);
const row = (conceptCode: string, conceptType: 'EARNING' | 'DEDUCTION', amount: number, o: { pensionable?: boolean; employerCost?: boolean; category?: string } = {}) => ({
  conceptCode, conceptName: conceptCode, conceptType, amount: D(amount), quantity: null, rate: null, baseAmount: null,
  pensionable: o.pensionable ?? false, employerCost: o.employerCost ?? false, concept: { category: o.category ?? (conceptType === 'EARNING' ? 'TAXABLE' : 'LEGAL_DEDUCTION') },
});
const details = [
  row('SUELDO_BASE', 'EARNING', 1000000, { pensionable: true }),
  row('COLACION', 'EARNING', 50000, { category: 'NON_TAXABLE' }),
  row('AFP', 'DEDUCTION', 100000),
  row('APV_A', 'DEDUCTION', 20000, { category: 'OTHER_DEDUCTION' }),
  row('SIS_EMPLEADOR', 'DEDUCTION', 15000, { employerCost: true }),
];
const instr = (amount: number, status: string, confirmed?: number) => ({
  id: `i-${status}`, amount: D(amount), status, confirmedAmount: confirmed === undefined ? null : D(confirmed), accountNumber: '0001234567',
  accountTypeName: 'Cuenta vista', bankCode: '012', confirmedAt: null, reissueOfId: null,
});

describe('recibo de liquidación', () => {
  it('separa haberes imponibles/no imponibles, descuentos legales/otros y aportes del empleador', () => {
    const r = receiptSections(details, { totalEarnings: D(1050000), totalDeductions: D(120000), netAmount: D(930000) });
    expect(r.sections.taxableEarnings.map((l) => l.code)).toEqual(['SUELDO_BASE']);
    expect(r.sections.nonTaxableEarnings.map((l) => l.code)).toEqual(['COLACION']);
    expect(r.sections.legalDeductions.map((l) => l.code)).toEqual(['AFP']);
    expect(r.sections.otherDeductions.map((l) => l.code)).toEqual(['APV_A']);
    expect(r.sections.employerContributions.map((l) => l.code)).toEqual(['SIS_EMPLEADOR']);
    expect(r.issues).toEqual([]);
  });

  it('informa el descuadre entre el detalle y los totales', () => {
    const r = receiptSections(details, { totalEarnings: D(1050000), totalDeductions: D(120000), netAmount: D(930001) });
    expect(r.issues).toHaveLength(1);
  });

  it('cuadra líquido = instrucción = monto pagado e ignora instrucciones rechazadas', () => {
    expect(paymentConsistency(D(930000), [instr(930000, 'REJECTED'), instr(930000, 'PAID', 930000)]).consistent).toBe(true);
    expect(paymentConsistency(D(930000), [instr(930000, 'PAID', 900000)]).issues[0]).toMatch(/Monto pagado/);
    expect(paymentConsistency(D(930000), [instr(930001, 'AUTHORIZED')]).consistent).toBe(false);
    expect(paymentConsistency(D(930000), []).status).toBe('SIN_INSTRUCCION');
  });

  it('no expone la cuenta bancaria completa', () => {
    const p = paymentConsistency(D(1), [instr(1, 'AUTHORIZED')]);
    expect(p.instructions[0].account).toBe('•••• 4567');
    expect(JSON.stringify(p)).not.toContain('0001234567');
    expect(maskAccount(null)).toBeNull();
    expect(displayValue('BAN.CUENTA_PAGO', { numericValue: null, textValue: null, dateValue: null, boolValue: null, refId: 'cuenta-1' })).toBe('registrado');
  });
});
