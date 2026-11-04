/**
 * CT-08 v2 — Impuesto Único con tabla normativa permanente + UTM mensual (pruebas críticas, herméticas).
 *
 * Valores oficiales usados (hechos):
 *  - Tabla normativa 2026 (SII, art. 43 N°1 LIR): tramos 13,5 / 30 / 50 / 70 / 90 / 120 / 310 UTM,
 *    factores 0 / 0,04 / 0,08 / 0,135 / 0,23 / 0,304 / 0,35 / 0,4 y rebajas 0 / 0,54 / 1,74 / 4,49 /
 *    11,14 / 17,8 / 23,32 / 38,82 UTM (las versiones aprobadas v3 y v12 de la base).
 *  - UTM octubre 2026 $72.151 y noviembre 2026 $72.440 (versiones aprobadas de la base).
 *  - Tablas mensuales publicadas por el SII para octubre y noviembre de 2026
 *    (sii.cl/valores_y_fechas/impuesto_2da_categoria/impuesto2026.htm, consultada el 03-11-2026).
 * Los datos marcados como HIPOTÉTICOS (versión normativa 2027, UTM 2027) solo prueban el mecanismo.
 */
import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { LegalParameterResolutionError } from '../legal-parameters/legal-parameter-resolver.service.js';
import { LegalParametersService } from '../legal-parameters/legal-parameters.service.js';
import { iuscMonthlyTable } from '../legal-parameters/iusc-monthly-table.js';
import type { CalcContext, Outcome } from '../payroll-run/calculation-types.js';
import { incomeTax, incomeTaxFromTable, monthlyTaxTable } from './ct-rules.js';
import { PayrollEngineService } from './payroll-engine.service.js';

const D = (v: string | number) => new Prisma.Decimal(v);
const rows = (t: Array<[string, string | null, string, string]>) =>
  t.map(([f, to, k, r]) => ({ fromUtm: D(f), toUtm: to === null ? null : D(to), factor: D(k), deductionUtm: D(r) }));
const NORMATIVA_2026 = rows([
  ['0', '13.5', '0', '0'], ['13.5', '30', '0.04', '0.54'], ['30', '50', '0.08', '1.74'], ['50', '70', '0.135', '4.49'],
  ['70', '90', '0.23', '11.14'], ['90', '120', '0.304', '17.8'], ['120', '310', '0.35', '23.32'], ['310', null, '0.4', '38.82'],
]);
// HIPOTÉTICA: cambio normativo solo del último tramo (factor 0,45; rebaja continua 54,32 UTM).
const NORMATIVA_2027 = [...NORMATIVA_2026.slice(0, 7), { fromUtm: D('310'), toUtm: null, factor: D('0.45'), deductionUtm: D('54.32') }];
const UTM: Record<string, string> = { '2026-10': '72151', '2026-11': '72440', '2026-12': '72500' /* HIPOTÉTICA */, '2027-01': '73000' /* HIPOTÉTICA */ };

// Publicación mensual del SII (hasta / cantidad a rebajar), en pesos con 2 decimales.
const SII_NOV_2026 = {
  to: ['977940.00', '2173200.00', '3622000.00', '5070800.00', '6519600.00', '8692800.00', '22456400.00', null],
  ded: ['0.00', '39117.60', '126045.60', '325255.60', '806981.60', '1289432.00', '1689300.80', '2812120.80'],
};
const SII_OCT_2026 = {
  to: ['974038.50', '2164530.00', '3607550.00', '5050570.00', '6493590.00', '8658120.00', '22366810.00', null],
  ded: ['0.00', '38961.54', '125542.74', '323957.99', '803762.14', '1284287.80', '1682561.32', '2800901.82'],
};
const asStrings = (t: ReturnType<typeof monthlyTaxTable>) => ({ to: t.map((r) => r.toClp?.toFixed(2) ?? null), ded: t.map((r) => r.deductionClp.toFixed(2)) });

describe('Tabla mensual generada desde la tabla normativa y la UTM', () => {
  it('noviembre 2026 (UTM $72.440) coincide exactamente con la tabla publicada por el SII', () => {
    expect(asStrings(monthlyTaxTable(D(UTM['2026-11']), NORMATIVA_2026))).toEqual(SII_NOV_2026);
  });
  it('octubre 2026 (UTM $72.151) con la MISMA tabla normativa coincide con su publicación del SII', () => {
    expect(asStrings(monthlyTaxTable(D(UTM['2026-10']), NORMATIVA_2026))).toEqual(SII_OCT_2026);
  });
  it('mismo tributable, distinta UTM: el impuesto cambia solo por la UTM', () => {
    // Octubre: 2.454.600 × 0,08 − 125.542,74 = 70.825,26 → 70.825. Noviembre: − 126.045,60 = 70.322,40 → 70.322.
    expect(incomeTaxFromTable(D(2454600), monthlyTaxTable(D(UTM['2026-10']), NORMATIVA_2026)).tax.toString()).toBe('70825');
    expect(incomeTaxFromTable(D(2454600), monthlyTaxTable(D(UTM['2026-11']), NORMATIVA_2026)).tax.toString()).toBe('70322');
  });
  it('límites: el "hasta" pertenece al tramo; un peso más pasa al siguiente', () => {
    const nov = monthlyTaxTable(D(UTM['2026-11']), NORMATIVA_2026);
    expect(incomeTaxFromTable(D(977940), nov)).toMatchObject({ tax: D(0), row: { order: 1 } });
    // 977.941 × 0,04 − 39.117,60 = 0,04 → 0.
    expect(incomeTaxFromTable(D(977941), nov).row?.order).toBe(2);
    expect(incomeTaxFromTable(D(2173200), nov).row?.order).toBe(2);
    expect(incomeTaxFromTable(D(2173201), nov).row?.order).toBe(3);
    expect(incomeTaxFromTable(D(30000000), nov).row?.order).toBe(8);
  });
  it('redondeo a pesos enteros, mitad hacia arriba: 3.700.060 × 0,135 − 325.255,60 = 174.252,50 → 174.253', () => {
    expect(incomeTaxFromTable(D(3700060), monthlyTaxTable(D(UTM['2026-11']), NORMATIVA_2026)).tax.toString()).toBe('174253');
    // 3.700.059: 499.507,965 − 325.255,60 = 174.252,365 → 174.252.
    expect(incomeTaxFromTable(D(3700059), monthlyTaxTable(D(UTM['2026-11']), NORMATIVA_2026)).tax.toString()).toBe('174252');
  });
  it('equivalencia con CT-08 v1 (cálculo en UTM) en 2.000 bases, salvo medio peso exacto, que v1 podía redondear hacia abajo', () => {
    // v1 dividía base ÷ UTM y volvía a multiplicar: 94.527,50 exacto quedaba en 94.527,4999… y redondeaba a 94.527.
    // v2 calcula exacto en pesos (base × factor − rebaja en pesos) y aplica mitad hacia arriba: 94.528.
    let halves = 0;
    for (const m of ['2026-10', '2026-11']) {
      const utm = D(UTM[m]);
      const table = monthlyTaxTable(utm, NORMATIVA_2026);
      for (let i = 0; i < 1000; i++) {
        const base = D(Math.round(500000 + i * 30011.7));
        const v2 = incomeTaxFromTable(base, table);
        const exact = base.times(v2.row!.factor).minus(v2.row!.deductionClp);
        const v1 = incomeTax(base, utm, NORMATIVA_2026);
        if (exact.minus(exact.floor()).equals('0.5')) {
          halves++;
          // v2 siempre mitad hacia arriba; v1 a veces acertaba y a veces quedaba $1 abajo (error de división).
          expect(v2.tax.toString()).toBe(exact.plus('0.5').toString());
          expect([v2.tax.toString(), v2.tax.minus(1).toString()]).toContain(v1.toString());
        } else {
          expect(v2.tax.toString()).toBe(v1.toString());
        }
      }
    }
    expect(halves).toBeGreaterThan(0);
    // Caso concreto (octubre 2026): 2.750.878 × 0,135 − 323.957,99 = 94.527,50 → v2 94.528; v1 94.527.
    expect(incomeTaxFromTable(D(2750878), monthlyTaxTable(D(UTM['2026-10']), NORMATIVA_2026)).tax.toString()).toBe('94528');
    expect(incomeTax(D(2750878), D(UTM['2026-10']), NORMATIVA_2026).toString()).toBe('94527');
  });
  it('sin UTM válida no genera tabla', () => {
    expect(() => monthlyTaxTable(D(0), NORMATIVA_2026)).toThrow(/UTM/);
  });
});

// ---------------------------------------------------------------------------
// Motor completo (CT-01..CT-10) con resolutor por fecha: UTM mensual + versiones normativas.
// ---------------------------------------------------------------------------
const OFFICIAL: Record<string, string> = {
  UF: '41247.63', IMM_GENERAL: '553553', TOPE_IMPONIBLE_AFP_SALUD_UF: '90', TOPE_IMPONIBLE_AFC_UF: '135.2',
  AFP_COTIZACION_OBLIGATORIA_PCT: '10', AFP_COMISION_PCT: '0.58', SALUD_COTIZACION_PCT: '7', AFC_TRABAJADOR_INDEFINIDO_PCT: '0.6', AFC_EMPLEADOR_INDEFINIDO_PCT: '2.4',
  GRATIF_ART50_PCT: '25', GRATIF_ART50_TOPE_IMM: '4.75', APV_B_TOPE_MENSUAL_UF: '50', SIS_TASA_PCT: '1.78',
  APORTE_EMPLEADOR_21735_CCI_PCT: '0.1', APORTE_EMPLEADOR_21735_CEV_PCT: '0.72', APORTE_EMPLEADOR_21735_CRP_PCT: '0.9', MUTUAL_COTIZACION_BASICA_PCT: '0.9',
  MUTUAL_COTIZACION_EXTRAORDINARIA_PCT: '0', MUTUAL_SANNA_PCT: '0', MUTUAL_COTIZACION_ADICIONAL_PCT: '0',
};
interface NormativeVersion { id: string; version: number; from: string; to: string | null; brackets: typeof NORMATIVA_2026 }
const V3_OCT: NormativeVersion = { id: 'iusc-v3', version: 3, from: '2026-10-01', to: '2026-10-31', brackets: NORMATIVA_2026 }; // mensual histórica
const V12_NOV: NormativeVersion = { id: 'iusc-v12', version: 12, from: '2026-11-01', to: '2026-11-30', brackets: NORMATIVA_2026 }; // mensual histórica
const V13_PERM: NormativeVersion = { id: 'iusc-v13', version: 13, from: '2026-12-01', to: null, brackets: NORMATIVA_2026 }; // permanente
const V14_2027: NormativeVersion = { id: 'iusc-v14', version: 14, from: '2027-01-01', to: null, brackets: NORMATIVA_2027 }; // HIPOTÉTICA

function legalResolver(versions: NormativeVersion[], missing: string[] = []) {
  return {
    async resolveNumber(code: string, on: Date) {
      const v = code === 'UTM' ? UTM[on.toISOString().slice(0, 7)] : OFFICIAL[code];
      if (v === undefined || missing.includes(code)) throw new LegalParameterResolutionError(code, 'NOT_FOUND', on);
      return { parameterId: `p-${code}-${on.toISOString().slice(0, 7)}`, code, version: 1, scopeKey: 'GLOBAL', value: D(v), unit: '', effectiveFrom: on, effectiveTo: null, sourceName: 'SII', sourceUrl: null };
    },
    async resolveTaxTable(on: Date) {
      const day = on.toISOString().slice(0, 10);
      // Con vigencias abiertas, la versión posterior cierra a la anterior (como en la aprobación): rige la de inicio más reciente.
      const v = versions.filter((x) => x.from <= day && (x.to === null || x.to >= day)).sort((a, b) => a.from.localeCompare(b.from)).at(-1);
      if (!v || missing.includes('IUSC_TABLA_MENSUAL')) throw new LegalParameterResolutionError('IUSC_TABLA_MENSUAL', 'NOT_FOUND', on);
      return {
        parameterId: v.id, code: 'IUSC_TABLA_MENSUAL', version: v.version, scopeKey: 'GLOBAL', unit: 'UTM', effectiveFrom: new Date(`${v.from}T00:00:00.000Z`),
        effectiveTo: v.to ? new Date(`${v.to}T00:00:00.000Z`) : null, sourceName: 'SII — Impuesto Único de Segunda Categoría', sourceUrl: 'https://www.sii.cl/valores_y_fechas/impuesto_2da_categoria/impuesto2026.htm',
        brackets: v.brackets,
      };
    },
  };
}

const reading = (kind: string, value: unknown, validFrom = '2026-01-01', recordId = 'r') =>
  ({ itemCode: '', value: { kind, value }, validFrom, validTo: null, recordId, recordedAt: new Date(), origin: 'CONTRACT', sourceTable: null, sourceId: null, sourceEventId: null });

async function calculate(month: string, salary: number, opts: { versions?: NormativeVersion[]; missing?: string[] } = {}) {
  const prisma = {
    contractType: { findUnique: async () => ({ code: 'INDEFINIDO' }) },
    healthInstitution: { findUnique: async () => ({ type: 'FONASA' }) },
    legalParameter: { findFirst: async () => ({ numericValue: D('3.5') }) },
    calculationProcedureVersion: { findFirst: async () => null, findUnique: async () => null },
    payrollFormula: { findMany: async () => [] },
    payrollSequencePlan: { findFirst: async () => null },
    payrollConcept: { findUnique: async () => null },
    payrollAccumulator: { findMany: async () => [] },
  };
  const reader = {
    payrollInputs: async () => [], instances: async () => [], pensionSavings: async () => [],
    segments: async (item: string) => (item === 'CTR.SUELDO_BASE' ? [reading('numeric', String(salary), '2026-01-01', 'seg0')] : []),
  };
  const legal = legalResolver(opts.versions ?? [V3_OCT, V12_NOV, V13_PERM, V14_2027], opts.missing);
  const svc = new PayrollEngineService(prisma as never, reader as never, legal as never, { resolve: async () => ({ regime: 'CODIGO_TRABAJO', implemented: true }) } as never);
  const [y, m] = month.split('-').map(Number);
  const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const ctx: CalcContext = {
    process: { id: 'p', legalEntityId: 'le', laborRegimeId: 'ct', type: 'REGULAR' }, laborRegime: { code: 'CODIGO_TRABAJO', engineRegime: 'CODIGO_TRABAJO' },
    period: { payrollPeriodId: month, year: y, month: m, start: `${month}-01`, end }, employeeId: 'e',
    contracts: [{ contractId: 'k', from: `${month}-01`, to: end, values: { 'CTR.SUELDO_BASE': reading('numeric', String(salary)), 'CTR.CALIDAD': reading('ref', 'ind'), 'CTR.FECHA_INICIO': reading('date', '2026-01-01') } as never }],
    employee: { 'PRE.AFP': reading('ref', 'afp-modelo'), 'SAL.INSTITUCION': reading('ref', 'fonasa') } as never,
    asOf: new Date(),
  };
  const out = await svc.calculate(ctx);
  if (out.kind !== 'CALCULATED') throw new Error(`${out.kind}: ${(out as { message: string }).message}`);
  return out as Extract<Outcome, { kind: 'CALCULATED' }>;
}
const taxLines = (o: Extract<Outcome, { kind: 'CALCULATED' }>) => o.lines.filter((l) => l.conceptCode === 'IMPUESTO_UNICO');
type Ct08Trace = { period: string; utm: { value: string; parameterId: string }; normative: { parameterId: string; version: number }; table: Array<{ toClp: string | null; deductionClp: string; fromClp: string; factor: string; order: number; fromUtm: string; toUtm: string | null; deductionUtm: string }>; base: string; bracket: number; tax: string };
const ct08Trace = (o: Extract<Outcome, { kind: 'CALCULATED' }>) =>
  ((o.trace as unknown as { algorithms: Array<{ code: string; version: number; rules?: Ct08Trace[]; parameters: Array<{ code: string; id: string }> }> }).algorithms.find((a) => a.code === 'CT-08'))!;

describe('CT-08 v2 en el motor: UTM del período + tabla normativa vigente', () => {
  // $3.000.000 indefinido, Fonasa, AFP Modelo: AFP 300.000 + comisión 17.400 + salud 210.000 + AFC 18.000 → tributable 2.454.600.
  it('noviembre 2026: impuesto 70.322 con UTM $72.440 y la tabla oficial del mes', async () => {
    const o = await calculate('2026-11', 3000000);
    expect(taxLines(o).map((l) => l.amount.toString())).toEqual(['70322']);
    const t = ct08Trace(o);
    expect(t.version).toBe(2);
    const r = t.rules![0];
    expect(r).toMatchObject({ period: '2026-11', utm: { value: '72440' }, normative: { parameterId: 'iusc-v12', version: 12 }, base: '2454600', bracket: 3, tax: '70322' });
    expect({ to: r.table.map((x) => x.toClp), ded: r.table.map((x) => x.deductionClp) }).toEqual(SII_NOV_2026);
    expect(t.parameters.map((p) => p.code).sort()).toEqual(['IUSC_TABLA_MENSUAL', 'UTM']);
  });

  it('dos períodos con distinta UTM y la MISMA tabla normativa permanente (dic 2026 y oct 2026 vs. v13)', async () => {
    const dec = await calculate('2026-12', 3000000);
    // HIPOTÉTICA UTM dic $72.500: 2.454.600 × 0,08 − 1,74 × 72.500 (126.150) = 70.218.
    expect(taxLines(dec)[0].amount.toString()).toBe('70218');
    expect(ct08Trace(dec).rules![0]).toMatchObject({ utm: { value: '72500' }, normative: { version: 13 } });
    const oct = await calculate('2026-10', 3000000);
    expect(taxLines(oct)[0].amount.toString()).toBe('70825');
    expect(ct08Trace(oct).rules![0]).toMatchObject({ utm: { value: '72151' }, normative: { version: 3 } });
  });

  it('cambio normativo con nueva versión: enero 2027 usa v14; diciembre 2026 sigue con v13', async () => {
    // HIPOTÉTICO: renta de $30.000.000 en el último tramo (sobre 310 UTM).
    const jan = await calculate('2027-01', 30000000);
    const dec = await calculate('2026-12', 30000000);
    expect(ct08Trace(jan).rules![0]).toMatchObject({ normative: { version: 14 }, bracket: 8 });
    expect(ct08Trace(dec).rules![0]).toMatchObject({ normative: { version: 13 }, bracket: 8 });
    const janR = ct08Trace(jan).rules![0], decR = ct08Trace(dec).rules![0];
    expect(janR.table[7].factor).toBe('0.45');
    expect(decR.table[7].factor).toBe('0.4');
    // Cálculo independiente: base × factor − rebaja (UTM × rebaja en UTM).
    expect(janR.tax).toBe(D(janR.base).times('0.45').minus(D('54.32').times(73000)).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toString());
  });

  it('reliquidación histórica: recalcular noviembre después del cambio normativo reproduce el mismo resultado y antecedentes', async () => {
    const before = await calculate('2026-11', 3000000, { versions: [V3_OCT, V12_NOV] });
    const after = await calculate('2026-11', 3000000, { versions: [V3_OCT, V12_NOV, V13_PERM, V14_2027] });
    expect(taxLines(after)[0].amount.toString()).toBe(taxLines(before)[0].amount.toString());
    expect(ct08Trace(after).rules).toEqual(ct08Trace(before).rules);
  });

  it('la traza guardada basta para reproducir el impuesto sin consultar parámetros', async () => {
    const r = ct08Trace(await calculate('2026-11', 3700060)).rules![0];
    const table = r.table.map((x) => ({ ...x, fromUtm: D(x.fromUtm), toUtm: x.toUtm === null ? null : D(x.toUtm), factor: D(x.factor), deductionUtm: D(x.deductionUtm), fromClp: D(x.fromClp), toClp: x.toClp === null ? null : D(x.toClp), deductionClp: D(x.deductionClp) }));
    expect(incomeTaxFromTable(D(r.base), table).tax.toString()).toBe(r.tax);
  });

  it('sin UTM aprobada del período: bloquea y NO registra impuesto $0', async () => {
    const o = await calculate('2026-11', 3000000, { missing: ['UTM'] });
    expect(taxLines(o)).toEqual([]);
    expect(o.blocks!.some((b) => /Impuesto Único: falta el parámetro legal UTM/.test(b))).toBe(true);
    expect((o.trace as { notes: string[] }).notes.some((n) => /Impuesto Único no calculado: falta la UTM aprobada/.test(n))).toBe(true);
  });

  it('sin tabla normativa vigente: bloquea y NO registra impuesto $0', async () => {
    const o = await calculate('2026-11', 3000000, { missing: ['IUSC_TABLA_MENSUAL'] });
    expect(taxLines(o)).toEqual([]);
    expect(o.blocks!.some((b) => /tabla normativa IUSC_TABLA_MENSUAL/.test(b))).toBe(true);
  });

  it('renta exenta: línea de $0 calculada (no por defecto), con tramo 1 en la traza', async () => {
    const o = await calculate('2026-11', 1000000);
    expect(taxLines(o).map((l) => l.amount.toString())).toEqual(['0']);
    expect(ct08Trace(o).rules![0]).toMatchObject({ bracket: 1, tax: '0' });
    expect(o.blocks ?? []).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Mantenedor: aprobación de la tabla normativa (base en memoria).
// ---------------------------------------------------------------------------
type Row = Record<string, unknown> & { id: string };
function matches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([k, cond]) => {
    if (cond === undefined) return true;
    if (k === 'OR') return (cond as Record<string, unknown>[]).some((c) => matches(row, c));
    if (k === 'AND') return (cond as Record<string, unknown>[]).every((c) => matches(row, c));
    const v = row[k];
    if (cond === null) return v === null || v === undefined;
    if (cond instanceof Date) return v instanceof Date && v.getTime() === cond.getTime();
    if (typeof cond === 'object') {
      const c = cond as { not?: unknown; lte?: Date; gte?: Date; in?: unknown[] };
      if ('not' in c && v === c.not) return false;
      if (c.lte && !(v instanceof Date && v.getTime() <= c.lte.getTime())) return false;
      if (c.gte && !(v instanceof Date && v.getTime() >= c.gte.getTime())) return false;
      if (c.in && !c.in.includes(v)) return false;
      return true;
    }
    return v === cond;
  });
}
const day = (d: string) => new Date(`${d}T00:00:00.000Z`);

function store(closedPeriods: string[] = []) {
  const params: Row[] = [];
  const brackets: Array<Record<string, unknown>> = [];
  const withBrackets = (r: Row) => ({ ...r, taxBrackets: brackets.filter((b) => b.legalParameterId === r.id).sort((a, b) => (a.fromUtm as Prisma.Decimal).comparedTo(b.fromUtm as Prisma.Decimal)) });
  const db = {
    legalParameter: {
      findUnique: async ({ where }: { where: { id: string } }) => { const r = params.find((p) => p.id === where.id); return r ? withBrackets(r) : null; },
      findFirst: async ({ where }: { where: Record<string, unknown> }) => { const r = params.find((p) => matches(p, where)); return r ? withBrackets(r) : null; },
      findMany: async ({ where }: { where: Record<string, unknown> }) => params.filter((p) => matches(p, where)).map(withBrackets),
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => { const r = params.find((p) => p.id === where.id)!; Object.assign(r, Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined))); return withBrackets(r); },
    },
    taxBracket: {
      deleteMany: async ({ where }: { where: { legalParameterId: string } }) => { for (let i = brackets.length - 1; i >= 0; i--) if (brackets[i].legalParameterId === where.legalParameterId) brackets.splice(i, 1); },
      createMany: async ({ data }: { data: Array<Record<string, unknown>> }) => { brackets.push(...data); },
    },
    payrollProcess: {
      findFirst: async ({ where }: { where: { payrollPeriod: { referenceDate: { gte: Date } } } }) => {
        const hit = closedPeriods.find((p) => day(p).getTime() >= where.payrollPeriod.referenceDate.gte.getTime());
        return hit ? { payrollPeriod: { code: hit.slice(0, 7) } } : null;
      },
    },
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
  };
  const add = (id: string, version: number, from: string, to: string | null, status: string, periodicity: string, bs: typeof NORMATIVA_2026, normativeStatus = 'VERIFIED') => {
    params.push({
      id, version, parameterCode: 'IUSC_TABLA_MENSUAL', scopeKey: 'GLOBAL', laborRegimeId: null, status, periodicity, isExample: false, normativeStatus,
      effectiveFrom: day(from), effectiveTo: to ? day(to) : null, sourceName: 'SII — Impuesto Único de Segunda Categoría 2026', sourceUrl: 'https://www.sii.cl/', sourceDocument: null,
    });
    brackets.push(...bs.map((b) => ({ ...b, legalParameterId: id })));
  };
  return { db, params, add, svc: new LegalParametersService(db as never) };
}

describe('Mantenedor de la tabla normativa IUSC_TABLA_MENSUAL', () => {
  it('primera tabla permanente desde dic 2026 (abierta): se aprueba y no altera la versión mensual histórica de noviembre', async () => {
    const s = store();
    s.add('v12', 12, '2026-11-01', '2026-11-30', 'APPROVED', 'MONTHLY', NORMATIVA_2026);
    s.add('v13', 13, '2026-12-01', null, 'DRAFT', 'RANGE', NORMATIVA_2026);
    const out = await s.svc.approve('v13', 'admin@gpr.local');
    expect(out.status).toBe('APPROVED');
    expect(s.params.find((p) => p.id === 'v12')).toMatchObject({ effectiveTo: day('2026-11-30'), status: 'APPROVED' });
  });

  it('una versión que solo repetiría los tramos (solo cambia la UTM) se rechaza al cargar tramos y al aprobar', async () => {
    const s = store();
    s.add('v13', 13, '2026-12-01', null, 'APPROVED', 'RANGE', NORMATIVA_2026);
    s.add('v15', 15, '2027-03-01', null, 'DRAFT', 'RANGE', NORMATIVA_2026);
    await expect(s.svc.approve('v15', 'admin')).rejects.toThrow(/solo cambia la UTM/);
    const dto = { brackets: NORMATIVA_2026.map((b) => ({ fromUtm: b.fromUtm.toString(), toUtm: b.toUtm?.toString() ?? null, factor: b.factor.toString(), deductionUtm: b.deductionUtm.toString() })) };
    await expect(s.svc.setTaxBrackets('v15', dto as never, 'admin')).rejects.toBeInstanceOf(ConflictException);
    expect(s.params.find((p) => p.id === 'v13')!.effectiveTo).toBeNull();
  });

  it('cambio normativo: la nueva versión se aprueba y cierra la permanente anterior el día previo', async () => {
    const s = store();
    s.add('v13', 13, '2026-12-01', null, 'APPROVED', 'RANGE', NORMATIVA_2026);
    s.add('v14', 14, '2027-01-01', null, 'DRAFT', 'RANGE', NORMATIVA_2027);
    await s.svc.approve('v14', 'admin');
    expect(s.params.find((p) => p.id === 'v13')!.effectiveTo).toEqual(day('2026-12-31'));
    expect(s.params.find((p) => p.id === 'v14')).toMatchObject({ status: 'APPROVED', effectiveTo: null });
  });

  it('sin cambios retroactivos: no se aprueba una tabla que comienza en un período con nómina aprobada o cerrada', async () => {
    const s = store(['2027-01-31']);
    s.add('v13', 13, '2026-12-01', null, 'APPROVED', 'RANGE', NORMATIVA_2026);
    s.add('v14', 14, '2027-01-01', null, 'DRAFT', 'RANGE', NORMATIVA_2027);
    await expect(s.svc.approve('v14', 'admin')).rejects.toThrow(/no puede aplicarse retroactivamente/);
    expect(s.params.find((p) => p.id === 'v13')!.effectiveTo).toBeNull();
  });

  it('sin vigencias superpuestas: una versión por rango no cierra una mensual histórica que se traslapa', async () => {
    const s = store();
    s.add('v12', 12, '2026-11-01', '2026-11-30', 'APPROVED', 'MONTHLY', NORMATIVA_2026);
    s.add('v14', 14, '2026-11-01', null, 'DRAFT', 'RANGE', NORMATIVA_2027);
    await expect(s.svc.approve('v14', 'admin')).rejects.toThrow(/se traslapa con la versión aprobada v12/);
  });

  it('sin verificación normativa no se aprueba', async () => {
    const s = store();
    s.add('v14', 14, '2027-01-01', null, 'DRAFT', 'RANGE', NORMATIVA_2027, 'UNVERIFIED');
    await expect(s.svc.approve('v14', 'admin')).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('Consulta de la tabla mensual generada (GET /legal-parameters/iusc/monthly-table)', () => {
  it('noviembre 2026: UTM, versión normativa y filas en pesos iguales al SII', async () => {
    const t = await iuscMonthlyTable(legalResolver([V3_OCT, V12_NOV]) as never, '2026-11');
    expect(t).toMatchObject({ period: '2026-11', utm: { value: '72440' }, normative: { version: 12 } });
    expect({ to: t.rows.map((r) => r.toClp), ded: t.rows.map((r) => r.deductionClp) }).toEqual(SII_NOV_2026);
    expect(t.rows[0].exempt).toBe(true);
  });
  it('falta UTM o tabla: error claro que nombra lo que falta', async () => {
    await expect(iuscMonthlyTable(legalResolver([V3_OCT, V12_NOV]) as never, '2027-05')).rejects.toThrow(/UTM/);
    await expect(iuscMonthlyTable(legalResolver([]) as never, '2026-11')).rejects.toThrow(/IUSC_TABLA_MENSUAL/);
    await expect(iuscMonthlyTable(legalResolver([]) as never, '11-2026')).rejects.toThrow(/AAAA-MM/);
  });
});
