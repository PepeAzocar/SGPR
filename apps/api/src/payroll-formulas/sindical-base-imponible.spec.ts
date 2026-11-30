/**
 * Descuento sindical SIN_2200 (cuota = total imponible sin tope × tasa configurada en la fórmula).
 *
 * Comprueba, con el motor completo en memoria (sin base de datos ni red, igual que param-engine.spec):
 *  - una sola regla de variables para el probador (Testear), el guardado y el motor;
 *  - BASE_IMPONIBLE no es una variable del motor (ambigua) y se rechaza igual en Testear y al guardar;
 *  - ACUM_BASE_PREVISIONAL es el total de haberes imponibles SIN tope (CT-03 IMPONIBLE) y no se confunde
 *    con ACUM_BASE_AFP (con tope AFP/salud);
 *  - simulación de la versión en borrador = nómina real con la versión activa = Testear;
 *  - con un paso CFG-* de la zona POST en el plan de secuencia (SEQ-001/SEQ-002) el valor está disponible;
 *  - agregar SIN_2200 no altera ninguna otra línea de la liquidación.
 * Parámetros oficiales de octubre 2026 (B2), como en param-engine.spec. La tasa 0,005 está solo en la
 * expresión de la fórmula de prueba (dato configurable), nunca en el código del motor.
 */
import { describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import { LegalParameterResolutionError } from '../legal-parameters/legal-parameter-resolver.service.js';
import type { DataReading } from '../payroll-data/data-class-reader.service.js';
import type { CalcContext, Outcome } from '../payroll-run/calculation-types.js';
import { PayrollEngineService } from '../payroll-engine/payroll-engine.service.js';
import { validateDefinition, validateExpressions } from './formula-validation.js';
import { PayrollFormulasService } from './payroll-formulas.service.js';

const D = (v: string | number) => new Prisma.Decimal(v);
const FORMULA = 'ACUM_BASE_PREVISIONAL * 0.005';
const OFFICIAL: Record<string, string> = {
  UF: '41247.63', UTM: '72151', IMM_GENERAL: '553553', TOPE_IMPONIBLE_AFP_SALUD_UF: '90', TOPE_IMPONIBLE_AFC_UF: '135.2', AFP_COTIZACION_OBLIGATORIA_PCT: '10', AFP_COMISION_PCT: '0.58',
  SALUD_COTIZACION_PCT: '7', AFC_TRABAJADOR_INDEFINIDO_PCT: '0.6', AFC_EMPLEADOR_INDEFINIDO_PCT: '2.4', SIS_TASA_PCT: '1.78', APORTE_EMPLEADOR_21735_CCI_PCT: '0.1', APORTE_EMPLEADOR_21735_CEV_PCT: '0.72',
  APORTE_EMPLEADOR_21735_CRP_PCT: '0.9', MUTUAL_COTIZACION_BASICA_PCT: '0.9', MUTUAL_COTIZACION_EXTRAORDINARIA_PCT: '0', MUTUAL_SANNA_PCT: '0', MUTUAL_COTIZACION_ADICIONAL_PCT: '0',
};
const BRACKETS = [['0', '13.5', '0', '0'], ['13.5', '30', '0.04', '0.54'], ['30', '50', '0.08', '1.74'], ['50', '70', '0.135', '4.49'], ['70', '90', '0.23', '11.14'], ['90', '120', '0.304', '17.8'], ['120', '310', '0.35', '23.32'], ['310', null, '0.4', '38.82']]
  .map(([f, t, k, r]) => ({ fromUtm: D(f!), toUtm: t === null ? null : D(t), factor: D(k!), deductionUtm: D(r!) }));

// Acumuladores del sistema tal como los siembra la migración 20261112090000 (fuente = valor de CT-03).
const ACCUMULATORS = [
  { code: 'BASE_PREVISIONAL', kind: 'SISTEMA', source: 'IMPONIBLE' },
  { code: 'BASE_AFP', kind: 'SISTEMA', source: 'IMPONIBLE_TOPADO' },
  { code: 'LIQUIDO', kind: 'SISTEMA', source: 'TOTAL:netAmount' },
].map((a) => ({ ...a, name: a.code, category: 'BASE', isActive: true, versions: [{ id: `v-${a.code}`, version: 1, rounding: 'NINGUNO', members: [] as unknown[] }] }));

const concept = (code: string, type: 'EARNING' | 'DEDUCTION') => {
  const imponible = type === 'EARNING';
  return { id: `c-${code}`, code, name: code, type, isSystem: false, isActive: true, calculationMode: 'FORMULA', pensionTaxable: imponible, healthTaxable: imponible, afcTaxable: imponible, incomeTaxable: imponible, isEmployerContribution: false, dataClassCode: null, fundingSource: null, periodicity: 'MENSUAL' };
};

interface F { code: string; expr: string; type?: 'EARNING' | 'DEDUCTION'; stage?: 'PRE' | 'POST'; status?: string; step?: string | null }
interface Case { salary: number; formulas: F[]; simulate?: string; plan?: 'CFG-SINDICAL' }

let seq = 0;
const reading = (kind: string, value: unknown, recordId = `r${++seq}`): DataReading =>
  ({ itemCode: '', value: { kind, value } as never, validFrom: '2026-01-01', validTo: null, recordId, recordedAt: new Date(0), origin: 'CONTRACT', sourceTable: null, sourceId: null, sourceEventId: null });

/** Plan v1 sembrado (20261114090000) más, opcionalmente, un paso CFG-SINDICAL en la zona POST. */
const SEED: Array<[string, number, string]> = [['CORE-ANTECEDENTES', 1000, 'CORE'], ['CORE-SPLITTER', 1100, 'CORE'], ['CT-01', 1200, 'LEGAL'], ['CORE-FORMULAS', 1300, 'CORE'], ['CT-01L', 1400, 'LEGAL'], ['CT-02', 1500, 'LEGAL'], ['CT-03', 1600, 'LEGAL'],
  ['CT-04', 1700, 'LEGAL'], ['CT-05', 1800, 'LEGAL'], ['CT-06', 1900, 'LEGAL'], ['CT-07', 2000, 'LEGAL'], ['CT-07S', 2100, 'LEGAL'], ['CT-08', 2200, 'LEGAL'], ['CT-10', 2300, 'LEGAL'], ['CORE-FORMULAS-POST', 2400, 'CORE'], ['CT-09', 2500, 'LEGAL'], ['CORE-ACUMULADORES', 2600, 'CORE']];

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
  const formulas = c.formulas.map((f, i) => ({
    id: `f-${f.code}-${i}`, conceptId: `c-${f.code}`, version: 1, formulaExpression: f.expr, condition: null, conditions: [], coverage: {}, adjustment: null, rounding: 'PESO', dependsOn: [],
    proportional: false, segmentation: null, stage: f.stage ?? 'PRE', targetGroupId: null, sequenceStepCode: f.step ?? null,
    status: f.status ?? 'ACTIVE', priority: 500, laborRegimeId: null, legalEntityId: null, effectiveFrom: new Date('2026-01-01T00:00:00Z'), effectiveTo: null,
    concept: concept(f.code, f.type ?? 'EARNING'),
  }));
  type W = { OR?: Array<{ stage?: string; status?: { in: string[] }; effectiveFrom?: { lte: Date }; id?: { in: string[] } }>; concept?: unknown; sequenceStepCode?: unknown; targetGroupId?: unknown; segmentation?: unknown; stage?: string };
  const plan = c.plan
    ? { id: 'plan-v2', version: 2, status: 'ACTIVO', steps: [...SEED.map(([code, sequence, kind]) => ({ code, sequence, kind, zone: null, dependsOn: [], name: code, functionalStage: null, active: true })),
      { code: c.plan, sequence: 2350, kind: 'CONFIGURABLE', zone: 'POST', dependsOn: [], name: 'Descuentos sindicales', functionalStage: 'DESCUENTOS_TERCEROS', active: true }] }
    : null;
  const prisma = {
    contractType: { findUnique: async () => ({ code: 'INDEFINIDO' }), findMany: async () => [] },
    healthInstitution: { findUnique: async () => ({ type: 'FONASA' }) },
    legalParameter: { findFirst: async () => ({ numericValue: D('3.5') }) },
    calculationProcedureVersion: { findFirst: async () => null, findUnique: async () => null },
    payrollConcept: { findUnique: async () => null, findMany: async ({ where }: { where: { code: { in: string[] } } }) => formulas.map((f) => f.concept).filter((x) => where.code.in.includes(x.code)) },
    payrollSequencePlan: { findFirst: async () => plan },
    payrollFormula: {
      findMany: async ({ where }: { where: W }) => {
        if (where.sequenceStepCode) return [];
        const simIds = where.OR?.find((o) => o.id)?.id?.in ?? [];
        // Paso de cada concepto (orden del plan): vigentes y simuladas.
        if (where.concept && where.OR && !where.OR[0].stage) return formulas.filter((f) => f.status === 'ACTIVE' || simIds.includes(f.id)).map((f) => ({ stage: f.stage, sequenceStepCode: f.sequenceStepCode, concept: { code: f.concept.code } }));
        if (where.targetGroupId || where.segmentation !== undefined || (where.stage && !where.OR)) return [];
        const w = where.OR![0], end = w.effectiveFrom!.lte;
        return formulas.filter((f) => simIds.includes(f.id) || (f.stage === w.stage && w.status!.in.includes(f.status) && f.effectiveFrom <= end));
      },
    },
    payrollTargetGroupVersion: { findMany: async () => [] },
    payrollDataItem: { findMany: async () => [{ code: 'CTR.SUELDO_BASE', valueType: 'DECIMAL', multiInstance: false, scope: 'CONTRACT' }] },
    payrollAccumulator: { findMany: async () => ACCUMULATORS },
    payrollParameterValue: { findMany: async () => [] }, payrollTableRow: { findMany: async () => [] },
    laborRegime: { findMany: async () => [] }, costCenter: { findMany: async () => [] }, bienniumFactorTable: { findMany: async () => [] },
  };
  const salary = reading('numeric', String(c.salary), 'sueldo0');
  const reader = {
    payrollInputs: async () => [], segments: async (item: string) => (item === 'CTR.SUELDO_BASE' ? [salary] : []),
    instances: async () => [], window: async () => [], pensionSavings: async () => [],
  };
  const svc = new PayrollEngineService(prisma as never, reader as never, legal as never, { resolve: async () => ({ regime: 'CODIGO_TRABAJO', implemented: true }) } as never);
  const ctx: CalcContext = {
    process: { id: 'p', legalEntityId: 'le', laborRegimeId: 'ct', type: 'REGULAR' }, laborRegime: { code: 'CODIGO_TRABAJO', engineRegime: 'CODIGO_TRABAJO' },
    period: { payrollPeriodId: 'oct', year: 2026, month: 10, start: '2026-10-01', end: '2026-10-31' }, employeeId: 'e',
    contracts: [{ contractId: 'k', from: '2026-10-01', to: '2026-10-31', values: { 'CTR.SUELDO_BASE': salary, 'CTR.CALIDAD': reading('ref', 'ind'), 'CTR.FECHA_INICIO': reading('date', '2024-03-01') } as never }],
    employee: { 'PRE.AFP': reading('ref', 'afp-modelo'), 'SAL.INSTITUCION': reading('ref', 'fonasa') } as never, asOf: new Date('2026-10-26T00:00:00Z'),
    ...(c.simulate ? { simulation: { formulaId: formulas.find((f) => f.concept.code === c.simulate)!.id } } : {}),
  };
  const out = await svc.calculate(ctx);
  if (out.kind !== 'CALCULATED') throw new Error(`${out.kind}: ${(out as { message: string }).message}`);
  return out;
}

type O = Extract<Outcome, { kind: 'CALCULATED' }>;
const sum = (o: O, code: string) => o.lines.filter((l) => l.conceptCode === code).reduce((s, l) => s + l.amount.toNumber(), 0);
const acc = (o: O, code: string) => o.accumulators?.find((a) => a.code === code)?.value?.toNumber() ?? null;
const evalOf = (o: O, code: string) => (o.trace as unknown as { eligibility: Array<{ conceptCode: string; outcome: string; reason: string | null; amount: string | null; simulated: boolean; step?: string; variables: Record<string, string> }> }).eligibility.find((e) => e.conceptCode === code)!;
const SIN = (extra: Partial<F> = {}): F => ({ code: 'SIN_2200', expr: FORMULA, type: 'DEDUCTION', stage: 'POST', ...extra });

// --- Mantenedor en memoria para la validación (guardado y Testear) ---
function maintainer() {
  const concepts = [concept('SIN_2200', 'DEDUCTION')];
  const prisma = {
    payrollConcept: { findUnique: async ({ where }: { where: { id: string } }) => concepts.find((c) => c.id === where.id) ?? null, findMany: async () => concepts },
    payrollParameter: { findMany: async () => [] },
    payrollFormula: { findMany: async () => [] },
    payrollTargetGroup: { findUnique: async () => null },
    payrollAccumulator: { findMany: async () => ACCUMULATORS },
  };
  return { prisma, service: new PayrollFormulasService(prisma as never) };
}

describe('SIN_2200: una sola fuente de variables (Testear, guardado y motor)', () => {
  it('BASE_IMPONIBLE: Testear y guardar la rechazan con el mismo motivo (antes Testear devolvía 7.500 y el guardado fallaba)', async () => {
    const { prisma, service } = maintainer();
    const dto = { conceptId: 'c-SIN_2200', formulaExpression: 'BASE_IMPONIBLE * 0.005', stage: 'POST' };
    const save = await validateDefinition(prisma as never, dto);
    expect(save.errors).toHaveLength(1);
    expect(save.errors[0]).toMatch(/BASE_IMPONIBLE no disponible: .*ACUM_BASE_PREVISIONAL.*ACUM_BASE_AFP/);
    await expect(service.evaluate({ ...dto, variables: { BASE_IMPONIBLE: 1500000 } })).rejects.toThrow(save.errors[0]);
    await expect(service.create({ ...dto, effectiveFrom: '2026-10-01' } as never)).rejects.toThrow(save.errors[0]);
  });

  it('ACUM_BASE_PREVISIONAL en la etapa POST: se guarda y Testear devuelve 7.500 para 1.500.000', async () => {
    const { prisma, service } = maintainer();
    const dto = { conceptId: 'c-SIN_2200', formulaExpression: FORMULA, stage: 'POST' };
    expect((await validateDefinition(prisma as never, dto)).errors).toEqual([]);
    expect(await service.evaluate({ ...dto, variables: { ACUM_BASE_PREVISIONAL: 1500000 } })).toEqual({ result: 7500, conditionMet: undefined });
  });

  it('etapa PRE: los acumuladores no existen todavía; Testear y guardado lo rechazan igual', async () => {
    const { prisma, service } = maintainer();
    const dto = { conceptId: 'c-SIN_2200', formulaExpression: FORMULA, stage: 'PRE' };
    const save = await validateExpressions(prisma as never, dto);
    // ACUM-01: en PRE solo se leen acumuladores locales de etapa PRE; las bases legales siguen siendo POST.
    expect(save.errors.join()).toMatch(/ACUM_BASE_PREVISIONAL: BASE_PREVISIONAL se resuelve en la etapa POST; en la etapa PRE solo se leen acumuladores locales de etapa PRE/);
    await expect(service.evaluate({ ...dto, variables: { ACUM_BASE_PREVISIONAL: 1500000 } })).rejects.toThrow('se resuelve en la etapa POST');
  });

  it('Testear exige el concepto (las variables admitidas dependen de él y de la etapa)', async () => {
    const { service } = maintainer();
    await expect(service.evaluate({ formulaExpression: FORMULA, variables: { ACUM_BASE_PREVISIONAL: 1 } })).rejects.toThrow('Seleccione el concepto');
  });
});

describe('SIN_2200 en el motor: simulación = nómina real = Testear', () => {
  it('sueldo 1.500.000: ACUM_BASE_PREVISIONAL = 1.500.000 y SIN_2200 = 7.500 en la nómina real (versión activa)', async () => {
    const o = await run({ salary: 1500000, formulas: [SIN()] });
    expect(acc(o, 'BASE_PREVISIONAL')).toBe(1500000);
    expect(sum(o, 'SIN_2200')).toBe(7500);
    expect(evalOf(o, 'SIN_2200')).toMatchObject({ outcome: 'ELEGIBLE', amount: '7500', simulated: false, variables: { ACUM_BASE_PREVISIONAL: '1500000' } });
  });

  it('simulación de la versión en BORRADOR (ConceptSimulationService → calculateScope con formulaId) da el mismo monto', async () => {
    const real = await run({ salary: 1500000, formulas: [SIN()] });
    const sim = await run({ salary: 1500000, formulas: [SIN({ status: 'DRAFT' })], simulate: 'SIN_2200' });
    expect(evalOf(sim, 'SIN_2200')).toMatchObject({ outcome: 'ELEGIBLE', simulated: true });
    expect(evalOf(sim, 'SIN_2200').amount).toBe(evalOf(real, 'SIN_2200').amount);
    // Testear con el valor que el motor entregó a la fórmula: mismo resultado.
    const { service } = maintainer();
    const tested = await service.evaluate({ conceptId: 'c-SIN_2200', formulaExpression: FORMULA, stage: 'POST', variables: { ACUM_BASE_PREVISIONAL: Number(evalOf(real, 'SIN_2200').variables.ACUM_BASE_PREVISIONAL) } });
    expect(String(tested.result)).toBe(evalOf(real, 'SIN_2200').amount);
  });

  it('sin tope: sobre el tope AFP/salud (90 UF) usa el total imponible, no la base topada', async () => {
    // Tope = 90 × 41.247,63 = 3.712.287 (al peso). Base sin tope 5.000.000 → 25.000; con tope sería 18.561.
    const o = await run({ salary: 5000000, formulas: [SIN()] });
    expect(acc(o, 'BASE_PREVISIONAL')).toBe(5000000);
    expect(acc(o, 'BASE_AFP')).toBe(3712287);
    expect(sum(o, 'SIN_2200')).toBe(25000);
  });

  it('incluye los haberes imponibles configurables de la etapa PRE (bono de 200.000 → base 1.700.000 → 8.500)', async () => {
    const o = await run({ salary: 1500000, formulas: [{ code: 'BONO_PRE', expr: '200000' }, SIN()] });
    expect(acc(o, 'BASE_PREVISIONAL')).toBe(1700000);
    expect(sum(o, 'SIN_2200')).toBe(8500);
  });

  it('secuencia (SEQ-001/SEQ-002): ligada a un paso CFG de la zona POST del plan activo, se calcula en ese paso con el mismo valor', async () => {
    const o = await run({ salary: 1500000, formulas: [SIN({ step: 'CFG-SINDICAL' })], plan: 'CFG-SINDICAL' });
    expect(evalOf(o, 'SIN_2200')).toMatchObject({ outcome: 'ELEGIBLE', amount: '7500', step: 'CFG-SINDICAL' });
    expect(sum(o, 'SIN_2200')).toBe(7500);
  });

  it('no altera los procesos vigentes: con y sin SIN_2200 todas las demás líneas son idénticas y el líquido baja exactamente la cuota', async () => {
    const base = await run({ salary: 1500000, formulas: [] });
    const withSin = await run({ salary: 1500000, formulas: [SIN()] });
    const others = (o: O) => o.lines.filter((l) => l.conceptCode !== 'SIN_2200').map((l) => `${l.conceptCode}:${l.contractId}:${l.amount.toString()}`).sort();
    expect(others(withSin)).toEqual(others(base));
    expect(withSin.totals.totalPensionable.toString()).toBe(base.totals.totalPensionable.toString());
    expect(withSin.totals.totalTaxable.toString()).toBe(base.totals.totalTaxable.toString());
    expect(base.totals.netAmount.minus(withSin.totals.netAmount).toNumber()).toBe(7500);
  });
});
