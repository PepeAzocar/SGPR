/**
 * Splitter — motor completo (ruta CT) con antecedentes en memoria y los parámetros oficiales
 * de octubre 2026 aprobados en B2 (los mismos de ct-reference.spec.ts). Cada valor esperado
 * está derivado a mano en el comentario del caso. Mutual extraordinaria, SANNA y adicional
 * se modelan al 0 % solo aquí.
 */
import { vi } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import { LegalParameterResolutionError } from '../legal-parameters/legal-parameter-resolver.service.js';
import type { DataReading } from '../payroll-data/data-class-reader.service.js';
import type { CalcContext, Outcome } from '../payroll-run/calculation-types.js';
import { PayrollFormulasService } from '../payroll-formulas/payroll-formulas.service.js';
import { PayrollEngineService } from './payroll-engine.service.js';

const D = (v: string | number) => new Prisma.Decimal(v);
const OFFICIAL: Record<string, string> = {
  UF: '41247.63', UTM: '72151', IMM_GENERAL: '553553', TOPE_IMPONIBLE_AFP_SALUD_UF: '90', TOPE_IMPONIBLE_AFC_UF: '135.2',
  AFP_COTIZACION_OBLIGATORIA_PCT: '10', AFP_COMISION_PCT: '0.58', SALUD_COTIZACION_PCT: '7', AFC_TRABAJADOR_INDEFINIDO_PCT: '0.6', AFC_EMPLEADOR_INDEFINIDO_PCT: '2.4',
  GRATIF_ART50_PCT: '25', GRATIF_ART50_TOPE_IMM: '4.75', SIS_TASA_PCT: '1.78', APORTE_EMPLEADOR_21735_CCI_PCT: '0.1', APORTE_EMPLEADOR_21735_CEV_PCT: '0.72',
  APORTE_EMPLEADOR_21735_CRP_PCT: '0.9', MUTUAL_COTIZACION_BASICA_PCT: '0.9', MUTUAL_COTIZACION_EXTRAORDINARIA_PCT: '0', MUTUAL_SANNA_PCT: '0', MUTUAL_COTIZACION_ADICIONAL_PCT: '0',
};
const BRACKETS = [
  ['0', '13.5', '0', '0'], ['13.5', '30', '0.04', '0.54'], ['30', '50', '0.08', '1.74'], ['50', '70', '0.135', '4.49'],
  ['70', '90', '0.23', '11.14'], ['90', '120', '0.304', '17.8'], ['120', '310', '0.35', '23.32'], ['310', null, '0.4', '38.82'],
].map(([f, t, k, r]) => ({ fromUtm: D(f!), toUtm: t === null ? null : D(t), factor: D(k!), deductionUtm: D(r!) }));

let seq = 0;
const reading = (kind: string, value: unknown, validFrom = '2026-01-01', validTo: string | null = null, recordId = `r${++seq}`): DataReading =>
  ({ itemCode: '', value: { kind, value } as never, validFrom, validTo, recordId, recordedAt: new Date(0), origin: 'CONTRACT', sourceTable: null, sourceId: null, sourceEventId: null });

interface Formula { id: string; code: string; expr: string; proportional?: boolean; coverage?: Record<string, unknown>; status?: string; from?: string; to?: string | null; version?: number }
interface Case {
  period?: { year: number; month: number; start: string; end: string };
  contract?: { from: string; to: string };
  salary: Array<[monthly: number, from: string, to: string | null]>;
  costCenter?: Array<[id: string, from: string, to: string | null]>;
  leave?: { from: string; to: string; carencia?: number };
  formulas?: Formula[];
  deductions?: Array<{ amount: number; date: string }>;
}

const OCT = { year: 2026, month: 10, start: '2026-10-01', end: '2026-10-31' };

async function run(c: Case): Promise<Extract<Outcome, { kind: 'CALCULATED' }>> {
  const period = c.period ?? OCT;
  seq = 0; // identificadores de registro reproducibles entre ejecuciones
  const legal = {
    async resolveNumber(code: string, on: Date, scope?: string | null) {
      const v = OFFICIAL[code];
      if (v === undefined) throw new LegalParameterResolutionError(code, 'NOT_FOUND', on);
      return { parameterId: `p-${code}`, code, version: 1, scopeKey: scope ?? 'GLOBAL', value: D(v), unit: '%', effectiveFrom: on, effectiveTo: null, sourceName: null, sourceUrl: null };
    },
    async resolveTaxTable(on: Date) {
      return { parameterId: 'p-iusc', code: 'IUSC_TABLA_MENSUAL', version: 1, scopeKey: 'GLOBAL', unit: 'UTM', effectiveFrom: on, effectiveTo: null, sourceName: null, sourceUrl: null, brackets: BRACKETS };
    },
  };
  // El doble de la base aplica el filtro real de vigencia y estado de las versiones de fórmula.
  const formulas = (c.formulas ?? []).map((f) => ({
    id: f.id, conceptId: `c-${f.code}`, version: f.version ?? 1, formulaExpression: f.expr, condition: null, conditions: [], coverage: f.coverage ?? {}, adjustment: null, rounding: 'PESO',
    dependsOn: [], proportional: !!f.proportional, status: f.status ?? 'ACTIVE', priority: 500, laborRegimeId: null, legalEntityId: null, stage: 'PRE', segmentation: null as string | null, targetGroupId: null,
    effectiveFrom: new Date(`${f.from ?? '2026-01-01'}T00:00:00Z`), effectiveTo: f.to ? new Date(`${f.to}T00:00:00Z`) : null,
    concept: { id: `c-${f.code}`, code: f.code, name: f.code, type: 'EARNING', isSystem: false, isActive: true, calculationMode: 'FORMULA', pensionTaxable: true, healthTaxable: true, afcTaxable: true, incomeTaxable: true, isEmployerContribution: false, dataClassCode: null, fundingSource: null },
  }));
  const prisma = {
    contractType: { findUnique: async () => ({ code: 'INDEFINIDO' }), findMany: async () => [] },
    healthInstitution: { findUnique: async () => ({ type: 'FONASA' }) },
    legalParameter: { findFirst: async () => ({ numericValue: D('3.5') }) },
    calculationProcedureVersion: { findFirst: async () => null, findUnique: async () => null },
    payrollConcept: { findUnique: async () => null },
    // SEQ-001: sin plan de secuencia activo, el motor usa el orden por dependencias del registro.
    payrollSequencePlan: { findFirst: async () => null },
    payrollFormula: {
      findMany: async ({ where }: { where: { OR?: Array<{ status?: { in: string[] }; stage?: string; effectiveFrom?: { lte: Date } }>; segmentation?: string } }) => {
        // SEQ-001: fórmulas ligadas a pasos CFG-* (ninguna) y paso de cada concepto para el orden del plan.
        if ((where as { sequenceStepCode?: unknown }).sequenceStepCode) return [];
        if ((where as { concept?: unknown }).concept && where.OR && !(where.OR[0] as { stage?: string }).stage) return formulas.map((f) => ({ stage: f.stage ?? 'PRE', sequenceStepCode: null, concept: { code: f.concept.code } }));
        if (!where.OR) return formulas.filter((f) => f.segmentation === where.segmentation);
        const w = where.OR[0];
        const end = w.effectiveFrom!.lte;
        return formulas.filter((f) => w.status!.in.includes(f.status) && f.stage === (w.stage ?? 'PRE') && f.effectiveFrom <= end && (!f.effectiveTo || f.effectiveTo >= end));
      },
    },
    payrollAccumulator: { findMany: async () => [] },
    payrollParameterValue: { findMany: async () => [] },
    payrollTableRow: { findMany: async () => [] },
    laborRegime: { findMany: async () => [] },
    costCenter: { findMany: async () => [] },
    bienniumFactorTable: { findMany: async () => [] },
  };
  const salary = c.salary.map(([m, f, t], i) => reading('numeric', String(m), f, t, `sueldo${i}`));
  const centers = (c.costCenter ?? []).map(([id, f, t], i) => reading('ref', id, f, t, `cc${i}`));
  const lic = c.leave ? [{ ...reading('numeric', '0', c.leave.from, c.leave.to, 'lic1'), sourceId: 'lm1', instanceKey: 'lm1' }] : [];
  const licData: Record<string, unknown> = c.leave ? { 'LIC.MEDICA_CARENCIA_DIAS': ['numeric', String(c.leave.carencia ?? 0)], 'LIC.MEDICA_CARENCIA_EMPLEADOR': ['bool', true], 'LIC.MEDICA_VALORIZACION': ['text', 'DEFINITIVA'] } : {};
  const reader = {
    payrollInputs: async ({ kind }: { kind: string }) => (kind === 'DES' ? (c.deductions ?? []).map((d, i) => ({
      id: `imp${i}`, amount: D(d.amount), quantity: null, unitAmount: null, effectiveFrom: new Date(`${d.date}T00:00:00Z`),
      concept: { id: 'c-desc', code: 'DESC_VOLUNTARIO', incomeTaxable: false, pensionTaxable: false, healthTaxable: false, afcTaxable: false },
    })) : []),
    segments: async (item: string) => (item === 'CTR.SUELDO_BASE' ? salary : item === 'CTR.CENTRO_COSTO' ? centers : []),
    instances: async (item: string) => {
      if (item === 'LIC.MEDICA') return lic;
      const d = licData[item] as [string, unknown] | undefined;
      return d && c.leave ? [{ ...reading(d[0], d[1], c.leave.from, c.leave.to, `${item}-1`), sourceId: 'lm1', instanceKey: 'lm1' }] : [];
    },
    window: async () => [],
    pensionSavings: async () => [],
  };
  const svc = new PayrollEngineService(prisma as never, reader as never, legal as never, { resolve: async () => ({ regime: 'CODIGO_TRABAJO', implemented: true }) } as never);
  const k = c.contract ?? { from: period.start, to: period.end };
  const values: Record<string, unknown> = {
    'CTR.SUELDO_BASE': salary.at(-1), 'CTR.CALIDAD': reading('ref', 'ind'), 'CTR.FECHA_INICIO': reading('date', '2024-03-01'),
    ...(centers.length ? { 'CTR.CENTRO_COSTO': centers.at(-1) } : {}),
  };
  const ctx: CalcContext = {
    process: { id: 'p', legalEntityId: 'le', laborRegimeId: 'ct', type: 'REGULAR' }, laborRegime: { code: 'CODIGO_TRABAJO', engineRegime: 'CODIGO_TRABAJO' },
    period: { payrollPeriodId: 'per', ...period }, employeeId: 'e',
    contracts: [{ contractId: 'k', from: k.from, to: k.to, values: values as never }],
    employee: { 'PRE.AFP': reading('ref', 'afp-modelo'), 'SAL.INSTITUCION': reading('ref', 'fonasa') } as never,
    asOf: new Date('2026-10-26T00:00:00Z'),
  };
  const out = await svc.calculate(ctx);
  if (out.kind !== 'CALCULATED') throw new Error(`${out.kind}: ${(out as { message: string }).message}`);
  return out;
}

const sum = (o: Extract<Outcome, { kind: 'CALCULATED' }>, code: string) => o.lines.filter((l) => l.conceptCode === code).reduce((s, l) => s + l.amount.toNumber(), 0);
const count = (o: Extract<Outcome, { kind: 'CALCULATED' }>, code: string) => o.lines.filter((l) => l.conceptCode === code).length;
type Trace = { segments: Array<{ from: string; to: string; computableDays: number; reasons: Array<{ itemCode?: string }> }>; costDistribution: { allocations: Array<{ conceptCode: string; costCenterId: string | null; amount: string; basis: string }>; byCostCenter: Array<{ costCenterId: string | null; haberes: string; descuentos: string; aportesEmpleador: string }> } };
const trace = (o: Extract<Outcome, { kind: 'CALCULATED' }>) => o.trace as unknown as Trace;
const alloc = (o: Extract<Outcome, { kind: 'CALCULATED' }>, code: string) => trace(o).costDistribution.allocations.filter((a) => a.conceptCode === code).map((a) => [a.costCenterId, Number(a.amount)]);

const CHANGE: Case = {
  salary: [[1000000, '2026-01-01', '2026-10-15'], [1200000, '2026-10-16', null]],
  costCenter: [['cc-adm', '2026-01-01', '2026-10-15'], ['cc-edu', '2026-10-16', null]],
};

describe('Splitter en el motor CT (octubre 2026)', () => {
  it('mes sin modificaciones: un segmento y el mismo resultado que antes del splitter', async () => {
    // Igual que C3 caso 1: 1.000.000; AFP 100.000; comisión 5.800; salud 70.000; AFC 6.000; exento. Líquido 818.200.
    const o = await run({ salary: [[1000000, '2026-01-01', null]] });
    expect(trace(o).segments).toHaveLength(1);
    expect([sum(o, 'SUELDO_BASE'), sum(o, 'AFP'), sum(o, 'AFP_COMISION'), sum(o, 'SALUD'), sum(o, 'AFC'), sum(o, 'IMPUESTO_UNICO')]).toEqual([1000000, 100000, 5800, 70000, 6000, 0]);
    expect(o.totals.netAmount.toNumber()).toBe(818200);
  });

  it('ejemplo obligatorio: $1.000.000 (Administración) del 1 al 15 y $1.200.000 (Educación) del 16 al 31', async () => {
    // Sueldo 1.000.000 × 15/30 = 500.000 + 1.200.000 × 15/30 = 600.000 = 1.100.000 (una línea por sueldo vigente).
    // Imponible 1.100.000 (bajo el tope 3.712.287, que se aplica una sola vez al consolidado). AFP 110.000; comisión
    // 0,58 % 6.380; salud 77.000; AFC 6.600. Tributable 1.100.000 − 116.380 − 77.000 − 6.600 = 900.020 = 12,47 UTM → exento.
    // Líquido 900.020. Distribución: sueldo 500.000 / 600.000; AFP según imponible 5/11 = 50.000 y 6/11 = 60.000;
    // SIS 1,78 % 19.580 → 8.900 / 10.680.
    const o = await run(CHANGE);
    expect(trace(o).segments.map((s) => [s.from, s.to, s.computableDays])).toEqual([['2026-10-01', '2026-10-15', 15], ['2026-10-16', '2026-10-31', 15]]);
    expect(trace(o).segments[1].reasons.map((r) => r.itemCode)).toEqual(['CTR.SUELDO_BASE', 'CTR.CENTRO_COSTO']);
    expect(o.lines.filter((l) => l.conceptCode === 'SUELDO_BASE').map((l) => l.amount.toNumber())).toEqual([500000, 600000]);
    expect(o.totals.totalEarnings.toNumber()).toBe(1100000);
    expect([sum(o, 'AFP'), sum(o, 'AFP_COMISION'), sum(o, 'SALUD'), sum(o, 'AFC'), sum(o, 'IMPUESTO_UNICO')]).toEqual([110000, 6380, 77000, 6600, 0]);
    expect([count(o, 'AFP'), count(o, 'SALUD'), count(o, 'AFC'), count(o, 'IMPUESTO_UNICO')]).toEqual([1, 1, 1, 1]);
    expect(o.totals.totalTaxable.toNumber()).toBe(900020);
    expect(o.totals.netAmount.toNumber()).toBe(900020);
    expect(alloc(o, 'SUELDO_BASE')).toEqual([['cc-adm', 500000], ['cc-edu', 600000]]);
    expect(alloc(o, 'AFP')).toEqual([['cc-adm', 50000], ['cc-edu', 60000]]);
    expect(alloc(o, 'SIS_EMPLEADOR')).toEqual([['cc-adm', 8900], ['cc-edu', 10680]]);
    const cc = trace(o).costDistribution.byCostCenter;
    expect(cc.map((x) => [x.costCenterId, Number(x.haberes)])).toEqual([['cc-adm', 500000], ['cc-edu', 600000]]);
    // Cada línea se distribuye completa: la distribución contable no altera montos.
    for (const l of o.lines.filter((x) => !x.informative && !x.amount.isZero())) {
      expect(alloc(o, l.conceptCode).reduce((s, [, a]) => s + (a as number), 0)).toBeCloseTo(sum(o, l.conceptCode), 2);
    }
  });

  it('licencia médica del 10 al 20 que atraviesa el cambio de sueldo del 16 (carencia de 3 días pagada)', async () => {
    // Ajuste: −(1.000.000 × 6/30 + 1.200.000 × 5/30) = −(200.000 + 200.000) = −400.000 (antes: −1.200.000 × 11/30 = −440.000).
    // Carencia 10 al 12 con el sueldo vigente: 1.000.000 × 3/30 = 100.000. Haberes 1.100.000 − 400.000 + 100.000 = 800.000.
    // AFP 80.000; comisión 4.640; salud 56.000; AFC 4.800. Tributable 654.560 → exento. Líquido 654.560.
    const o = await run({ ...CHANGE, leave: { from: '2026-10-10', to: '2026-10-20', carencia: 3 } });
    expect(trace(o).segments.map((s) => [s.from, s.to, s.computableDays])).toEqual([
      ['2026-10-01', '2026-10-09', 9], ['2026-10-10', '2026-10-15', 6], ['2026-10-16', '2026-10-20', 5], ['2026-10-21', '2026-10-31', 10]]);
    expect([sum(o, 'SUELDO_BASE'), sum(o, 'LICENCIA_MEDICA_AJUSTE'), sum(o, 'LICENCIA_MEDICA_CARENCIA')]).toEqual([1100000, -400000, 100000]);
    expect(o.totals.totalEarnings.toNumber()).toBe(800000);
    expect(o.totals.netAmount.toNumber()).toBe(654560);
    expect(alloc(o, 'LICENCIA_MEDICA_AJUSTE')).toEqual([['cc-adm', -200000], ['cc-edu', -200000]]);
    expect(alloc(o, 'LICENCIA_MEDICA_CARENCIA')).toEqual([['cc-adm', 100000]]);
  });

  it('topes sobre la base consolidada: $5.000.000 → $6.000.000 el 16 (una sola cotización topada)', async () => {
    // Sueldo 2.500.000 + 3.000.000 = 5.500.000; tope 90 × 41.247,63 = 3.712.287 una vez: AFP 371.229, salud 259.860.
    // Tope AFC 135,2 UF = 5.576.680 > 5.500.000: AFC 0,6 % de 5.500.000 = 33.000.
    const o = await run({ salary: [[5000000, '2026-01-01', '2026-10-15'], [6000000, '2026-10-16', null]] });
    expect(sum(o, 'SUELDO_BASE')).toBe(5500000);
    expect(o.totals.totalPensionable.toNumber()).toBe(3712287);
    expect([sum(o, 'AFP'), sum(o, 'SALUD'), sum(o, 'AFC'), count(o, 'AFP')]).toEqual([371229, 259860, 33000, 1]);
  });

  it('conceptos configurables: proporcional por segmento, no proporcional (una vez) y exclusivo de un segmento', async () => {
    // Proporcional 10 % del sueldo: 100.000 × 15/30 + 120.000 × 15/30 = 110.000 (con el sueldo de cada segmento).
    // No proporcional 10 %: una vez con el sueldo al cierre = 120.000. Asignación de 60.000 solo para Educación,
    // proporcional: 60.000 × 15/30 = 30.000 (solo el segmento de Educación).
    const o = await run({
      ...CHANGE, formulas: [
        { id: 'f1', code: 'BONO_PROPORCIONAL', expr: 'SUELDO_BASE * 0.10', proportional: true },
        { id: 'f2', code: 'BONO_FIJO_MES', expr: 'SUELDO_BASE * 0.10' },
        { id: 'f3', code: 'ASIG_EDUCACION', expr: '60000', proportional: true, coverage: { costCenterIds: ['cc-edu'] } },
      ],
    });
    expect([sum(o, 'BONO_PROPORCIONAL'), sum(o, 'BONO_FIJO_MES'), sum(o, 'ASIG_EDUCACION')]).toEqual([110000, 120000, 30000]);
    expect(alloc(o, 'BONO_PROPORCIONAL')).toEqual([['cc-adm', 50000], ['cc-edu', 60000]]);
    expect(alloc(o, 'ASIG_EDUCACION')).toEqual([['cc-edu', 30000]]);
    expect(alloc(o, 'BONO_FIJO_MES')).toEqual([['cc-adm', 60000], ['cc-edu', 60000]]);
    expect(o.totals.totalEarnings.toNumber()).toBe(1100000 + 110000 + 120000 + 30000);
  });

  it('un concepto proporcional sin cambios de sueldo da lo mismo que antes del splitter', async () => {
    // Sin splits: 10 % de 1.000.000 × 30/30 = 100.000 (mismo camino: teórico × DIAS_TRABAJADOS / 30).
    const o = await run({ salary: [[1000000, '2026-01-01', null]], formulas: [{ id: 'f1', code: 'BONO_PROPORCIONAL', expr: 'SUELDO_BASE * 0.10', proportional: true }] });
    expect(sum(o, 'BONO_PROPORCIONAL')).toBe(100000);
  });

  it('imputación por ocurrencia: el descuento va al segmento de su fecha', async () => {
    const o = await run({ ...CHANGE, deductions: [{ amount: 25000, date: '2026-10-05' }] });
    expect(sum(o, 'DESC_VOLUNTARIO')).toBe(25000);
    expect(alloc(o, 'DESC_VOLUNTARIO')).toEqual([['cc-adm', 25000]]);
    expect(o.totals.netAmount.toNumber()).toBe(900020 - 25000);
  });

  it('ingreso y término dentro del período', async () => {
    // Ingreso el 16-10: 800.000 × 15/30 = 400.000. Término el 20-10: 800.000 × 20/30 = 533.333.
    expect(sum(await run({ salary: [[800000, '2026-10-16', null]], contract: { from: '2026-10-16', to: '2026-10-31' } }), 'SUELDO_BASE')).toBe(400000);
    expect(sum(await run({ salary: [[800000, '2026-01-01', null]], contract: { from: '2026-10-01', to: '2026-10-20' } }), 'SUELDO_BASE')).toBe(533333);
  });

  it('meses de 28 y 31 días: sin días perdidos ni duplicados en el corte del último día', async () => {
    const FEB = { year: 2027, month: 2, start: '2027-02-01', end: '2027-02-28' };
    expect(sum(await run({ period: FEB, salary: [[1000000, '2026-01-01', null]] }), 'SUELDO_BASE')).toBe(1000000);
    // Cambio el 28-02 (último día): 1.000.000 × 27/30 + 1.200.000 × 3/30 = 900.000 + 120.000 (antes del splitter: 900.000 + 40.000).
    expect(sum(await run({ period: FEB, salary: [[1000000, '2026-01-01', '2027-02-27'], [1200000, '2027-02-28', null]] }), 'SUELDO_BASE')).toBe(1020000);
    // Cambio el 31-10: el día 31 no suma días al mes comercial: 1.000.000 (antes del splitter: 1.000.000 + 40.000).
    expect(sum(await run({ salary: [[1000000, '2026-01-01', '2026-10-30'], [1200000, '2026-10-31', null]] }), 'SUELDO_BASE')).toBe(1000000);
  });

  it('ejecución repetida: resultados, segmentos y distribución idénticos', async () => {
    const strip = (o: Extract<Outcome, { kind: 'CALCULATED' }>) => JSON.stringify({ lines: o.lines, totals: o.totals, segments: trace(o).segments, dist: trace(o).costDistribution });
    const c = { ...CHANGE, leave: { from: '2026-10-10', to: '2026-10-20', carencia: 3 }, formulas: [{ id: 'f1', code: 'BONO_PROPORCIONAL', expr: 'SUELDO_BASE * 0.10', proportional: true }] };
    expect(strip(await run(c))).toBe(strip(await run(c)));
  });

  it('recálculo histórico: cada período usa la versión de fórmula vigente en él, aunque hoy esté reemplazada', async () => {
    // v1 (5 %) rigió hasta el 30-09 y fue reemplazada (INACTIVE); v2 (10 %) rige desde el 01-10.
    const formulas: Formula[] = [
      { id: 'v1', code: 'BONO', expr: 'SUELDO_BASE * 0.05', version: 1, status: 'INACTIVE', from: '2026-01-01', to: '2026-09-30' },
      { id: 'v2', code: 'BONO', expr: 'SUELDO_BASE * 0.10', version: 2, status: 'ACTIVE', from: '2026-10-01' },
      { id: 'x', code: 'BONO_RECHAZADO', expr: '999', status: 'REJECTED' },
    ];
    const sep = await run({ period: { year: 2026, month: 9, start: '2026-09-01', end: '2026-09-30' }, salary: [[1000000, '2026-01-01', null]], formulas });
    const oct = await run({ salary: [[1000000, '2026-01-01', null]], formulas });
    expect([sum(sep, 'BONO'), sum(oct, 'BONO'), sum(sep, 'BONO_RECHAZADO')]).toEqual([50000, 100000, 0]);
  });
});

describe('versiones de fórmula: activación sin días con dos versiones vigentes', () => {
  it('la versión reemplazada rige hasta el día anterior a la nueva', async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const prisma = {
      payrollFormula: { findUnique: async () => ({ id: 'v2', conceptId: 'c', status: 'APPROVED', laborRegimeId: null, legalEntityId: null, effectiveFrom: new Date('2026-10-01T00:00:00Z') }) },
      payrollProcess: { findFirst: async () => null }, // CT-02: sin nóminas cerradas en el período de la vigencia
      $transaction: async (fn: (tx: unknown) => unknown) => fn({ payrollFormula: { updateMany, update: async () => ({ id: 'v2', status: 'ACTIVE' }) } }),
    };
    const svc = new PayrollFormulasService(prisma as never);
    vi.spyOn(svc as never, 'assertConfigurableConcept').mockResolvedValue(undefined as never);
    vi.spyOn(svc as never, 'assertValid').mockResolvedValue(undefined as never);
    await svc.activate('v2');
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'INACTIVE', effectiveTo: new Date('2026-09-30T00:00:00Z') } }));
  });
});
