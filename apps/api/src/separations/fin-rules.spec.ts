import { describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import { addBusinessDays, calculate, canMove, causeBlockedByLeave, CONTROLS, chainIssue, controlIssues, feriadoCalendarDays, installmentIssues, paymentAfter, previsionalState, serviceYears, type CalcInput, type RuleRef } from './fin-rules.js';

const rule = (code: string, params: Record<string, unknown> = {}, status = 'VALIDADA'): RuleRef => ({ code, version: 1, status, params });
const IAS = { daysPerYear: 30, fractionMonths: 6, maxDays: 330, minYears: 1, capUF: 90 };
const rules = { CT_IAS: rule('CT_IAS', IAS), CT_SUSTITUTIVA: rule('CT_SUSTITUTIVA', { days: 30 }), CT_FERIADO: rule('CT_FERIADO'), CT_AFC: rule('CT_AFC') };
const c161 = rule('CAUSAL:161_1', { notice: '30_DIAS', substitutive: true, years: true, afc: true });
const base = (o: Partial<CalcInput> = {}): CalcInput => ({ regime: 'CODIGO_TRABAJO', cause: '161_1', causeRule: c161, rules, regimeActive: true, hiredOn: '2020-01-01', endDate: '2026-10-31', noticeGivenOn: null, fixedMonthly: '1000000', variableLast3: [], uf: '40000', payroll: { resultId: 'r', gross: '1000000', legalDeductions: '200000', net: '800000', alreadyPaid: false }, feriado: { supported: true, pendingDays: 5, proportionalDays: 2, progressiveDays: 0, calendarDays: 7 }, afc: { decision: 'NO_IMPUTA', certificateAmount: null, indefinite: true }, extras: [], deductions: [], judicial: [], activeAlimonyOrders: 0, ...o });
const amt = (r: ReturnType<typeof calculate>, code: string) => r.lines.find((l) => l.code === code)?.amount;

describe('necesidades de la empresa y despido', () => {
  it('sin aviso: sustitutiva y años', () => { const r = calculate(base()); expect(amt(r, 'SUSTITUTIVA_AVISO')).toBe('1000000'); expect(amt(r, 'INDEMNIZACION_ANOS')).toBe('7000000'); expect(r.blocks).toEqual([]); });
  it('con 30 días de aviso no hay sustitutiva', () => expect(amt(calculate(base({ noticeGivenOn: '2026-10-01' })), 'SUSTITUTIVA_AVISO')).toBeUndefined());
  it('fracción: justo seis meses no suma; más de seis sí', () => { expect(serviceYears('2020-01-01', '2026-06-30', 6).computable).toBe(6); expect(serviceYears('2020-01-01', '2026-07-01', 6).computable).toBe(7); });
  it('menos de un año no genera años de servicio', () => expect(amt(calculate(base({ hiredOn: '2026-03-01' })), 'INDEMNIZACION_ANOS')).toBeUndefined());
  it('tope de 330 días', () => expect(amt(calculate(base({ hiredOn: '2000-01-01' })), 'INDEMNIZACION_ANOS')).toBe('11000000'));
  it('tope de 90 UF en la base', () => { const r = calculate(base({ fixedMonthly: '5000000' })); expect(amt(r, 'SUSTITUTIVA_AVISO')).toBe('3600000'); expect(r.notes.join()).toMatch(/90 UF/); });
  it('remuneración mixta promedia tres meses', () => expect(calculate(base({ variableLast3: ['100000', '200000', '300000'] })).bases.ultimaRemuneracion).toBe('1200000'));
  it('variable con menos de tres meses bloquea', () => expect(calculate(base({ variableLast3: ['100000'] })).blocks.join()).toMatch(/tres meses/));
  it('remuneración solo variable', () => expect(calculate(base({ fixedMonthly: '0', variableLast3: ['300000', '300000', '300000'] })).bases.ultimaRemuneracion).toBe('300000'));
});

describe('causales sin indemnización', () => {
  for (const [name, code] of [['renuncia', '159_2'], ['mutuo acuerdo', '159_1'], ['vencimiento de plazo', '159_4'], ['término de obra', '159_5'], ['disciplinario', '160']]) {
    it(`${name}: sin años de servicio`, () => { const r = calculate(base({ cause: code, causeRule: rule(`CAUSAL:${code}`) })); expect(amt(r, 'INDEMNIZACION_ANOS')).toBeUndefined(); expect(amt(r, 'SUSTITUTIVA_AVISO')).toBeUndefined(); });
  }
});

describe('bloqueos jurídicos', () => {
  it('regla por validar bloquea', () => expect(calculate(base({ rules: { ...rules, CT_IAS: rule('CT_IAS', IAS, 'POR_VALIDAR') } })).blocks.join()).toMatch(/CT_IAS.*pendiente/));
  it('causal por validar bloquea', () => expect(calculate(base({ causeRule: rule('CAUSAL:161_1', {}, 'POR_VALIDAR') })).blocks.join()).toMatch(/pendiente/));
  it('régimen inactivo bloquea', () => expect(calculate(base({ regimeActive: false })).blocks.join()).toMatch(/activado/));
  it('estatuto especial: no recibe reglas del Código del Trabajo ni 1,25 días', () => { const r = calculate(base({ regime: 'LEY_19070', feriado: { supported: false, pendingDays: 0, proportionalDays: 0, progressiveDays: 0, calendarDays: 0 } })); expect(amt(r, 'INDEMNIZACION_ANOS')).toBeUndefined(); expect(amt(r, 'SUSTITUTIVA_AVISO')).toBeUndefined(); expect(r.blocks.join()).toMatch(/motor de prestaciones/); expect(r.blocks.join()).toMatch(/1,25/); });
  it('sin liquidación del mes bloquea y no suma estimaciones', () => { const r = calculate(base({ payroll: null })); expect(r.blocks.join()).toMatch(/liquidación/); expect(r.totals.remuneraciones).toBe('0'); });
  it('liquidación ya pagada no se duplica', () => expect(amt(calculate(base({ payroll: { resultId: 'r', gross: '1', legalDeductions: '0', net: '1', alreadyPaid: true } })), 'LIQUIDACION_TERMINO')).toBeUndefined());
  it('remuneración imponible suelta debe ir por Nómina', () => expect(calculate(base({ extras: [{ code: 'HE', name: 'Horas', group: 'REMUNERACION', amount: '1', kind: 'REMUNERACION_NOMINA', basis: 'x' }] })).blocks.join()).toMatch(/Nómina/));
  it('indemnización voluntaria exige evaluación tributaria', () => expect(calculate(base({ extras: [{ code: 'V', name: 'Voluntaria', group: 'INDEMNIZACION', amount: '1', kind: 'VOLUNTARIA', basis: 'x' }] })).blocks.join()).toMatch(/tributaria/));
});

describe('feriado y AFC', () => {
  it('feriado valorizado en días corridos más proporcional', () => { const r = calculate(base()); expect(amt(r, 'FERIADO_PENDIENTE')).toBe(String(33333 * 7)); expect(amt(r, 'FERIADO_PROPORCIONAL')).toBe(String(33333 * 2)); });
  it('días inhábiles incidentes', () => expect(feriadoCalendarDays('2026-10-30', 5, new Set())).toBe(7));
  it('feriados legales se suman', () => expect(feriadoCalendarDays('2026-10-30', 5, new Set(['2026-11-02']))).toBe(10));
  it('sin decisión AFC bloquea', () => expect(calculate(base({ afc: { decision: null, certificateAmount: null, indefinite: true } })).blocks.join()).toMatch(/Seguro de Cesantía/));
  it('imputación sin certificado no presume saldo', () => { const r = calculate(base({ afc: { decision: 'IMPUTA', certificateAmount: null, indefinite: true } })); expect(r.blocks.join()).toMatch(/certificado/); expect(amt(r, 'IMPUTACION_AFC')).toBeUndefined(); });
  it('imputación con certificado', () => expect(amt(calculate(base({ afc: { decision: 'IMPUTA', certificateAmount: '500000', indefinite: true } })), 'IMPUTACION_AFC')).toBe('500000'));
  it('plazo fijo no imputa', () => expect(amt(calculate(base({ afc: { decision: 'IMPUTA', certificateAmount: '500000', indefinite: false } })), 'IMPUTACION_AFC')).toBeUndefined());
});

describe('descuentos y retenciones', () => {
  it('descuento de remuneraciones no alcanza indemnizaciones', () => { const r = calculate(base({ deductions: [{ code: 'A', name: 'Anticipo', amount: '900000', scope: 'REMUNERACION', basis: 'x', authorized: true }] })); expect(amt(r, 'A')).toBe('800000'); expect(r.notes.join()).toMatch(/100000/); });
  it('descuento sin autorización bloquea', () => expect(calculate(base({ deductions: [{ code: 'A', name: 'P', amount: '1', scope: 'FINIQUITO', basis: 'x', authorized: false }] })).blocks.join()).toMatch(/autorización/));
  it('retención vigente sin determinar bloquea', () => expect(calculate(base({ activeAlimonyOrders: 1 })).blocks.join()).toMatch(/alimenticias/));
  it('retención por componente, separada del líquido', () => { const r = calculate(base({ judicial: [{ orderNumber: 7, component: 'INDEMNIZACION', amount: '1000', basis: 'Resolución' }], activeAlimonyOrders: 1 })); expect(r.totals.retenciones).toBe('1000'); expect(amt(r, 'RJ_7_INDEMNIZACION')).toBe('1000'); });
  it('retención mayor que el componente bloquea', () => expect(calculate(base({ judicial: [{ orderNumber: 7, component: 'FERIADO', amount: '99999999', basis: 'x' }] })).blocks.join()).toMatch(/supera/));
  it('magnitudes cuadran con el líquido', () => { const t = calculate(base()).totals; expect(Number(t.liquido)).toBe(Number(t.remuneraciones) + Number(t.indemnizaciones) + Number(t.feriado) - Number(t.descuentos) - Number(t.retenciones)); });
});

describe('controles y gobierno', () => {
  it('licencia impide art. 161', () => { expect(causeBlockedByLeave('161_1', true)).toBe(true); expect(causeBlockedByLeave('159_2', true)).toBe(false); });
  it('fuero bloquea; sin revisar también', () => { const all = CONTROLS.map((code) => ({ code, outcome: 'OK' })); expect(controlIssues(all)).toEqual([]); expect(controlIssues(all.map((x) => (x.code === 'FUERO_MATERNAL' ? { ...x, outcome: 'BLOQUEA' } : x)))[0]).toMatch(/bloqueante/); expect(controlIssues([]).length).toBe(CONTROLS.length); });
  it('sin certificado no es deuda', () => { expect(previsionalState({ declared: true, paid: null, certificateId: null })).toBe('SIN_EVIDENCIA'); expect(previsionalState({ declared: true, paid: false, certificateId: 'c' })).toBe('DEUDA_ACREDITADA'); expect(previsionalState({ declared: true, paid: true, certificateId: 'c' })).toBe('AL_DIA'); });
  it('sin autoaprobación', () => expect(chainIssue(['a'], 'a')).toMatch(/autoaprobación/));
  it('estado cerrado no se reabre', () => { expect(canMove('CERRADO', 'EN_REVISION')).toBe(false); expect(canMove('EN_REVISION', 'APROBADO')).toBe(true); });
  it('plazo hábil salta domingo y feriado', () => expect(addBusinessDays('2026-10-30', 3, new Set(['2026-11-02']))).toBe('2026-11-04'));
  it('cuotas deben sumar y traer cláusula', () => { expect(installmentIssues('100', [{ amount: '50', dueDate: 'x' }, { amount: '40', dueDate: 'y' }], 'c')[0]).toMatch(/suman/); expect(installmentIssues('100', [{ amount: '50', dueDate: 'x' }, { amount: '50', dueDate: 'y' }], null)[0]).toMatch(/aceleración/); });
  it('pago parcial y exceso', () => { const d = (n: number) => new Prisma.Decimal(n); expect(paymentAfter(d(100), d(0), d(40))).toMatchObject({ status: 'PARCIAL', over: false }); expect(paymentAfter(d(100), d(40), d(60)).status).toBe('PAGADO'); expect(paymentAfter(d(100), d(40), d(61)).over).toBe(true); });
});
