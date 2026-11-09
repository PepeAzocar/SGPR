import { describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import { diffLines } from '../payroll-run/correction-diff.js';
import type { OutLine } from '../payroll-run/calculation-types.js';
import { receiptSections } from '../payroll-results/payroll-receipt.js';
import { activationIssues, canTransition, computeRetentions, effectiveSegments, isDuplicate, ledgerStatus, segregationIssue, termsIssues, type RetentionOrder } from './rj-rules.js';

const D = (v: string | number) => new Prisma.Decimal(v);
// $1.000.000 de haberes, $250.000 de descuentos legales → líquido legal $750.000.
const bases = { totalHaberes: D(1000000), imponible: D(900000), tributable: D(780000), legalDeductions: D(250000) };
const order = (o: Partial<RetentionOrder> = {}): RetentionOrder => ({ orderId: 'a', number: 1, type: 'PENSION_ALIMENTOS', modality: 'MONTO_FIJO', value: D(200000), baseCode: null, resolutionId: 'r1', version: 1, resolutionDate: '2026-01-10', payeeId: 'p', ...o });
const run = (orders: RetentionOrder[], extra: Partial<Parameters<typeof computeRetentions>[0]> = {}) => computeRetentions({ orders, bases, utm: D(70000), seizureExemptAmount: null, period: '2026-11', ...extra });

describe('modalidades de descuento', () => {
  it('monto fijo', () => expect(run([order()]).results[0].applied.toString()).toBe('200000'));
  it('UTM con el valor del período', () => expect(run([order({ modality: 'UTM', value: D('2.5') })]).results[0].applied.toString()).toBe('175000'));
  it('UTM sin valor aprobado: bloquea y no descuenta $0', () => {
    const r = run([order({ modality: 'UTM', value: D(2) })], { utm: null });
    expect(r.results).toEqual([]);
    expect(r.blocks[0]).toMatch(/UTM/);
  });
  it('porcentaje sobre la renta definida', () => expect(run([order({ modality: 'PORCENTAJE_RENTA', value: D(10), baseCode: 'IMPONIBLE' })]).results[0].applied.toString()).toBe('90000'));
  it('porcentaje del líquido se calcula tras cotizaciones e impuesto', () => expect(run([order({ modality: 'PORCENTAJE_LIQUIDO', value: D(40) })]).results[0].applied.toString()).toBe('300000'));
  it('cuota extraordinaria se detiene al agotar sus cuotas', () => {
    const o = order({ modality: 'CUOTA_EXTRAORDINARIA', value: D(50000), installments: 2, firstPeriod: '2026-10' });
    expect(run([o]).results[0].applied.toString()).toBe('50000');
    expect(run([o], { period: '2026-12' }).results).toEqual([]);
  });
});

describe('límites y concurrencia', () => {
  it('pensión de alimentos no recibe el límite de embargo', () => expect(run([order({ value: D(700000) })]).results[0].applied.toString()).toBe('700000'));
  it('embargo sin parámetro validado: bloquea, no presume el límite', () => {
    const r = run([order({ type: 'EMBARGO' })]);
    expect(r.results).toEqual([]);
    expect(r.blocks[0]).toMatch(/RJ_INEMBARGABLE_UF/);
  });
  it('embargo con parámetro: solo sobre la parte embargable', () => {
    const r = run([order({ type: 'EMBARGO', value: D(500000) })], { seizureExemptAmount: D(600000) });
    expect(r.results[0].applied.toString()).toBe('150000');
    expect(r.results[0].limited).toMatch(/Límite de embargo/);
  });
  it('insuficiencia: descuenta lo disponible y lo informa', () => {
    const r = run([order({ value: D(900000) })]);
    expect(r.results[0].applied.toString()).toBe('750000');
    expect(r.results[0].shortfall.toString()).toBe('150000');
    expect(r.legalReview[0]).toMatch(/insuficiente/);
  });
  it('varias órdenes dentro del disponible: líneas separadas', () => {
    const r = run([order(), order({ orderId: 'b', number: 2, value: D(100000) })]);
    expect(r.results.map((x) => x.applied.toString())).toEqual(['200000', '100000']);
    expect(r.blocks).toEqual([]);
  });
  it('órdenes que exceden el disponible: conflicto de prelación bloquea el definitivo', () => {
    expect(run([order({ value: D(500000) }), order({ orderId: 'b', number: 2, value: D(500000) })]).blocks[0]).toMatch(/prelación/);
  });
  it('misma obligación dos veces: no descuenta doble', () => {
    const r = run([order(), order({ version: 2 })]);
    expect(r.results).toHaveLength(1);
    expect(r.blocks[0]).toMatch(/dos veces/);
  });
  it('duplicidad por causa y tipo', () => {
    expect(isDuplicate({ rit: 'C-1-2026', ruc: null, type: 'EMBARGO' }, { rit: 'C-1-2026', ruc: null, type: 'EMBARGO' })).toBe(true);
    expect(isDuplicate({ rit: 'C-1-2026', ruc: null, type: 'EMBARGO' }, { rit: 'C-1-2026', ruc: null, type: 'OTRA' })).toBe(false);
  });
});

describe('vigencias y modificaciones', () => {
  it('cada versión rige hasta la siguiente', () => expect(effectiveSegments([{ id: '1', version: 1, kind: 'INICIAL', from: '2026-01-01', to: null }, { id: '2', version: 2, kind: 'AUMENTO', from: '2026-06-01', to: null }])).toEqual([{ resolutionId: '1', version: 1, from: '2026-01-01', to: '2026-05-31' }, { resolutionId: '2', version: 2, from: '2026-06-01', to: null }]));
  it('suspensión y cese terminan el descuento y conservan el pasado', () => expect(effectiveSegments([{ id: '1', version: 1, kind: 'INICIAL', from: '2026-01-01', to: null }, { id: '2', version: 2, kind: 'SUSPENSION', from: '2026-04-01', to: null }])).toEqual([{ resolutionId: '1', version: 1, from: '2026-01-01', to: '2026-03-31' }]));
  it('la reanudación abre un nuevo tramo', () => expect(effectiveSegments([{ id: '1', version: 1, kind: 'INICIAL', from: '2026-01-01', to: null }, { id: '2', version: 2, kind: 'SUSPENSION', from: '2026-04-01', to: null }, { id: '3', version: 3, kind: 'NUEVA_RESOLUCION', from: '2026-07-01', to: null }]).map((s) => s.resolutionId)).toEqual(['1', '3']));
  it('una versión con la misma fecha reemplaza a la anterior', () => expect(effectiveSegments([{ id: '1', version: 1, kind: 'INICIAL', from: '2026-01-01', to: null }, { id: '2', version: 2, kind: 'REBAJA', from: '2026-01-01', to: null }]).map((s) => s.resolutionId)).toEqual(['2']));
  it('estados cerrados no se reabren', () => { expect(canTransition('FINALIZADA', 'VIGENTE')).toBe(false); expect(canTransition('SUSPENDIDA', 'VIGENTE')).toBe(true); });
  it('términos incompletos se rechazan', () => {
    expect(termsIssues({ kind: 'INICIAL', modality: 'PORCENTAJE_RENTA', value: '10', baseCode: null })[0]).toMatch(/base/);
    expect(termsIssues({ kind: 'CESE', modality: 'MONTO_FIJO', value: '1', baseCode: null })).toHaveLength(1);
    expect(termsIssues({ kind: 'CESE', modality: null, value: null, baseCode: null })).toEqual([]);
  });
});

describe('segregación de funciones', () => {
  const r = { documentId: 'd', documentVerifiedBy: 'b@x', registeredByUserId: 'u1' };
  it('sin documento no se activa', () => expect(activationIssues({ ...r, documentId: null }, 'u2')[0]).toMatch(/documento/));
  it('sin verificar no se activa', () => expect(activationIssues({ ...r, documentVerifiedBy: null }, 'u2')[0]).toMatch(/verificado/));
  it('quien registra no aprueba', () => expect(activationIssues(r, 'u1')[0]).toMatch(/distinto/));
  it('con respaldo y otra persona se activa', () => expect(activationIssues(r, 'u2')).toEqual([]));
  it('cada etapa del pago, otra persona', () => { expect(segregationIssue(['u1'], 'u1')).toMatch(/Segregación/); expect(segregationIssue(['u1'], 'u2')).toBeNull(); });
});

describe('conciliación', () => {
  const l = (applied: number, accounted: number, transferred: number, conciliated: number) => ledgerStatus({ ordered: D(100), applied: D(applied), accounted: D(accounted), transferred: D(transferred), conciliated: D(conciliated) }).status;
  it('descontar no cumple la orden', () => { expect(l(100, 0, 0, 0)).toBe('POR_CONTABILIZAR'); expect(l(100, 100, 0, 0)).toBe('POR_PAGAR'); expect(l(100, 100, 100, 0)).toBe('PAGO_POR_CONCILIAR'); });
  it('solo el pago conciliado la cumple', () => expect(l(100, 100, 100, 100)).toBe('CUMPLIDA'));
});

describe('nómina de corrección', () => {
  const line = (id: string, amount: number): OutLine => ({ conceptCode: 'RJ_PENSION_ALIMENTOS', amount: D(amount), contractId: 'c', origin: 'SYSTEM_CALCULATION', sourceRecordId: id });
  const prior = (id: string, amount: number) => ({ conceptCode: 'RJ_PENSION_ALIMENTOS', conceptId: 'x', contractId: 'c', amount: D(amount), sourceRecordId: id, conceptName: 'N' });
  it('sin cambio no vuelve a descontar', () => expect(diffLines([line('a', 100)], [prior('a', 100)])).toEqual([]));
  it('cada obligación se compara por separado', () => {
    const d = diffLines([line('a', 150), line('b', 100)], [prior('a', 100), prior('b', 100)]);
    expect(d.map((x) => [x.sourceRecordId, x.amount.toString()])).toEqual([['a', '50']]);
  });
  it('una orden retirada genera la devolución', () => expect(diffLines([], [prior('a', 100)])[0].amount.toString()).toBe('-100'));
});

describe('recibo de liquidación', () => {
  const row = (conceptCode: string, conceptName: string, conceptType: 'EARNING' | 'DEDUCTION', amount: number, category: string) => ({ conceptCode, conceptName, conceptType, amount: D(amount), quantity: null, rate: null, baseAmount: null, pensionable: conceptType === 'EARNING', employerCost: false, concept: { category } });
  it('cada retención va en DESCUENTOS, diferenciada, e impacta el líquido sin datos del beneficiario', () => {
    const details = [row('SUELDO_BASE', 'Sueldo', 'EARNING', 1000000, 'TAXABLE'), row('RJ_PENSION_ALIMENTOS', 'RETENCIÓN JUDICIAL – PENSIÓN DE ALIMENTOS (N° 7)', 'DEDUCTION', 200000, 'OTHER_DEDUCTION'), row('RJ_PENSION_ALIMENTOS', 'RETENCIÓN JUDICIAL – PENSIÓN DE ALIMENTOS (N° 8)', 'DEDUCTION', 100000, 'OTHER_DEDUCTION')];
    const r = receiptSections(details, { totalEarnings: D(1000000), totalDeductions: D(300000), netAmount: D(700000) });
    expect(r.issues).toEqual([]);
    expect(r.sections.otherDeductions.map((d) => d.name)).toEqual(['RETENCIÓN JUDICIAL – PENSIÓN DE ALIMENTOS (N° 7)', 'RETENCIÓN JUDICIAL – PENSIÓN DE ALIMENTOS (N° 8)']);
    expect(JSON.stringify(r)).not.toMatch(/RIT|tribunal|beneficiari/i);
  });
});
