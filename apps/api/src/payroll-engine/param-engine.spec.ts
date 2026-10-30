/**
 * Motor parametrizable (C3.0) — motor completo en memoria: grupos objetivo sobre Clases de Datos,
 * conceptos y fórmulas configurables, acumuladores, etapa POST, ocurrencias, parámetros legales
 * y comportamiento frente al Splitter. Parámetros oficiales de octubre 2026 (B2); mutual
 * extraordinaria, SANNA y adicional al 0 % solo aquí. Valores esperados derivados a mano.
 */
import { Prisma } from '../generated/prisma/client.js';
import { LegalParameterResolutionError } from '../legal-parameters/legal-parameter-resolver.service.js';
import type { DataReading } from '../payroll-data/data-class-reader.service.js';
import type { CalcContext, Outcome } from '../payroll-run/calculation-types.js';
import { PayrollEngineService } from './payroll-engine.service.js';
import type { CriterionNode } from '../target-groups/criteria.js';

const D = (v: string | number) => new Prisma.Decimal(v);
const OFFICIAL: Record<string, string> = {
  UF: '41247.63', UTM: '72151', IMM_GENERAL: '553553', TOPE_IMPONIBLE_AFP_SALUD_UF: '90', TOPE_IMPONIBLE_AFC_UF: '135.2', AFP_COTIZACION_OBLIGATORIA_PCT: '10', AFP_COMISION_PCT: '0.58',
  SALUD_COTIZACION_PCT: '7', AFC_TRABAJADOR_INDEFINIDO_PCT: '0.6', AFC_EMPLEADOR_INDEFINIDO_PCT: '2.4', SIS_TASA_PCT: '1.78', APORTE_EMPLEADOR_21735_CCI_PCT: '0.1', APORTE_EMPLEADOR_21735_CEV_PCT: '0.72',
  APORTE_EMPLEADOR_21735_CRP_PCT: '0.9', MUTUAL_COTIZACION_BASICA_PCT: '0.9', MUTUAL_COTIZACION_EXTRAORDINARIA_PCT: '0', MUTUAL_SANNA_PCT: '0', MUTUAL_COTIZACION_ADICIONAL_PCT: '0',
};
const BRACKETS = [['0', '13.5', '0', '0'], ['13.5', '30', '0.04', '0.54'], ['30', '50', '0.08', '1.74'], ['50', '70', '0.135', '4.49'], ['70', '90', '0.23', '11.14'], ['90', '120', '0.304', '17.8'], ['120', '310', '0.35', '23.32'], ['310', null, '0.4', '38.82']]
  .map(([f, t, k, r]) => ({ fromUtm: D(f!), toUtm: t === null ? null : D(t), factor: D(k!), deductionUtm: D(r!) }));

let seq = 0;
const reading = (kind: string, value: unknown, validFrom = '2026-01-01', validTo: string | null = null, recordId = `r${++seq}`): DataReading =>
  ({ itemCode: '', value: { kind, value } as never, validFrom, validTo, recordId, recordedAt: new Date(0), origin: 'CONTRACT', sourceTable: null, sourceId: null, sourceEventId: null });

interface F { code: string; expr: string; type?: 'EARNING' | 'DEDUCTION'; imponible?: boolean; segmentation?: string | null; stage?: 'PRE' | 'POST'; group?: string; status?: string; from?: string; to?: string | null; version?: number }
interface Case {
  salary: Array<[number, string, string | null]>; costCenter?: Array<[string, string, string | null]>;
  formulas?: F[]; groups?: Record<string, { include: CriterionNode; exclude?: CriterionNode | null; active?: boolean }>;
  accumulators?: Array<{ code: string; kind?: string; source?: string | null; members: Array<[string, string, boolean?]> }>;
  inputs?: Array<{ concept: string; type: 'EARNING' | 'DEDUCTION'; amount?: number | null; quantity?: number; unit?: number; date: string }>;
}

async function run(c: Case): Promise<Extract<Outcome, { kind: 'CALCULATED' }>> {
  seq = 0;
  const legal = {
    async resolveNumber(code: string, on: Date, scope?: string | null) {
      const v = OFFICIAL[code];
      if (v === undefined) throw new LegalParameterResolutionError(code, 'NOT_FOUND', on);
      return { parameterId: `p-${code}`, code, version: 1, scopeKey: scope ?? 'GLOBAL', value: D(v), unit: '%', effectiveFrom: on, effectiveTo: null, sourceName: null, sourceUrl: null };
    },
    async resolveTaxTable(on: Date) { return { parameterId: 'iusc', code: 'IUSC_TABLA_MENSUAL', version: 1, scopeKey: 'GLOBAL', unit: 'UTM', effectiveFrom: on, effectiveTo: null, sourceName: null, sourceUrl: null, brackets: BRACKETS }; },
  };
  const concept = (code: string, type: string, imponible: boolean) => ({ id: `c-${code}`, code, name: code, type, isSystem: false, isActive: true, calculationMode: 'FORMULA', pensionTaxable: imponible, healthTaxable: imponible, afcTaxable: imponible, incomeTaxable: imponible, isEmployerContribution: false, dataClassCode: null, fundingSource: null });
  const formulas = (c.formulas ?? []).map((f, i) => ({
    id: `f${i}`, conceptId: `c-${f.code}`, version: f.version ?? 1, formulaExpression: f.expr, condition: null, conditions: [], coverage: {}, adjustment: null, rounding: 'PESO', dependsOn: [],
    proportional: f.segmentation === 'PROPORCIONAL_SEGMENTO' || f.segmentation === 'CONDICIONAL_VIGENCIA', segmentation: f.segmentation ?? null, stage: f.stage ?? 'PRE', targetGroupId: f.group ?? null,
    status: f.status ?? 'ACTIVE', priority: 500, laborRegimeId: null, legalEntityId: null, effectiveFrom: new Date(`${f.from ?? '2026-01-01'}T00:00:00Z`), effectiveTo: f.to ? new Date(`${f.to}T00:00:00Z`) : null,
    concept: concept(f.code, f.type ?? 'EARNING', f.imponible ?? (f.type ?? 'EARNING') === 'EARNING'),
  }));
  const accRows = (c.accumulators ?? [{ code: 'HABERES_IMPONIBLES', members: [['MARCA', 'IMPONIBLE']] }, { code: 'BASE_AFP', kind: 'SISTEMA', source: 'IMPONIBLE_TOPADO', members: [] }, { code: 'LIQUIDO', kind: 'SISTEMA', source: 'TOTAL:netAmount', members: [] }])
    .map((a) => ({ code: a.code, name: a.code, kind: a.kind ?? 'CONFIGURABLE', category: 'HABERES', source: a.source ?? null, versions: [{ id: `v-${a.code}`, version: 1, rounding: 'NINGUNO', members: a.members.map(([selector, value, include]) => ({ selector, value, include: include !== false, sign: 1, factor: D(1) })) }] }));
  const prisma = {
    contractType: { findUnique: async () => ({ code: 'INDEFINIDO' }), findMany: async () => [] },
    healthInstitution: { findUnique: async () => ({ type: 'FONASA' }) },
    legalParameter: { findFirst: async () => ({ numericValue: D('3.5') }) },
    calculationProcedureVersion: { findFirst: async () => null, findUnique: async () => null },
    payrollConcept: { findUnique: async () => null },
    payrollFormula: {
      findMany: async ({ where }: { where: { OR?: Array<{ stage?: string; effectiveFrom?: { lte: Date }; status?: { in: string[] } }>; segmentation?: string } }) => {
        if (!where.OR) return formulas.filter((f) => f.segmentation === where.segmentation).map((f) => ({ conceptId: f.conceptId, segmentation: f.segmentation }));
        const w = where.OR[0], end = w.effectiveFrom!.lte;
        return formulas.filter((f) => f.stage === w.stage && w.status!.in.includes(f.status) && f.effectiveFrom <= end && (!f.effectiveTo || f.effectiveTo >= end));
      },
    },
    payrollTargetGroupVersion: {
      findMany: async ({ where }: { where: { groupId: { in: string[] } } }) => where.groupId.in.filter((g) => c.groups?.[g]).map((g) => ({ id: `gv-${g}`, groupId: g, version: 1, include: c.groups![g].include, exclude: c.groups![g].exclude ?? null, group: { code: g, isActive: c.groups![g].active !== false } })),
    },
    payrollDataItem: { findMany: async () => [{ code: 'CTR.SUELDO_BASE', valueType: 'DECIMAL', multiInstance: false, scope: 'CONTRACT' }, { code: 'CTR.CENTRO_COSTO', valueType: 'REFERENCE', multiInstance: false, scope: 'CONTRACT' }] },
    payrollAccumulator: { findMany: async () => accRows },
    payrollParameterValue: { findMany: async () => [] }, payrollTableRow: { findMany: async () => [] },
    laborRegime: { findMany: async () => [] }, costCenter: { findMany: async () => [] }, bienniumFactorTable: { findMany: async () => [] },
  };
  const salary = c.salary.map(([m, f, t], i) => reading('numeric', String(m), f, t, `sueldo${i}`));
  const centers = (c.costCenter ?? []).map(([id, f, t], i) => reading('ref', id, f, t, `cc${i}`));
  const inputs = (c.inputs ?? []).map((x, i) => ({ id: `imp${i}`, amount: x.amount == null ? null : D(x.amount), quantity: x.quantity ? D(x.quantity) : null, unitAmount: x.unit ? D(x.unit) : null, effectiveFrom: new Date(`${x.date}T00:00:00Z`), concept: { ...concept(x.concept, x.type, x.type === 'EARNING') } }));
  const reader = {
    payrollInputs: async ({ kind }: { kind: string }) => inputs.filter((x) => (kind === 'HAB' ? x.concept.type === 'EARNING' : x.concept.type === 'DEDUCTION')),
    segments: async (item: string) => (item === 'CTR.SUELDO_BASE' ? salary : item === 'CTR.CENTRO_COSTO' ? centers : []),
    instances: async () => [], window: async () => [], pensionSavings: async () => [],
  };
  const svc = new PayrollEngineService(prisma as never, reader as never, legal as never, { resolve: async () => ({ regime: 'CODIGO_TRABAJO', implemented: true }) } as never);
  const values: Record<string, unknown> = { 'CTR.SUELDO_BASE': salary.at(-1), 'CTR.CALIDAD': reading('ref', 'ind'), 'CTR.FECHA_INICIO': reading('date', '2024-03-01'), ...(centers.length ? { 'CTR.CENTRO_COSTO': centers.at(-1) } : {}) };
  const ctx: CalcContext = {
    process: { id: 'p', legalEntityId: 'le', laborRegimeId: 'ct', type: 'REGULAR' }, laborRegime: { code: 'CODIGO_TRABAJO', engineRegime: 'CODIGO_TRABAJO' },
    period: { payrollPeriodId: 'oct', year: 2026, month: 10, start: '2026-10-01', end: '2026-10-31' }, employeeId: 'e',
    contracts: [{ contractId: 'k', from: '2026-10-01', to: '2026-10-31', values: values as never }],
    employee: { 'PRE.AFP': reading('ref', 'afp-modelo'), 'SAL.INSTITUCION': reading('ref', 'fonasa') } as never, asOf: new Date('2026-10-26T00:00:00Z'),
  };
  const out = await svc.calculate(ctx);
  if (out.kind !== 'CALCULATED') throw new Error(`${out.kind}: ${(out as { message: string }).message}`);
  return out;
}

type O = Extract<Outcome, { kind: 'CALCULATED' }>;
const sum = (o: O, code: string) => o.lines.filter((l) => l.conceptCode === code).reduce((s, l) => s + l.amount.toNumber(), 0);
const acc = (o: O, code: string) => o.accumulators?.find((a) => a.code === code)?.value?.toNumber() ?? null;
const evals = (o: O) => (o.trace as unknown as { eligibility: Array<{ conceptCode: string; outcome: string; reason: string | null; targetGroup?: { code: string } }> }).eligibility;
const leaf = (item: string, operator: string, value: unknown) => ({ item, operator, value }) as CriterionNode;
const CT_ELIGIBLE = { G_SUELDO: { include: leaf('CTR.SUELDO_BASE', '>=', 1000000) } };
const BASE: Case = {
  salary: [[1200000, '2026-01-01', null]], groups: CT_ELIGIBLE,
  formulas: [{ code: 'BONO_10', expr: 'SUELDO_BASE * 0.10', group: 'G_SUELDO' }, { code: 'DESC_VOLUNTARIO', expr: '25000', type: 'DEDUCTION' }],
};

describe('Motor parametrizable (octubre 2026)', () => {
  it('prueba funcional: sueldo $1.200.000, BONO_10 por grupo objetivo, haberes imponibles $1.320.000 y descuento $25.000', async () => {
    // AFP 132.000; comisión 7.656; salud 92.400; AFC 7.920; tributable 1.080.024 → impuesto 4.239. Líquido 1.320.000 − 244.215 − 25.000 = 1.050.785.
    const o = await run(BASE);
    expect([sum(o, 'SUELDO_BASE'), sum(o, 'BONO_10'), sum(o, 'DESC_VOLUNTARIO'), sum(o, 'AFP'), sum(o, 'AFP_COMISION'), sum(o, 'SALUD'), sum(o, 'AFC'), sum(o, 'IMPUESTO_UNICO')]).toEqual([1200000, 120000, 25000, 132000, 7656, 92400, 7920, 4239]);
    expect(acc(o, 'HABERES_IMPONIBLES')).toBe(1320000);
    expect(acc(o, 'BASE_AFP')).toBe(1320000);
    expect(acc(o, 'LIQUIDO')).toBe(1050785);
    expect(o.totals.netAmount.toNumber()).toBe(1050785);
    expect(evals(o).find((e) => e.conceptCode === 'BONO_10')!.targetGroup!.code).toBe('G_SUELDO');
  });

  it('grupo objetivo: un contrato que no cumple no recibe el concepto (con su explicación)', async () => {
    const o = await run({ ...BASE, groups: { G_SUELDO: { include: leaf('CTR.SUELDO_BASE', '>=', 2000000) } } });
    expect(sum(o, 'BONO_10')).toBe(0);
    const e = evals(o).find((x) => x.conceptCode === 'BONO_10')!;
    expect([e.outcome, /Grupo objetivo G_SUELDO/.test(e.reason ?? '')]).toEqual(['NO ELEGIBLE', true]);
  });

  it('grupo sin versión vigente o desactivado: bloquea (no se supone)', async () => {
    const o = await run({ ...BASE, groups: { G_SUELDO: { include: leaf('CTR.SUELDO_BASE', '>=', 1), active: false } } });
    expect(sum(o, 'BONO_10')).toBe(0);
    expect(o.blocks?.some((b) => /grupo objetivo/.test(b))).toBe(true);
  });

  it('Splitter + grupo por centro de costo: proporcional, condicional, una vez y no afectado', async () => {
    // Sueldo 1.000.000 (Adm) del 1 al 15 y 1.200.000 (Edu) desde el 16. Grupo: centro de costo = Educación.
    const c: Case = { salary: [[1000000, '2026-01-01', '2026-10-15'], [1200000, '2026-10-16', null]], costCenter: [['cc-adm', '2026-01-01', '2026-10-15'], ['cc-edu', '2026-10-16', null]], groups: { G_EDU: { include: leaf('CTR.CENTRO_COSTO', '=', 'cc-edu') }, G_ADM: { include: leaf('CTR.CENTRO_COSTO', '=', 'cc-adm') } } };
    const o = await run({ ...c, formulas: [
      { code: 'B_PROP', expr: 'SUELDO_BASE * 0.10', group: 'G_EDU', segmentation: 'PROPORCIONAL_SEGMENTO' }, // 120.000 × 15/30 = 60.000
      { code: 'B_PROP_ADM', expr: 'SUELDO_BASE * 0.10', group: 'G_ADM', segmentation: 'PROPORCIONAL_SEGMENTO' }, // 100.000 × 15/30 = 50.000
      { code: 'B_COND_ADM', expr: 'SUELDO_BASE * 0.10', group: 'G_ADM', segmentation: 'CONDICIONAL_VIGENCIA' }, // 120.000 (cierre) × 15/30 = 60.000
      { code: 'B_UNA_VEZ_ADM', expr: '30000', group: 'G_ADM', segmentation: 'UNA_VEZ' }, // elegible en un segmento: 30.000 completo
      { code: 'B_NO_AFECTADO_ADM', expr: '30000', group: 'G_ADM', segmentation: 'NO_AFECTADO' }, // al cierre es Educación: 0
    ] });
    expect([sum(o, 'B_PROP'), sum(o, 'B_PROP_ADM'), sum(o, 'B_COND_ADM'), sum(o, 'B_UNA_VEZ_ADM'), sum(o, 'B_NO_AFECTADO_ADM')]).toEqual([60000, 50000, 60000, 30000, 0]);
    expect(sum(o, 'SUELDO_BASE')).toBe(1100000);
    // Haberes imponibles: 1.100.000 + 60.000 + 50.000 + 60.000 + 30.000 = 1.300.000 (cada línea una vez).
    expect(acc(o, 'HABERES_IMPONIBLES')).toBe(1300000);
    expect(o.totals.totalPensionable.toNumber()).toBe(1300000);
  });

  it('etapa POST: descuento sobre un acumulador; un total de CT-09 no está disponible y bloquea', async () => {
    const o = await run({ ...BASE, formulas: [...BASE.formulas!, { code: 'APORTE_BIENESTAR', expr: 'ROUND(ACUM_HABERES_IMPONIBLES * 0.01)', type: 'DEDUCTION', stage: 'POST' }, { code: 'MAL_POST', expr: 'ACUM_LIQUIDO * 0.01', type: 'DEDUCTION', stage: 'POST' }] });
    expect(sum(o, 'APORTE_BIENESTAR')).toBe(13200);
    expect(sum(o, 'MAL_POST')).toBe(0);
    expect(o.blocks?.some((b) => /ACUM_LIQUIDO no disponible/.test(b))).toBe(true);
    expect(o.totals.netAmount.toNumber()).toBe(1050785 - 13200);
  });

  it('etapa POST: un haber imponible se rechaza (debe ir antes de las bases)', async () => {
    const o = await run({ ...BASE, formulas: [{ code: 'BONO_POST', expr: '1000', stage: 'POST' }] });
    expect(sum(o, 'BONO_POST')).toBe(0);
    expect(o.blocks?.some((b) => /etapa PRE/.test(b))).toBe(true);
  });

  it('por ocurrencia: la fórmula valoriza cada novedad (horas extra = cantidad × valor × 1,5)', async () => {
    const o = await run({ ...BASE, formulas: [...BASE.formulas!, { code: 'HORAS_EXTRA', expr: 'CANTIDAD * VALOR_UNITARIO * 1.5', segmentation: 'OCURRENCIA' }], inputs: [{ concept: 'HORAS_EXTRA', type: 'EARNING', amount: null, quantity: 10, unit: 5000, date: '2026-10-10' }, { concept: 'HORAS_EXTRA', type: 'EARNING', amount: null, quantity: 4, unit: 5000, date: '2026-10-20' }] });
    expect(o.lines.filter((l) => l.conceptCode === 'HORAS_EXTRA').map((l) => l.amount.toNumber())).toEqual([75000, 30000]);
    expect(acc(o, 'HABERES_IMPONIBLES')).toBe(1320000 + 105000);
  });

  it('parámetros legales (PL_) y resultados de conceptos (CONCEPTO_) en fórmulas, en precisión decimal', async () => {
    // 2 UF = 82.495,26 → 82.495; 1/3 del sueldo = 400.000 exacto.
    const o = await run({ ...BASE, formulas: [{ code: 'BONO_UF', expr: 'PL_UF * 2' }, { code: 'TERCIO', expr: 'CONCEPTO_SUELDO_BASE / 3 * 1' }] });
    expect([sum(o, 'BONO_UF'), sum(o, 'TERCIO')]).toEqual([82495, 400000]);
  });

  it('versiones históricas de fórmula y ejecución repetida idéntica', async () => {
    const formulas: F[] = [{ code: 'BONO', expr: 'SUELDO_BASE * 0.05', status: 'INACTIVE', from: '2026-01-01', to: '2026-09-30' }, { code: 'BONO', expr: 'SUELDO_BASE * 0.10', version: 2, from: '2026-10-01' }];
    const a = await run({ ...BASE, formulas }), b = await run({ ...BASE, formulas });
    expect(sum(a, 'BONO')).toBe(120000);
    const strip = (o: O) => JSON.stringify({ lines: o.lines, totals: o.totals, acc: o.accumulators });
    expect(strip(a)).toBe(strip(b));
  });
});
