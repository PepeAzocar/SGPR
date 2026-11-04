/**
 * ASF-02 — Asignación Familiar (modelo normalizado): pruebas críticas herméticas (sin base real).
 * Montos de tramos HIPOTÉTICOS: solo prueban el mecanismo (no son valores legales cargados).
 */
import { Prisma } from '../generated/prisma/client.js';
import { workbook } from '../common/utils/xlsx.js';
import { readSheet } from '../common/utils/xlsx-reader.js';
import { computeVerifierDigit } from '../common/validators/rut.util.js';
import { causanteError, chargesSummary, chargesText, mapRows, modeFromAffiliation, passiveCalculation, paymentBreakdown, paymentSourceError, referenceSemester, requiredAccreditations, sourceConflict, tramoPeriodFor, validateRecords, type CausanteRule, type RecognitionView, type ValidationContext } from './rules.js';
import { equivalentPermissions } from '../common/guards/roles.guard.js';
import { familyChargesOf } from '../payroll-results/payroll-results.service.js';
import { PayrollEngineService } from '../payroll-engine/payroll-engine.service.js';
import { LegalParameterResolutionError } from '../legal-parameters/legal-parameter-resolver.service.js';
import type { CalcContext, Outcome } from '../payroll-run/calculation-types.js';

const rut = (body: number) => `${body}-${computeVerifierDigit(String(body))}`;
const JOSE = rut(12345678), ANA = rut(15111222), EX = rut(9876543), HIJO1 = rut(24111222), HIJO2 = rut(25333444), EMPLEADOR = rut(76111222);
const CONSOLIDADO = { employeeRun: ['RUT Trabajador'], employeeName: ['Nombre'], employerRut: ['RUT Empleador'], chargesCount: ['N° Cargas'], chargesSimple: ['Cargas Simples'], chargesDouble: ['Cargas Duplas'], chargesWithoutPay: ['Cargas Sin Pago'], unitAmount: ['Valor Unitario'], monthAmount: ['Monto Mes'], retroAmount: ['Monto Retroactivo'], totalAmount: ['Monto Total'], folio: ['Folio'], originPeriod: ['Período Origen'], payPeriod: ['Período Pago'], movementType: ['Movimiento'] };
const DETALLE = { employeeRun: ['RUT Trabajador'], chargeRun: ['RUT Causante'], chargeName: ['Nombre Causante'], causanteTypeCode: ['Tipo Causante'], valuationType: ['Tipo Valorización'], chargeBirthDate: ['Fecha Nacimiento'], unitAmount: ['Valor Unitario'], totalAmount: ['Monto Causante'], originPeriod: ['Período Origen'] };
const HEAD_C = ['RUT Trabajador', 'Nombre', 'RUT Empleador', 'N° Cargas', 'Cargas Simples', 'Cargas Duplas', 'Cargas Sin Pago', 'Valor Unitario', 'Monto Mes', 'Monto Retroactivo', 'Monto Total', 'Folio', 'Período Origen', 'Período Pago', 'Movimiento'];
const HEAD_D = ['RUT Trabajador', 'RUT Causante', 'Nombre Causante', 'Tipo Causante', 'Tipo Valorización', 'Fecha Nacimiento', 'Valor Unitario', 'Monto Causante', 'Período Origen'];
const rec = (run: string, valuationType: string, paymentAuthorized = true): RecognitionView => ({ run, status: 'VIGENTE', valuationType, rightFrom: '2025-01-01', rightTo: null, paymentAuthorized });

function ctx(over: Partial<ValidationContext> = {}): ValidationContext {
  return {
    layout: 'CONSOLIDADO', batchPayPeriod: '2026-11', employerRut: EMPLEADOR,
    employeesByRun: new Map([[JOSE, { id: 'e-jose', name: 'José Pérez Soto' }], [ANA, { id: 'e-ana', name: 'Ana Rojas' }], [EX, { id: 'e-ex', name: 'Ex Trabajador' }]]),
    contracts: new Map([['e-jose', [{ from: '2024-01-01', to: null }]], ['e-ana', [{ from: '2025-03-01', to: null }]], ['e-ex', [{ from: '2020-01-01', to: '2026-09-30' }]]]),
    recognitions: new Map([['e-jose', [rec(HIJO1, 'SIMPLE'), rec(HIJO2, 'DUPLO')]]]),
    withFamily: new Set(['e-jose']),
    paidKeys: new Set(), pendingKeys: new Set(), paidOrigins: new Set(), fullMonthLeaves: new Set(), closedPayPeriods: new Set(), ...over,
  };
}
type Row = Array<string | number | null>;
const sheet = (head: string[], rows: Row[]) => readSheet(workbook([{ name: 'Caja', rows: [head, ...rows] }])).rows;
const C = (o: Partial<Record<'run' | 'name' | 'emp' | 'n' | 's' | 'd' | 'np' | 'unit' | 'mes' | 'retro' | 'total' | 'folio' | 'origin' | 'pay' | 'mov', string | number | null>>): Row =>
  [o.run ?? null, o.name ?? null, o.emp ?? null, o.n ?? null, o.s ?? null, o.d ?? null, o.np ?? null, o.unit ?? null, o.mes ?? null, o.retro ?? null, o.total ?? null, o.folio ?? null, o.origin ?? null, o.pay ?? null, o.mov ?? null];
const recs = (rows: Row[], c = ctx()) => validateRecords(mapRows(sheet(c.layout === 'DETALLE' ? HEAD_D : HEAD_C, rows), 1, c.layout === 'DETALLE' ? DETALLE : CONSOLIDADO).records, c);
const codes = (r: { issues: Array<{ code: string }> }) => r.issues.map((i) => i.code);

describe('Lectura del Excel y plantillas configurables (modelo normalizado)', () => {
  it('lee un .xlsx y ubica columnas sin distinguir tildes ni mayúsculas', () => {
    const rows = sheet(['rut trabajador', 'NOMBRE', 'n° cargas', 'monto total', 'periodo origen'], [[JOSE, 'José Pérez', 2, 44000, '2026-11']]);
    expect(rows[1]).toEqual([JOSE, 'José Pérez', 2, 44000, '2026-11']);
    const { records, missing } = mapRows(rows, 1, CONSOLIDADO);
    expect(missing).toEqual([]);
    expect(records[0]).toMatchObject({ employeeRun: JOSE, chargesCount: 2, totalAmount: 44000, originPeriod: '2026-11' });
  });
  it('faltan RUN y montos: se informa (sin inventar datos); basta un monto (mes, retroactivo o total)', () => {
    expect(mapRows(sheet(['Nombre'], [['x']]), 1, CONSOLIDADO).missing).toEqual(['employeeRun', 'totalAmount']);
    expect(mapRows(sheet(['RUT Trabajador', 'Monto Mes'], [[JOSE, 1]]), 1, CONSOLIDADO).missing).toEqual([]);
  });
  it('períodos AAAAMM, MM/AAAA y montos en texto chileno; fechas del causante', () => {
    const { records } = mapRows(sheet(HEAD_C, [C({ run: JOSE, n: 1, unit: '$ 22.000', total: '$ 22.000', origin: '11/2026', pay: 202611 })]), 1, CONSOLIDADO);
    expect(records[0]).toMatchObject({ unitAmount: 22000, totalAmount: 22000, originPeriod: '2026-11', payPeriod: '2026-11', movementType: 'NORMAL' });
    const d = mapRows(sheet(HEAD_D, [[JOSE, HIJO1, 'Hijo', 'HI', 'Duplo', '15-03-2015', 11000, 22000, '2026-11']]), 1, DETALLE).records[0];
    expect(d).toMatchObject({ chargeBirthDate: '2015-03-15', valuationType: 'DUPLO', causanteTypeCode: 'HI' });
  });
});

describe('Instancia temporal de validación (clasificación)', () => {
  it('válido: 2 simples + 1 dupla con 1 carga sin pago; mes = total', () => {
    const [r] = recs([C({ run: JOSE, name: 'José Pérez', emp: EMPLEADOR, n: 3, s: 2, d: 1, np: 1, unit: 11000, total: 44000, folio: 'F-1', origin: '2026-11' })], ctx({ recognitions: new Map([['e-jose', [rec(rut(20000001), 'SIMPLE'), rec(rut(20000002), 'SIMPLE'), rec(rut(20000003), 'DUPLO')]]]) }));
    expect(r).toMatchObject({ classification: 'VALIDO', chargesCount: 3, monthAmount: 44000, retroAmount: 0, chargesWithoutPay: 1 });
  });
  it('RUN con DV inválido e inexistente: RECHAZADOS; RUT del empleador distinto: RECHAZADO', () => {
    const [bad, none, emp] = recs([C({ run: '12345678-0', n: 1, total: 11000 }), C({ run: rut(11111111), n: 1, total: 11000 }), C({ run: ANA, emp: rut(77000111), n: 1, total: 11000 })]);
    expect(bad.classification).toBe('RECHAZADO'); expect(codes(bad)).toContain('RUN_INVALIDO');
    expect(codes(none)).toContain('COLABORADOR_INEXISTENTE');
    expect(codes(emp)).toContain('EMPLEADOR_DISTINTO');
  });
  it('mes + retroactivo distinto del total: RECHAZADO; separados correctamente cuando cuadran', () => {
    const [bad, ok] = recs([C({ run: ANA, mes: 11000, retro: 5000, total: 20000, origin: '2026-10' }), C({ run: ANA, mes: 11000, retro: 11000, total: 22000, origin: '2026-10', folio: 'R-2' })]);
    expect(codes(bad)).toContain('MONTO_INCONSISTENTE');
    expect(ok).toMatchObject({ monthAmount: 11000, retroAmount: 11000, retroHasBreakdown: true });
  });
  it('retroactivo con período de origen: se separa como retroactivo; ya pagado ese origen: OBSERVADO', () => {
    const [r] = recs([C({ run: ANA, total: 22000, origin: '2026-09' })]);
    expect(r).toMatchObject({ movementType: 'RETROACTIVO', monthAmount: 0, retroAmount: 22000, retroHasBreakdown: true });
    const [dup] = recs([C({ run: ANA, total: 22000, origin: '2026-09' })], ctx({ paidOrigins: new Set(['e-ana|2026-09']) }));
    expect([dup.classification, codes(dup)]).toEqual(['OBSERVADO', expect.arrayContaining(['RETRO_PERIODO_YA_PAGADO'])]);
  });
  it('retroactivo consolidado sin desglose: se conserva el monto oficial y se OBSERVA (no se distribuye)', () => {
    const [r] = recs([C({ run: ANA, mes: 11000, retro: 33000, total: 44000, origin: '2026-11' })]);
    expect(r).toMatchObject({ classification: 'OBSERVADO', monthAmount: 11000, retroAmount: 33000, retroHasBreakdown: false });
    expect(codes(r)).toContain('RETRO_SIN_DESGLOSE');
  });
  it('excolaborador con retroactivo de su período laboral: OBSERVADO con pagador por definir; sin relación: RECHAZADO', () => {
    const [retro, out] = recs([C({ run: EX, n: 1, total: 11000, origin: '2026-08' }), C({ run: EX, n: 1, total: 11000, origin: '2026-10' })]);
    expect(retro).toMatchObject({ classification: 'OBSERVADO', formerEmployee: true });
    expect(retro.issues.find((i) => i.code === 'DESVINCULADO_RETROACTIVO')!.message).toMatch(/defina quién debe pagarlo/);
    expect(codes(out)).toContain('SIN_RELACION_LABORAL');
  });
  it('duplicidad dentro del archivo y respecto de un pago anterior (idempotencia)', () => {
    const row = C({ run: ANA, n: 1, total: 11000, folio: 'F-9' });
    const [a, b] = recs([row, row]);
    expect(codes(b)).toContain('DUPLICADO_ARCHIVO');
    const [again] = recs([row], ctx({ paidKeys: new Set([a.dedupKey!]) }));
    expect([again.classification, codes(again)]).toEqual(['RECHAZADO', expect.arrayContaining(['DUPLICADO_PAGO_PREVIO'])]);
  });
  it('monto unitario inconsistente y cargas por tipo que no suman: RECHAZADOS', () => {
    const [m, c] = recs([C({ run: ANA, n: 2, unit: 11000, total: 30000 }), C({ run: ANA, n: 3, s: 1, d: 1, total: 33000 })]);
    expect(codes(m)).toContain('MONTO_INCONSISTENTE');
    expect(codes(c)).toContain('CANTIDAD_INCONSISTENTE');
  });
  it('cantidad distinta a las cargas con pago autorizado en GPR y licencia médica del mes: OBSERVADOS', () => {
    const [r] = recs([C({ run: JOSE, n: 3, total: 33000 })], ctx({ fullMonthLeaves: new Set(['e-jose|2026-11']) }));
    expect(codes(r)).toEqual(expect.arrayContaining(['CANTIDAD_DIFIERE_GRUPO_FAMILIAR', 'LICENCIA_MEDICA_PERIODO']));
  });
  it('detalle por causante: no registrado, sin pago autorizado, duplo = 2 × unitario, valorización distinta', () => {
    const c = ctx({ layout: 'DETALLE', recognitions: new Map([['e-jose', [rec(HIJO1, 'SIMPLE'), rec(HIJO2, 'DUPLO'), rec(rut(26111222), 'SIMPLE', false)]]]) });
    const rs = recs([[JOSE, HIJO1, 'Hijo 1', 'HI', 'Simple', null, 11000, 11000, '2026-11'], [JOSE, HIJO2, 'Hijo 2', 'HI', 'Duplo', null, 11000, 22000, '2026-11'], [JOSE, rut(26000111), 'Otro', 'HI', 'Simple', null, 11000, 11000, '2026-11'], [JOSE, rut(26111222), 'Sin pago', 'HI', 'Simple', null, 11000, 11000, '2026-11'], [JOSE, HIJO1, 'Hijo 1', 'HI', 'Duplo', null, 11000, 11000, '2026-10']], c);
    expect(rs.map((r) => r.classification)).toEqual(['VALIDO', 'VALIDO', 'OBSERVADO', 'OBSERVADO', 'RECHAZADO']);
    expect(codes(rs[2])).toContain('CARGA_NO_REGISTRADA');
    expect(codes(rs[3])).toContain('CARGA_SIN_PAGO_AUTORIZADO');
    expect(codes(rs[4])).toEqual(expect.arrayContaining(['MONTO_INCONSISTENTE', 'TIPO_CARGA_DIFIERE']));
  });
  it('desglose del pago: solo lo informado (sin inventar tipos ni causantes)', () => {
    expect(paymentBreakdown({ layout: 'CONSOLIDADO', valuationType: null, chargesCount: 3, chargesSimple: null, chargesDouble: null, chargesMaternal: null, chargesWithoutPay: 1 })).toEqual({ chargesCount: 3, chargesSimple: 0, chargesDouble: 0, chargesMaternal: 0, chargesUnknown: 3, chargesWithoutPay: 1, classification: null });
    expect(paymentBreakdown({ layout: 'DETALLE', valuationType: 'DUPLO', causanteTypeCode: 'HI', chargesCount: 1, chargesSimple: null, chargesDouble: null, chargesMaternal: null })).toMatchObject({ chargesDouble: 1, chargesUnknown: 0, classification: { HI: 1 } });
  });
});

describe('Cálculo GPR pasivo (control)', () => {
  const TRAMOS = { A: { limit: 600000, amount: 22000 }, B: { limit: 900000, amount: 13500 }, C: { limit: 1400000, amount: 4300 } }; // HIPOTÉTICOS
  const r = (valuationType: string, status = 'VIGENTE', paymentAuthorized = true, from = '2025-01-01') => ({ status, valuationType, rightFrom: from, rightTo: null, paymentAuthorized });
  it('tramo calculado B: 2 simples + 1 duplo = 4 unidades; tramo ACREDITADO prevalece sobre el calculado', () => {
    expect(passiveCalculation({ period: '2026-11', recognitions: [r('SIMPLE'), r('SIMPLE'), r('DUPLO')], income: { average: 750000, months: 6 }, tramos: TRAMOS })).toMatchObject({ status: 'DETERMINADO', tramo: 'B', tramoSource: 'CALCULADO', amount: 54000 });
    expect(passiveCalculation({ period: '2026-11', recognitions: [r('SIMPLE')], income: { average: 750000, months: 2 }, tramoCondition: { tramo: 'A', averageIncome: 580000 }, tramos: TRAMOS })).toMatchObject({ status: 'DETERMINADO', tramo: 'A', tramoSource: 'ACREDITADO', amount: 22000 });
  });
  it('sin pago autorizado o en trámite no hay derecho; sin tramos: NO DETERMINABLE; parcial: ESTIMADO', () => {
    expect(passiveCalculation({ period: '2026-11', recognitions: [r('SIMPLE', 'VIGENTE', false), r('SIMPLE', 'EN_TRAMITE')], income: { average: 500000, months: 6 }, tramos: TRAMOS })).toMatchObject({ status: 'SIN_CARGAS_RECONOCIDAS', amount: 0 });
    expect(passiveCalculation({ period: '2026-11', recognitions: [r('SIMPLE')], income: { average: 500000, months: 6 }, tramos: null })).toMatchObject({ status: 'NO_DETERMINABLE', amount: null });
    expect(passiveCalculation({ period: '2026-11', recognitions: [r('SIMPLE', 'VIGENTE', true, '2026-11-15')], income: { average: 500000, months: 4 }, tramos: TRAMOS })).toMatchObject({ status: 'ESTIMADO', tramo: 'A' });
  });
  it('semestre de referencia: enero–junio rige de julio a junio siguiente', () => {
    expect(referenceSemester('2026-11')[0]).toBe('2026-01');
    expect(referenceSemester('2027-03')[0]).toBe('2026-01');
  });
});

describe('Cabecera de la liquidación: cargas que generan pago, clasificación y tipo', () => {
  const p = (c: number | null, s: number, d: number, mt = 0, u = 0, classification: Record<string, number> | null = null) => ({ chargesCount: c, chargesSimple: s, chargesDouble: d, chargesMaternal: mt, chargesUnknown: u, amount: 1000, classification });
  it('una carga, varias, tipos distintos y clasificación por causante cuando la entidad la informa', () => {
    expect(chargesText(chargesSummary([p(1, 1, 0)]))).toMatchObject({ count: '1', type: '1 simple', classification: 'No informada por la entidad' });
    expect(chargesText(chargesSummary([p(3, 2, 1)]))).toMatchObject({ count: '3', type: '2 simples / 1 doble' });
    expect(chargesText(chargesSummary([p(1, 1, 0, 0, 0, { HI: 1 }), p(1, 0, 1, 0, 0, { HI: 1 }), p(1, 1, 0, 0, 0, { CO: 1 })]))).toEqual({ count: '3', type: '2 simples / 1 doble', classification: '2 hijos/as / 1 cónyuge/conviviente' });
  });
  it('sin beneficio del mes: indicación clara; consolidado sin desglose por causante: no se inventa', () => {
    expect(chargesText(null)).toEqual({ count: 'Sin asignación familiar pagada en el período', type: '—', classification: '—' });
    expect(chargesText(chargesSummary([p(null, 0, 0)]))).toMatchObject({ count: 'No informado por la entidad', type: 'No informado por la entidad' });
    expect(chargesText(chargesSummary([p(2, 0, 0, 0, 2), p(1, 1, 0, 0, 0, { HI: 1 })]))).toMatchObject({ type: '1 simple / 2 sin tipo informado', classification: 'No informada por la entidad' });
  });
});

// ---------------------------------------------------------------------------
// Motor: lee la Clase AFA (pagos aprobados integrados); mes y retroactivo separados.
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
const reading = (kind: string, value: unknown, recordId = 'r') => ({ itemCode: '', value: { kind, value }, validFrom: '2026-11-01', validTo: '2026-11-30', recordId, recordedAt: new Date(), origin: 'CONTRACT', sourceTable: null, sourceId: null, sourceEventId: null });
/** Registros de la Clase AFA de un pago (como los integra el planificador). */
const afa = (id: string, o: { mes: number; retro?: number; cargas?: number | null; tipos?: string; clas?: Record<string, number>; origen?: string }) => ({
  'AFA.PAGO_MES': { ...reading('numeric', String(o.mes), `${id}-m`), instanceKey: id }, 'AFA.PAGO_RETRO': { ...reading('numeric', String(o.retro ?? 0), `${id}-r`), instanceKey: id },
  ...(o.cargas === null ? {} : { 'AFA.PAGO_CARGAS': { ...reading('numeric', String(o.cargas ?? 0), `${id}-c`), instanceKey: id } }),
  'AFA.PAGO_TIPOS': { ...reading('text', o.tipos ?? '0|0|0|0', `${id}-t`), instanceKey: id },
  ...(o.clas ? { 'AFA.PAGO_CLASIFICACION': { ...reading('text', JSON.stringify(o.clas), `${id}-k`), instanceKey: id } } : {}),
  'AFA.PAGO_ORIGEN': { ...reading('text', o.origen ?? '2026-11|NORMAL|CCAF|Caja X|F-1|lote-1', `${id}-o`), instanceKey: id },
});

async function calc(payments: Array<ReturnType<typeof afa>>) {
  const prisma = {
    contractType: { findUnique: async () => ({ code: 'INDEFINIDO' }) }, healthInstitution: { findUnique: async () => ({ type: 'FONASA' }) },
    legalParameter: { findFirst: async () => ({ numericValue: D('3.5') }) }, calculationProcedureVersion: { findFirst: async () => null, findUnique: async () => null },
    payrollFormula: { findMany: async () => [] }, payrollSequencePlan: { findFirst: async () => null }, payrollConcept: { findUnique: async () => null }, payrollAccumulator: { findMany: async () => [] },
  };
  const asked: string[] = [];
  const reader = {
    payrollInputs: async () => [], pensionSavings: async () => [],
    instances: async (code: string, subject: { employeeId?: string }) => { asked.push(`${code}:${subject.employeeId}`); return payments.flatMap((p) => (p as Record<string, unknown>)[code] ? [(p as Record<string, unknown>)[code]] : []); },
    segments: async (item: string) => (item === 'CTR.SUELDO_BASE' ? [reading('numeric', '1000000')] : []),
  };
  const svc = new PayrollEngineService(prisma as never, reader as never, legal as never, { resolve: async () => ({ regime: 'CODIGO_TRABAJO', implemented: true }) } as never);
  const ctx: CalcContext = {
    process: { id: 'p', legalEntityId: 'le', laborRegimeId: 'ct', type: 'REGULAR' }, laborRegime: { code: 'CODIGO_TRABAJO', engineRegime: 'CODIGO_TRABAJO' },
    period: { payrollPeriodId: 'nov', year: 2026, month: 11, start: '2026-11-01', end: '2026-11-30' }, employeeId: 'e-jose',
    contracts: [{ contractId: 'k', from: '2026-11-01', to: '2026-11-30', values: { 'CTR.SUELDO_BASE': reading('numeric', '1000000'), 'CTR.CALIDAD': reading('ref', 'ind'), 'CTR.FECHA_INICIO': reading('date', '2024-01-01') } as never }],
    employee: { 'PRE.AFP': reading('ref', 'afp'), 'SAL.INSTITUCION': reading('ref', 'fonasa') } as never, asOf: new Date(),
  };
  const out = await svc.calculate(ctx);
  if (out.kind !== 'CALCULATED') throw new Error(out.kind);
  return { o: out as Extract<Outcome, { kind: 'CALCULATED' }>, asked };
}

describe('Integración con remuneraciones (Clase de Datos AFA → motor CT)', () => {
  it('mes y retroactivo como haberes separados, no imponibles ni tributables; el líquido sube exactamente el total', async () => {
    const base = (await calc([])).o;
    const { o, asked } = await calc([afa('pay-1', { mes: 44000, retro: 22000, cargas: 3, tipos: '2|1|0|0', origen: '2026-09|RETROACTIVO|CCAF|Caja X|F-1|lote-1' })]);
    expect(asked).toContain('AFA.PAGO_MES:e-jose');
    const mes = o.lines.find((l) => l.conceptCode === 'ASIGNACION_FAMILIAR')!, retro = o.lines.find((l) => l.conceptCode === 'ASIGNACION_FAMILIAR_RETROACTIVA')!;
    expect([mes.amount.toString(), retro.amount.toString(), retro.origin, mes.dataItemCode]).toEqual(['44000', '22000', 'RETROACTIVE', 'AFA.PAGO_MES']);
    for (const l of [mes, retro]) expect(l).toMatchObject({ sourceRecordId: 'pay-1', pensionable: false, incomeTaxable: false, healthTaxable: false, unemploymentTaxable: false });
    expect(mes.dataRecordIds).toEqual(expect.arrayContaining(['pay-1-m', 'pay-1-o']));
    const amt = (x: typeof o, c: string) => x.lines.find((l) => l.conceptCode === c)?.amount.toString();
    for (const c of ['AFP', 'SALUD', 'AFC', 'IMPUESTO_UNICO', 'SIS_EMPLEADOR']) expect(amt(o, c)).toBe(amt(base, c));
    expect(o.totals!.netAmount.minus(base.totals!.netAmount).toString()).toBe('66000');
    expect(familyChargesOf(o.trace)).toEqual({ count: 3, simple: 2, double: 1, maternal: 0, unknown: 0, paidAmount: 44000, classification: null });
  });
  it('solo retroactivo: haber retroactivo; la cabecera no cuenta cargas del mes', async () => {
    const { o } = await calc([afa('pay-2', { mes: 0, retro: 11000, cargas: 1, tipos: '1|0|0|0' })]);
    expect(o.lines.map((l) => l.conceptCode)).toContain('ASIGNACION_FAMILIAR_RETROACTIVA');
    expect(o.lines.some((l) => l.conceptCode === 'ASIGNACION_FAMILIAR')).toBe(false);
    expect(chargesText(familyChargesOf(o.trace)).count).toBe('Sin asignación familiar pagada en el período');
  });
  it('sin registros AFA no hay haber (el cálculo pasivo nunca genera pago); clasificación por causante en la cabecera', async () => {
    const { o } = await calc([]);
    expect(o.lines.some((l) => l.conceptCode.startsWith('ASIGNACION_FAMILIAR'))).toBe(false);
    const { o: o2 } = await calc([afa('pay-3', { mes: 22000, cargas: 2, tipos: '2|0|0|0', clas: { HI: 1, CO: 1 } })]);
    expect(chargesText(familyChargesOf(o2.trace))).toEqual({ count: '2', type: '2 simples', classification: '1 hijo/a / 1 cónyuge/conviviente' });
  });
});

// ---------------------------------------------------------------------------
// ASF-03: tramos oficiales SUSESO 2026, períodos 202602/202603, causantes SIAGF y retroactivos.
// Valores oficiales: https://www.suseso.gob.cl/606/w3-article-498133.html (Ley 21.830, desde 01-05-2026).
// ---------------------------------------------------------------------------
describe('ASF-03 — tramos oficiales 2026 (cálculo pasivo de control)', () => {
  const T2026 = { A: { limit: 649039, amount: 22601 }, B: { limit: 947990, amount: 13870 }, C: { limit: 1478539, amount: 4382 } };
  const rec = (valuationType: string) => ({ status: 'VIGENTE', valuationType, rightFrom: '2025-01-01', rightTo: null, paymentAuthorized: true });
  const at = (income: number, vals = ['SIMPLE']) => passiveCalculation({ period: '2026-11', recognitions: vals.map(rec), income: { average: income, months: 6 }, tramos: T2026 });
  it('límites exactos: A hasta $649.039; B desde $649.040; C desde $947.991; D desde $1.478.540 ($0)', () => {
    expect([at(649039), at(649040), at(947990), at(947991), at(1478539), at(1478540)].map((r) => [r.tramo, r.amount])).toEqual([['A', 22601], ['B', 13870], ['B', 13870], ['C', 4382], ['C', 4382], ['D', 0]]);
  });
  it('duplo = 2 × simple en cada tramo ($45.202 / $27.740 / $8.764)', () => {
    expect([at(500000, ['DUPLO']), at(800000, ['DUPLO']), at(1000000, ['DUPLO'])].map((r) => r.amount)).toEqual([45202, 27740, 8764]);
    expect(at(500000, ['SIMPLE', 'SIMPLE', 'DUPLO']).amount).toBe(22601 * 4);
  });
  it('carga sin pago autorizado no genera derecho; acreditación faltante deja el resultado ESTIMADO', () => {
    expect(passiveCalculation({ period: '2026-11', recognitions: [{ ...rec('SIMPLE'), paymentAuthorized: false }], income: { average: 500000, months: 6 }, tramos: T2026 }).status).toBe('SIN_CARGAS_RECONOCIDAS');
    expect(passiveCalculation({ period: '2026-11', recognitions: [{ ...rec('SIMPLE'), missingAccreditation: 'ESTUDIANTE' }], income: { average: 500000, months: 6 }, tramos: T2026 })).toMatchObject({ status: 'ESTIMADO', amount: 22601 });
  });
  it('identificación SUSESO y semestre de ingresos: 202602 (may–jun 2026) usa ene–jun 2025; 202603 (jul 2026) usa ene–jun 2026', () => {
    const periods = [
      { code: '202601', validFrom: '2026-01-01', validTo: '2026-04-30', attributes: { semester: ['2025-01', '2025-06'] as [string, string] } },
      { code: '202602', validFrom: '2026-05-01', validTo: '2026-06-30', attributes: { semester: ['2025-01', '2025-06'] as [string, string] } },
      { code: '202603', validFrom: '2026-07-01', validTo: null, attributes: { semester: ['2026-01', '2026-06'] as [string, string] } },
    ];
    expect(tramoPeriodFor('2026-05', periods)).toEqual({ code: '202602', semester: ['2025-01', '2025-02', '2025-03', '2025-04', '2025-05', '2025-06'] });
    expect(tramoPeriodFor('2026-11', periods).code).toBe('202603');
    expect(tramoPeriodFor('2026-11', periods).semester[0]).toBe('2026-01');
    expect(tramoPeriodFor('2020-03', periods)).toMatchObject({ code: null });
  });
});

describe('ASF-03 — causantes SIAGF (parentesco ≠ condición legal de causante)', () => {
  const r = (code: string, attributes: CausanteRule['attributes'], validFrom = '1900-01-01', validTo: string | null = null): CausanteRule => ({ code, name: code, validFrom, validTo, attributes });
  const base = { valuationType: 'SIMPLE', benefitType: 'ASIGNACION_FAMILIAR', rightFrom: '2026-03-01', birthDate: null };
  it('el conviviente civil no usa el código de cónyuge; el hijo del otro conviviente sí es causante (código 29)', () => {
    expect(causanteError({ ...base, relationshipCode: 'CONV_CIVIL', causanteTypeCode: '12' }, r('12', { relationships: ['CONYUGE'] }))).toMatch(/no corresponde al parentesco CONV_CIVIL/);
    expect(causanteError({ ...base, relationshipCode: 'HIJO_CONV', causanteTypeCode: '29' }, r('29', { relationships: ['HIJO_CONV'], valuation: 'SIMPLE', maxAge: 18 }))).toBeNull();
  });
  it('códigos históricos incompatibles: cónyuge 01/03 solo hasta el 09-03-2022; desde el 10-03-2022 se usa 12', () => {
    expect(causanteError({ ...base, relationshipCode: 'CONYUGE', causanteTypeCode: '01' }, r('01', { relationships: ['CONYUGE'] }, '1900-01-01', '2022-03-09'))).toMatch(/histórico/);
    expect(causanteError({ ...base, relationshipCode: 'CONYUGE', causanteTypeCode: '12' }, r('12', { relationships: ['CONYUGE'] }, '2022-03-10'))).toBeNull();
  });
  it('parentesco, valorización y edad deben corresponder al código', () => {
    expect(causanteError({ ...base, relationshipCode: 'NIETO', causanteTypeCode: '04' }, r('04', { relationships: ['HIJO', 'HIJASTRO'] }))).toMatch(/no corresponde al parentesco/);
    expect(causanteError({ ...base, relationshipCode: 'HIJO', causanteTypeCode: '05' }, r('05', { relationships: ['HIJO'], valuation: 'DUPLO' }))).toMatch(/se valoriza como DUPLO/);
    expect(causanteError({ ...base, relationshipCode: 'HIJO', causanteTypeCode: '04', birthDate: '2005-01-01' }, r('04', { relationships: ['HIJO'], valuation: 'SIMPLE', maxAge: 18 }))).toMatch(/más de 18 años/);
    expect(causanteError({ ...base, relationshipCode: 'HIJO', causanteTypeCode: '99' }, null)).toMatch(/no existe/);
  });
});

describe('ASF-03 — retroactivos y extrabajadores', () => {
  it('pago anterior del mismo período: OBSERVADO para conciliar (diferencia legítima), no rechazado; idéntico sí se rechaza', () => {
    const [d] = recs([C({ run: ANA, total: 5000, origin: '2026-09', folio: 'REG-1', mov: 'Regularización' })], ctx({ paidOrigins: new Set(['e-ana|2026-09']) }));
    expect(d.classification).toBe('OBSERVADO');
    expect(codes(d)).toContain('RETRO_PERIODO_YA_PAGADO');
    const [same] = recs([C({ run: ANA, total: 5000, origin: '2026-09', folio: 'REG-1', mov: 'Regularización' })], ctx({ paidKeys: new Set([d.dedupKey!]) }));
    expect(same.classification).toBe('RECHAZADO');
  });
  it('retroactivo de más de 5 años: OBSERVADO (no se adeudan asignaciones devengadas antes de 5 años)', () => {
    const c = ctx({ contracts: new Map([['e-ana', [{ from: '2015-01-01', to: null }]]]) });
    const [old] = recs([C({ run: ANA, total: 11000, origin: '2021-09', folio: 'R-OLD' })], c);
    expect(codes(old)).toContain('RETRO_MAS_5_ANIOS');
    const [ok] = recs([C({ run: ANA, total: 11000, origin: '2021-12', folio: 'R-OK' })], c);
    expect(codes(ok)).not.toContain('RETRO_MAS_5_ANIOS');
  });
});

describe('Permisos: Grupo Familiar y Asignación Familiar pertenecen a Gestión de Personas', () => {
  it('consulta con people.view, registro con people.manage', () => {
    expect(equivalentPermissions('family-group', 'GET', ['ADMIN', 'RRHH'] as never)).toEqual([['people.view']]);
    expect(equivalentPermissions('family-group', 'POST', ['ADMIN', 'RRHH'] as never)).toEqual([['people.manage']]);
    expect(equivalentPermissions('family-allowance', 'POST', ['ADMIN', 'RRHH'] as never)).toEqual([['people.manage']]);
  });
});

describe('ASF-04 — fuente de pago por empleador y período', () => {
  it('modalidad desde la afiliación CCAF vigente; sin registro = SIN_CONFIGURAR (nunca IPS por omisión)', () => {
    expect(modeFromAffiliation({ status: 'AFILIADA' })).toBe('CCAF');
    expect(modeFromAffiliation({ status: 'SIN_AFILIACION' })).toBe('IPS_DIRECTO');
    expect(modeFromAffiliation(null)).toBe('SIN_CONFIGURAR');
  });
  it('CCAF: solo la nómina oficial importada paga; el cálculo GPR es pasivo', () => {
    expect(paymentSourceError({ mode: 'CCAF', path: 'IMPORTACION', movementType: 'NORMAL' })).toBeNull();
    expect(paymentSourceError({ mode: 'CCAF', path: 'IMPORTACION', movementType: 'RETROACTIVO' })).toBeNull();
    expect(paymentSourceError({ mode: 'CCAF', path: 'CALCULO_GPR', movementType: 'NORMAL' })).toMatch(/solo de control/);
  });
  it('IPS: el monto mensual lo determina GPR; la importación normal no paga', () => {
    expect(paymentSourceError({ mode: 'IPS_DIRECTO', path: 'CALCULO_GPR', movementType: 'NORMAL' })).toBeNull();
    expect(paymentSourceError({ mode: 'IPS_DIRECTO', path: 'IMPORTACION', movementType: 'NORMAL' })).toMatch(/lo determina GPR/);
    expect(paymentSourceError({ mode: 'IPS_DIRECTO', path: 'IMPORTACION', movementType: 'NORMAL', authorizationRef: 'RES-1' })).toMatch(/regularización con respaldo/);
    expect(paymentSourceError({ mode: 'IPS_DIRECTO', path: 'IMPORTACION', movementType: 'RETROACTIVO' })).toMatch(/respaldo oficial/);
    expect(paymentSourceError({ mode: 'IPS_DIRECTO', path: 'IMPORTACION', movementType: 'RETROACTIVO', authorizationRef: 'RES IPS 12' })).toBeNull();
  });
  it('regularizaciones: respaldo oficial obligatorio en ambas modalidades', () => {
    for (const mode of ['CCAF', 'IPS_DIRECTO'] as const) {
      expect(paymentSourceError({ mode, path: 'IMPORTACION', movementType: 'REGULARIZACION' })).toMatch(/respaldo oficial/);
      expect(paymentSourceError({ mode, path: 'IMPORTACION', movementType: 'REGULARIZACION', authorizationRef: 'Res. 2026-1' })).toBeNull();
    }
  });
  it('sin configuración no paga ninguna fuente', () => {
    expect(paymentSourceError({ mode: 'SIN_CONFIGURAR', path: 'IMPORTACION', movementType: 'NORMAL' })).toMatch(/no se paga por ninguna fuente/);
    expect(paymentSourceError({ mode: 'SIN_CONFIGURAR', path: 'CALCULO_GPR', movementType: 'NORMAL' })).toMatch(/no se paga por ninguna fuente/);
  });
  it('dos fuentes no pagan el mismo mes; la determinación directa es única; retro/regularización no chocan', () => {
    const ccaf = [{ source: 'CCAF', movementType: 'NORMAL', status: 'APROBADO' }];
    expect(sourceConflict(ccaf, { source: 'IPS_DIRECTO', movementType: 'NORMAL' })).toMatch(/dos fuentes/);
    expect(sourceConflict([{ source: 'IPS_DIRECTO', movementType: 'NORMAL', status: 'APROBADO' }], { source: 'CCAF', movementType: 'NORMAL' })).toMatch(/dos fuentes/);
    expect(sourceConflict([{ source: 'IPS_DIRECTO', movementType: 'NORMAL', status: 'APROBADO' }], { source: 'IPS_DIRECTO', movementType: 'NORMAL' })).toMatch(/anúlela/);
    expect(sourceConflict(ccaf, { source: 'CCAF', movementType: 'NORMAL' })).toBeNull();
    expect(sourceConflict([{ source: 'CCAF', movementType: 'NORMAL', status: 'ANULADO' }], { source: 'IPS_DIRECTO', movementType: 'NORMAL' })).toBeNull();
    expect(sourceConflict(ccaf, { source: 'REGULARIZACION', movementType: 'REGULARIZACION' })).toBeNull();
  });
});

describe('ASF-04 — cónyuge y conviviente civil (Circular SUSESO 3882)', () => {
  const r = (code: string, attributes: CausanteRule['attributes'], validFrom = '1900-01-01', validTo: string | null = null): CausanteRule => ({ code, name: code, validFrom, validTo, attributes });
  const c15 = r('15', { relationships: ['CONV_CIVIL'], valuation: 'SIMPLE', valuations: ['SIMPLE', 'DUPLO', 'MATERNAL'], benefit: 'ASIGNACION_FAMILIAR', benefitByValuation: { MATERNAL: 'ASIGNACION_MATERNAL' }, requires: 'AUC_VIGENTE', requiresByValuation: { DUPLO: 'INVALIDEZ', MATERNAL: 'EMBARAZO' } }, '2025-10-01');
  const base = { relationshipCode: 'CONV_CIVIL', causanteTypeCode: '15', valuationType: 'SIMPLE', benefitType: 'ASIGNACION_FAMILIAR', rightFrom: '2025-10-01', birthDate: null };
  it('conviviente civil: código 15 desde el 01-10-2025, nunca antes', () => {
    expect(causanteError(base, c15)).toBeNull();
    expect(causanteError({ ...base, rightFrom: '2025-09-30' }, c15)).toMatch(/Circular SUSESO 3882/);
    expect(causanteError({ ...base, relationshipCode: 'CONYUGE' }, c15)).toMatch(/no corresponde al parentesco/);
  });
  it('conviviente: duplo exige invalidez, maternal exige embarazo y beneficio maternal; siempre AUC vigente', () => {
    expect(causanteError({ ...base, valuationType: 'DUPLO' }, c15)).toBeNull();
    expect(causanteError({ ...base, valuationType: 'MATERNAL' }, c15)).toMatch(/ASIGNACION_MATERNAL/);
    expect(causanteError({ ...base, valuationType: 'MATERNAL', benefitType: 'ASIGNACION_MATERNAL' }, c15)).toBeNull();
    expect(requiredAccreditations(c15.attributes, 'SIMPLE')).toEqual(['AUC_VIGENTE']);
    expect(requiredAccreditations(c15.attributes, 'DUPLO')).toEqual(['AUC_VIGENTE', 'INVALIDEZ']);
  });
  it('cónyuge: 12 vigente desde 10-03-2022; 01/03 históricos; 02 inválido duplo; 22 embarazada maternal', () => {
    const b = { relationshipCode: 'CONYUGE', valuationType: 'SIMPLE', benefitType: 'ASIGNACION_FAMILIAR', rightFrom: '2026-01-01', birthDate: null };
    expect(causanteError({ ...b, causanteTypeCode: '12' }, r('12', { relationships: ['CONYUGE'], valuation: 'SIMPLE' }, '2022-03-10'))).toBeNull();
    expect(causanteError({ ...b, causanteTypeCode: '03' }, r('03', { relationships: ['CONYUGE'] }, '1900-01-01', '2022-03-09'))).toMatch(/histórico/);
    expect(causanteError({ ...b, causanteTypeCode: '02' }, r('02', { relationships: ['CONYUGE'], valuation: 'DUPLO', requires: 'INVALIDEZ' }))).toMatch(/DUPLO/);
    expect(causanteError({ ...b, causanteTypeCode: '22', valuationType: 'MATERNAL' }, r('22', { relationships: ['CONYUGE'], valuation: 'MATERNAL', benefit: 'ASIGNACION_MATERNAL' }))).toMatch(/ASIGNACION_MATERNAL/);
  });
  it('pasivo cónyuge tramo A 2026: $22.601 simple; sin autorización de pago no hay derecho', () => {
    const tramos = { A: { limit: 649039, amount: 22601 }, B: { limit: 947990, amount: 13870 }, C: { limit: 1478539, amount: 4382 } };
    const rec = { status: 'VIGENTE', valuationType: 'SIMPLE', rightFrom: '2026-01-01', rightTo: null, paymentAuthorized: true };
    expect(passiveCalculation({ period: '2026-11', recognitions: [rec], tramoCondition: null, income: { average: 600000, months: 6 }, tramos })).toMatchObject({ status: 'DETERMINADO', tramo: 'A', amount: 22601 });
    expect(passiveCalculation({ period: '2026-11', recognitions: [{ ...rec, paymentAuthorized: false }], tramoCondition: null, income: { average: 600000, months: 6 }, tramos })).toMatchObject({ status: 'SIN_CARGAS_RECONOCIDAS', amount: 0 });
    expect(passiveCalculation({ period: '2026-11', recognitions: [{ ...rec, missingAccreditation: 'AUC_VIGENTE' }], tramoCondition: null, income: { average: 600000, months: 6 }, tramos }).status).toBe('ESTIMADO');
  });
});
