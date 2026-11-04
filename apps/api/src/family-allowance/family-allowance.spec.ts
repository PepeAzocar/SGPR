/**
 * ASF-01 — Asignación Familiar: pruebas críticas herméticas (sin base real).
 * Montos de tramos HIPOTÉTICOS: solo prueban el mecanismo (no son valores legales cargados).
 */
import { Prisma } from '../generated/prisma/client.js';
import { workbook } from '../common/utils/xlsx.js';
import { readSheet } from '../common/utils/xlsx-reader.js';
import { computeVerifierDigit } from '../common/validators/rut.util.js';
import { chargesSummary, chargesText, mapRows, passiveCalculation, paymentBreakdown, referenceSemester, validateRecords, type ValidationContext } from './rules.js';
import { familyChargesOf } from '../payroll-results/payroll-results.service.js';
import { PayrollEngineService } from '../payroll-engine/payroll-engine.service.js';
import { LegalParameterResolutionError } from '../legal-parameters/legal-parameter-resolver.service.js';
import type { CalcContext, Outcome } from '../payroll-run/calculation-types.js';

const rut = (body: number) => `${body}-${computeVerifierDigit(String(body))}`;
const JOSE = rut(12345678), ANA = rut(15111222), EX = rut(9876543), HIJO1 = rut(24111222), HIJO2 = rut(25333444);
const CONSOLIDADO = { employeeRun: ['RUT Trabajador'], employeeName: ['Nombre'], chargesCount: ['N° Cargas'], chargesSimple: ['Cargas Simples'], chargesDouble: ['Cargas Dobles'], unitAmount: ['Valor Unitario'], totalAmount: ['Monto Total'], originPeriod: ['Período Origen'], payPeriod: ['Período Pago'], movementType: ['Movimiento'] };
const DETALLE = { employeeRun: ['RUT Trabajador'], chargeRun: ['RUT Carga'], chargeName: ['Nombre Carga'], chargeType: ['Tipo Carga'], unitAmount: ['Valor Unitario'], totalAmount: ['Monto'], originPeriod: ['Período Origen'] };

function ctx(over: Partial<ValidationContext> = {}): ValidationContext {
  return {
    layout: 'CONSOLIDADO', batchPayPeriod: '2026-11',
    employeesByRun: new Map([[JOSE, { id: 'e-jose', name: 'José Pérez Soto' }], [ANA, { id: 'e-ana', name: 'Ana Rojas' }], [EX, { id: 'e-ex', name: 'Ex Trabajador' }]]),
    contracts: new Map([['e-jose', [{ from: '2024-01-01', to: null }]], ['e-ana', [{ from: '2025-03-01', to: null }]], ['e-ex', [{ from: '2020-01-01', to: '2026-09-30' }]]]),
    members: new Map([['e-jose', [
      { run: HIJO1, status: 'PAGO_AUTORIZADO', chargeType: 'SIMPLE', recognitionFrom: '2025-01-01', recognitionTo: null },
      { run: HIJO2, status: 'PAGO_AUTORIZADO', chargeType: 'DOBLE', recognitionFrom: '2025-01-01', recognitionTo: null },
      { run: null, status: 'REGISTRADO', chargeType: null, recognitionFrom: null, recognitionTo: null },
    ]]]),
    paidKeys: new Set(), pendingKeys: new Set(), fullMonthLeaves: new Set(), closedPayPeriods: new Set(), ...over,
  };
}
const sheet = (head: string[], rows: Array<Array<string | number | null>>) => readSheet(workbook([{ name: 'Caja', rows: [head, ...rows] }])).rows;
const HEAD_C = ['RUT Trabajador', 'Nombre', 'N° Cargas', 'Cargas Simples', 'Cargas Dobles', 'Valor Unitario', 'Monto Total', 'Período Origen', 'Período Pago', 'Movimiento'];

describe('Lectura del Excel y plantillas configurables', () => {
  it('lee un .xlsx (ida y vuelta con el generador) y ubica columnas sin distinguir tildes ni mayúsculas', () => {
    const rows = sheet(['rut trabajador', 'NOMBRE', 'n° cargas', 'monto total', 'periodo origen'], [[JOSE, 'José Pérez', 2, 44000, '2026-11']]);
    expect(rows[1]).toEqual([JOSE, 'José Pérez', 2, 44000, '2026-11']);
    const { records, missing } = mapRows(rows, 1, { ...CONSOLIDADO, originPeriod: ['Período Origen'] });
    expect(missing).toEqual([]);
    expect(records[0]).toMatchObject({ employeeRun: JOSE, chargesCount: 2, totalAmount: 44000, originPeriod: '2026-11' });
  });
  it('falta una columna obligatoria: se informa (sin inventar datos)', () => {
    expect(mapRows(sheet(['Nombre', 'Monto Total'], [['x', 1]]), 1, CONSOLIDADO).missing).toEqual(['employeeRun']);
  });
  it('montos en texto chileno y períodos en varios formatos', () => {
    const { records } = mapRows(sheet(HEAD_C, [[JOSE, null, 1, null, null, '$ 22.000', '$ 22.000', '11/2026', 202611, 'Mensual']]), 1, CONSOLIDADO);
    expect(records[0]).toMatchObject({ unitAmount: 22000, totalAmount: 22000, originPeriod: '2026-11', payPeriod: '2026-11', movementType: 'NORMAL' });
  });
});

describe('Instancia temporal de validación (clasificación)', () => {
  const recs = (rows: Array<Array<string | number | null>>, layout: 'CONSOLIDADO' | 'DETALLE' = 'CONSOLIDADO', c = ctx({ layout })) =>
    validateRecords(mapRows(sheet(layout === 'DETALLE' ? ['RUT Trabajador', 'RUT Carga', 'Nombre Carga', 'Tipo Carga', 'Valor Unitario', 'Monto', 'Período Origen'] : HEAD_C, rows), 1, layout === 'DETALLE' ? DETALLE : CONSOLIDADO).records, c);
  const codes = (r: { issues: Array<{ code: string }> }) => r.issues.map((i) => i.code);

  it('importación válida: 2 simples + 1 doble = 3 cargas, 4 unidades × valor', () => {
    const [r] = recs([[JOSE, 'José Pérez', 3, 2, 1, 11000, 44000, '2026-11', null, null]], 'CONSOLIDADO', ctx({ members: new Map([['e-jose', [1, 2, 3].map((i) => ({ run: rut(20000000 + i), status: 'RECONOCIDA', chargeType: i === 3 ? 'DOBLE' : 'SIMPLE', recognitionFrom: '2025-01-01', recognitionTo: null }))]]) }));
    expect(r).toMatchObject({ classification: 'VALIDO', employeeId: 'e-jose', chargesCount: 3, payPeriod: '2026-11' });
  });
  it('RUN con dígito verificador inválido y RUN inexistente: RECHAZADOS', () => {
    const [bad, none] = recs([['12345678-0', null, 1, null, null, null, 22000, '2026-11', null, null], [rut(11111111), null, 1, null, null, null, 22000, '2026-11', null, null]]);
    expect([bad.classification, codes(bad)]).toEqual(['RECHAZADO', ['RUN_INVALIDO']]);
    expect(none.classification).toBe('RECHAZADO');
    expect(codes(none)).toContain('COLABORADOR_INEXISTENTE');
  });
  it('trabajador desvinculado con retroactivo de su período laboral: OBSERVADO (no rechazado); sin relación: RECHAZADO', () => {
    const [retro, out] = recs([[EX, null, 1, null, null, null, 22000, '2026-08', null, null], [EX, null, 1, null, null, null, 22000, '2026-10', null, null]]);
    expect(retro.classification).toBe('OBSERVADO');
    expect(codes(retro)).toEqual(expect.arrayContaining(['RETROACTIVO', 'DESVINCULADO_RETROACTIVO']));
    expect(retro.movementType).toBe('RETROACTIVO');
    expect(out.classification).toBe('RECHAZADO');
    expect(codes(out)).toContain('SIN_RELACION_LABORAL');
  });
  it('retroactivo de un trabajador vigente: VÁLIDO, marcado RETROACTIVO', () => {
    const [r] = recs([[ANA, null, null, null, null, null, 22000, '2026-09', null, null]]);
    expect(r.movementType).toBe('RETROACTIVO');
    expect(codes(r)).toContain('RETROACTIVO');
  });
  it('duplicidad dentro del archivo y respecto de un pago anterior', () => {
    const rows: Array<Array<string | number | null>> = [[ANA, null, 1, null, null, null, 22000, '2026-11', null, null], [ANA, null, 1, null, null, null, 22000, '2026-11', null, null]];
    const [a, b] = recs(rows);
    expect(codes(b)).toContain('DUPLICADO_ARCHIVO');
    expect(b.classification).toBe('RECHAZADO');
    const [again] = recs([rows[0]], 'CONSOLIDADO', ctx({ paidKeys: new Set([a.dedupKey!]) }));
    expect([again.classification, codes(again)]).toEqual(['RECHAZADO', expect.arrayContaining(['DUPLICADO_PAGO_PREVIO'])]);
  });
  it('monto inconsistente (unitario × cargas ≠ total) y cargas por tipo que no suman: RECHAZADOS', () => {
    const [m, c] = recs([[ANA, null, 2, null, null, 11000, 30000, '2026-11', null, null], [ANA, null, 3, 1, 1, null, 33000, '2026-11', null, null]]);
    expect(codes(m)).toContain('MONTO_INCONSISTENTE');
    expect(codes(c)).toContain('CANTIDAD_INCONSISTENTE');
  });
  it('cantidad distinta a las cargas reconocidas en GPR y licencia médica del mes completo: OBSERVADOS', () => {
    const [r] = recs([[JOSE, null, 3, null, null, null, 33000, '2026-11', null, null]], 'CONSOLIDADO', ctx({ fullMonthLeaves: new Set(['e-jose|2026-11']) }));
    expect(r.classification).toBe('OBSERVADO');
    expect(codes(r)).toEqual(expect.arrayContaining(['CANTIDAD_DIFIERE_GRUPO_FAMILIAR', 'LICENCIA_MEDICA_PERIODO']));
  });
  it('período de origen posterior al de pago y regularización negativa: RECHAZADOS', () => {
    const [f, neg] = recs([[ANA, null, 1, null, null, null, 22000, '2026-12', null, null], [ANA, null, 1, null, null, null, -5000, '2026-10', null, 'Regularización']]);
    expect(codes(f)).toContain('PERIODO_FUTURO');
    expect(codes(neg)).toContain('MONTO_NEGATIVO');
  });
  it('detalle por carga: carga no registrada OBSERVADA; doble = 2 × unitario; tipo distinto observado', () => {
    const rs = recs([[JOSE, HIJO1, 'Hijo 1', 'S', 11000, 11000, '2026-11'], [JOSE, HIJO2, 'Hijo 2', 'D', 11000, 22000, '2026-11'], [JOSE, rut(26000111), 'Otro', 'S', 11000, 11000, '2026-11'], [JOSE, HIJO1, 'Hijo 1', 'D', 11000, 11000, '2026-10']], 'DETALLE');
    expect(rs.map((r) => r.classification)).toEqual(['VALIDO', 'VALIDO', 'OBSERVADO', 'RECHAZADO']);
    expect(codes(rs[2])).toContain('CARGA_NO_REGISTRADA');
    expect(codes(rs[3])).toEqual(expect.arrayContaining(['MONTO_INCONSISTENTE', 'TIPO_CARGA_DIFIERE']));
  });
  it('período de pago con nómina cerrada: OBSERVADO (solo por corrección)', () => {
    const [r] = recs([[ANA, null, 1, null, null, null, 22000, '2026-11', null, null]], 'CONSOLIDADO', ctx({ closedPayPeriods: new Set(['2026-11']) }));
    expect(codes(r)).toContain('PERIODO_PAGO_CERRADO');
  });
  it('desglose del pago: solo lo informado (sin inventar tipos)', () => {
    expect(paymentBreakdown({ layout: 'CONSOLIDADO', chargeType: null, chargesCount: 3, chargesSimple: null, chargesDouble: null, chargesMaternal: null })).toEqual({ chargesCount: 3, chargesSimple: 0, chargesDouble: 0, chargesMaternal: 0, chargesUnknown: 3 });
    expect(paymentBreakdown({ layout: 'DETALLE', chargeType: 'DOBLE', chargesCount: 1, chargesSimple: null, chargesDouble: null, chargesMaternal: null })).toMatchObject({ chargesDouble: 1, chargesUnknown: 0 });
  });
});

describe('Cálculo GPR pasivo (control)', () => {
  const TRAMOS = { A: { limit: 600000, amount: 22000 }, B: { limit: 900000, amount: 13500 }, C: { limit: 1400000, amount: 4300 } }; // HIPOTÉTICOS
  const m = (chargeType: string | null, status = 'PAGO_AUTORIZADO', from = '2025-01-01') => ({ status, chargeType, recognitionFrom: from, recognitionTo: null });
  it('tramo B, 2 simples + 1 doble = 4 unidades', () => {
    expect(passiveCalculation({ period: '2026-11', members: [m('SIMPLE'), m('SIMPLE'), m('DOBLE')], income: { average: 750000, months: 6 }, tramos: TRAMOS })).toMatchObject({ status: 'DETERMINADO', tramo: 'B', amount: 54000 });
  });
  it('sin cargas reconocidas: no asume derecho; sin tramos o ingresos: NO DETERMINABLE; antecedentes parciales: ESTIMADO', () => {
    expect(passiveCalculation({ period: '2026-11', members: [m('SIMPLE', 'REGISTRADO')], income: { average: 500000, months: 6 }, tramos: TRAMOS })).toMatchObject({ status: 'SIN_CARGAS_RECONOCIDAS', amount: 0 });
    expect(passiveCalculation({ period: '2026-11', members: [m('SIMPLE')], income: { average: 500000, months: 6 }, tramos: null })).toMatchObject({ status: 'NO_DETERMINABLE', amount: null });
    expect(passiveCalculation({ period: '2026-11', members: [m('SIMPLE')], income: null, tramos: TRAMOS })).toMatchObject({ status: 'NO_DETERMINABLE' });
    expect(passiveCalculation({ period: '2026-11', members: [m('SIMPLE', 'RECONOCIDA', '2026-11-15')], income: { average: 500000, months: 4 }, tramos: TRAMOS })).toMatchObject({ status: 'ESTIMADO', tramo: 'A', amount: 22000 });
    expect(passiveCalculation({ period: '2026-11', members: [m('SIMPLE')], income: { average: 2000000, months: 6 }, tramos: TRAMOS })).toMatchObject({ tramo: 'D', amount: 0 });
  });
  it('semestre de referencia: enero–junio rige de julio a junio siguiente', () => {
    expect(referenceSemester('2026-11')).toEqual(['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06']);
    expect(referenceSemester('2027-03')[0]).toBe('2026-01');
  });
});

describe('Cabecera de la liquidación: N.º de cargas y tipo', () => {
  const p = (c: number | null, s: number, d: number, mt = 0, u = 0, amount = 1000) => ({ chargesCount: c, chargesSimple: s, chargesDouble: d, chargesMaternal: mt, chargesUnknown: u, amount });
  it('una carga, varias cargas y tipos distintos', () => {
    expect(chargesText(chargesSummary([p(1, 1, 0)]))).toEqual({ count: '1', type: '1 simple' });
    expect(chargesText(chargesSummary([p(3, 2, 1)]))).toEqual({ count: '3', type: '2 simples / 1 doble' });
    expect(chargesText(chargesSummary([p(1, 1, 0), p(1, 0, 1), p(1, 0, 0, 1)]))).toEqual({ count: '3', type: '1 simple / 1 doble / 1 maternal' });
  });
  it('sin beneficio pagado: indicación clara; cantidad no informada por la entidad: no se inventa', () => {
    expect(chargesText(null)).toEqual({ count: 'Sin asignación familiar pagada en el período', type: '—' });
    expect(chargesText(chargesSummary([p(null, 0, 0)]))).toEqual({ count: 'No informado por la entidad', type: 'No informado por la entidad' });
    expect(chargesText(chargesSummary([p(2, 0, 0, 0, 2)]))).toEqual({ count: '2', type: '2 sin tipo informado' });
  });
});

// ---------------------------------------------------------------------------
// Motor: solo pagos oficiales aprobados; no imponible ni tributable; líquido.
// ---------------------------------------------------------------------------
const D = (v: string | number) => new Prisma.Decimal(v);
const OFFICIAL: Record<string, string> = {
  UF: '41300', TOPE_IMPONIBLE_AFP_SALUD_UF: '90', TOPE_IMPONIBLE_AFC_UF: '135.2', AFP_COTIZACION_OBLIGATORIA_PCT: '10', AFP_COMISION_PCT: '1.44', SALUD_COTIZACION_PCT: '7',
  AFC_TRABAJADOR_INDEFINIDO_PCT: '0.6', AFC_EMPLEADOR_INDEFINIDO_PCT: '2.4', SIS_TASA_PCT: '1.78', APORTE_EMPLEADOR_21735_CCI_PCT: '0.1', APORTE_EMPLEADOR_21735_CEV_PCT: '0.72',
  APORTE_EMPLEADOR_21735_CRP_PCT: '0.9', MUTUAL_COTIZACION_BASICA_PCT: '0.9', MUTUAL_SANNA_PCT: '0', MUTUAL_COTIZACION_ADICIONAL_PCT: '0', UTM: '72440',
};
const NORM = [['0', '13.5', '0', '0'], ['13.5', '30', '0.04', '0.54'], ['30', '50', '0.08', '1.74'], ['50', null, '0.135', '4.49']].map(([f, t, k, r]) => ({ fromUtm: D(f!), toUtm: t === null ? null : D(t), factor: D(k!), deductionUtm: D(r!) }));
const legal = {
  async resolveNumber(code: string, on: Date) { const v = OFFICIAL[code]; if (v === undefined) throw new LegalParameterResolutionError(code, 'NOT_FOUND', on); return { parameterId: `p-${code}`, code, version: 1, scopeKey: 'GLOBAL', value: D(v), unit: '', effectiveFrom: on, effectiveTo: null, sourceName: null, sourceUrl: null }; },
  async resolveTaxTable(on: Date) { return { parameterId: 'iusc', code: 'IUSC_TABLA_MENSUAL', version: 1, scopeKey: 'GLOBAL', unit: 'UTM', effectiveFrom: on, effectiveTo: null, sourceName: null, sourceUrl: null, brackets: NORM }; },
};
const reading = (kind: string, value: unknown) => ({ itemCode: '', value: { kind, value }, validFrom: '2026-01-01', validTo: null, recordId: 'r', recordedAt: new Date(), origin: 'CONTRACT', sourceTable: null, sourceId: null, sourceEventId: null });

async function calc(payments: Array<Record<string, unknown>>) {
  const queried: Array<Record<string, unknown>> = [];
  const prisma = {
    contractType: { findUnique: async () => ({ code: 'INDEFINIDO' }) }, healthInstitution: { findUnique: async () => ({ type: 'FONASA' }) },
    legalParameter: { findFirst: async () => ({ numericValue: D('3.5') }) }, calculationProcedureVersion: { findFirst: async () => null, findUnique: async () => null },
    payrollFormula: { findMany: async () => [] }, payrollSequencePlan: { findFirst: async () => null }, payrollConcept: { findUnique: async () => null }, payrollAccumulator: { findMany: async () => [] },
    familyAllowancePayment: { findMany: async (a: { where: Record<string, unknown> }) => { queried.push(a.where); return payments.filter((p) => p.payPeriod === a.where.payPeriod && p.status === a.where.status && p.employeeId === a.where.employeeId); } },
  };
  const reader = { payrollInputs: async () => [], instances: async () => [], pensionSavings: async () => [], segments: async (item: string) => (item === 'CTR.SUELDO_BASE' ? [reading('numeric', '1000000')] : []) };
  const svc = new PayrollEngineService(prisma as never, reader as never, legal as never, { resolve: async () => ({ regime: 'CODIGO_TRABAJO', implemented: true }) } as never);
  const ctx: CalcContext = {
    process: { id: 'p', legalEntityId: 'le', laborRegimeId: 'ct', type: 'REGULAR' }, laborRegime: { code: 'CODIGO_TRABAJO', engineRegime: 'CODIGO_TRABAJO' },
    period: { payrollPeriodId: 'nov', year: 2026, month: 11, start: '2026-11-01', end: '2026-11-30' }, employeeId: 'e-jose',
    contracts: [{ contractId: 'k', from: '2026-11-01', to: '2026-11-30', values: { 'CTR.SUELDO_BASE': reading('numeric', '1000000'), 'CTR.CALIDAD': reading('ref', 'ind'), 'CTR.FECHA_INICIO': reading('date', '2024-01-01') } as never }],
    employee: { 'PRE.AFP': reading('ref', 'afp'), 'SAL.INSTITUCION': reading('ref', 'fonasa') } as never, asOf: new Date(),
  };
  const out = await svc.calculate(ctx);
  if (out.kind !== 'CALCULATED') throw new Error(out.kind);
  return { o: out as Extract<Outcome, { kind: 'CALCULATED' }>, queried };
}
const pay = (over: Record<string, unknown> = {}) => ({ id: 'pay-1', employeeId: 'e-jose', payPeriod: '2026-11', originPeriod: '2026-11', status: 'APROBADO', source: 'CCAF', entity: 'Caja X', tramo: 'B', chargesCount: 3, chargesSimple: 2, chargesDouble: 1, chargesMaternal: 0, chargesUnknown: 0, amount: D(54000), batchId: 'lote-1', sourceRowId: 'row-1', movementType: 'NORMAL', ...over });

describe('Integración con remuneraciones (motor CT)', () => {
  it('pago aprobado: haber «Asignación familiar» no imponible ni tributable; el líquido sube exactamente el monto', async () => {
    const base = (await calc([])).o;
    const { o, queried } = await calc([pay()]);
    const line = o.lines.find((l) => l.conceptCode === 'ASIGNACION_FAMILIAR')!;
    expect(line).toMatchObject({ sourceRecordId: 'pay-1', pensionable: false, incomeTaxable: false, healthTaxable: false, unemploymentTaxable: false });
    expect(line.amount.toString()).toBe('54000');
    expect(queried[0]).toMatchObject({ payPeriod: '2026-11', status: 'APROBADO' });
    const amt = (x: typeof o, c: string) => x.lines.find((l) => l.conceptCode === c)?.amount.toString();
    for (const c of ['AFP', 'SALUD', 'AFC', 'IMPUESTO_UNICO', 'SIS_EMPLEADOR']) expect(amt(o, c)).toBe(amt(base, c));
    expect(o.totals!.netAmount.minus(base.totals!.netAmount).toString()).toBe('54000');
    expect(o.totals!.totalPensionable.toString()).toBe(base.totals!.totalPensionable.toString());
    expect(familyChargesOf(o.trace)).toEqual({ count: 3, simple: 2, double: 1, maternal: 0, unknown: 0, paidAmount: 54000 });
  });
  it('sin pagos aprobados no hay haber (el cálculo pasivo nunca genera pago) y la cabecera indica ausencia', async () => {
    const { o } = await calc([pay({ status: 'ANULADO' }), pay({ id: 'p2', payPeriod: '2026-12' })]);
    expect(o.lines.some((l) => l.conceptCode === 'ASIGNACION_FAMILIAR')).toBe(false);
    expect(chargesText(familyChargesOf(o.trace))).toEqual({ count: 'Sin asignación familiar pagada en el período', type: '—' });
  });
  it('retroactivo aprobado se paga en el período de pago con origen RETROACTIVE', async () => {
    const { o } = await calc([pay({ originPeriod: '2026-09', movementType: 'RETROACTIVO' })]);
    expect(o.lines.find((l) => l.conceptCode === 'ASIGNACION_FAMILIAR')!.origin).toBe('RETROACTIVE');
  });
});
