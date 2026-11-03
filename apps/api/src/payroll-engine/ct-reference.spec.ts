/**
 * C3 — Pruebas funcionales del motor CT contra cálculos de referencia verificables.
 *
 * Ejecuta el plan completo CT-01..CT-10 con antecedentes en memoria y los parámetros
 * oficiales de octubre 2026 aprobados en B2 (UF 31-10 41.247,63; UTM 72.151; IMM
 * 553.553; topes 90 / 135,2 UF; AFP 10 %; comisiones Modelo 0,58 % y Capital 1,44 %;
 * salud 7 %; AFC 0,6 / 2,4 / 0 / 3 %; SIS 1,78 %; Ley 21.735 0,1 + 0,72 + 0,9 %; mutual
 * básica 0,9 %; tabla IUSC de octubre). Cada valor esperado está derivado a mano en el
 * comentario del caso. Los tres parámetros del empleador sin valor oficial cargado
 * (extraordinaria, SANNA, adicional) se modelan al 0 % solo aquí, salvo en el caso que
 * prueba su ausencia.
 */
import { Prisma } from '../generated/prisma/client.js';
import { LegalParameterResolutionError } from '../legal-parameters/legal-parameter-resolver.service.js';
import type { CalcContext, Outcome } from '../payroll-run/calculation-types.js';
import { PayrollEngineService } from './payroll-engine.service.js';

const D = (v: string | number) => new Prisma.Decimal(v);
const AFP_MODELO = 'afp-modelo', AFP_CAPITAL = 'afp-capital', FONASA = 'fonasa', ISAPRE = 'isapre', IND = 'ind', PF = 'pf';

const OFFICIAL: Record<string, string> = {
  UF: '41247.63', UTM: '72151', IMM_GENERAL: '553553', TOPE_IMPONIBLE_AFP_SALUD_UF: '90', TOPE_IMPONIBLE_AFC_UF: '135.2',
  AFP_COTIZACION_OBLIGATORIA_PCT: '10', [`AFP_COMISION_PCT|${AFP_MODELO}`]: '0.58', [`AFP_COMISION_PCT|${AFP_CAPITAL}`]: '1.44',
  SALUD_COTIZACION_PCT: '7', AFC_TRABAJADOR_INDEFINIDO_PCT: '0.6', AFC_EMPLEADOR_INDEFINIDO_PCT: '2.4', AFC_TRABAJADOR_PLAZO_FIJO_PCT: '0', AFC_EMPLEADOR_PLAZO_FIJO_PCT: '3',
  GRATIF_ART50_PCT: '25', GRATIF_ART50_TOPE_IMM: '4.75', APV_B_TOPE_MENSUAL_UF: '50', SIS_TASA_PCT: '1.78',
  APORTE_EMPLEADOR_21735_CCI_PCT: '0.1', APORTE_EMPLEADOR_21735_CEV_PCT: '0.72', APORTE_EMPLEADOR_21735_CRP_PCT: '0.9', MUTUAL_COTIZACION_BASICA_PCT: '0.9',
  MUTUAL_COTIZACION_EXTRAORDINARIA_PCT: '0', MUTUAL_SANNA_PCT: '0', [`MUTUAL_COTIZACION_ADICIONAL_PCT|le`]: '0',
};
const BRACKETS = [
  ['0', '13.5', '0', '0'], ['13.5', '30', '0.04', '0.54'], ['30', '50', '0.08', '1.74'], ['50', '70', '0.135', '4.49'],
  ['70', '90', '0.23', '11.14'], ['90', '120', '0.304', '17.8'], ['120', '310', '0.35', '23.32'], ['310', null, '0.4', '38.82'],
].map(([f, t, k, r]) => ({ fromUtm: D(f!), toUtm: t === null ? null : D(t), factor: D(k!), deductionUtm: D(r!) }));

function engine(missing: string[] = []) {
  const legal = {
    async resolveNumber(code: string, on: Date, scope?: string | null) {
      const v = OFFICIAL[scope ? `${code}|${scope}` : code] ?? OFFICIAL[code];
      if (v === undefined || missing.includes(code)) throw new LegalParameterResolutionError(code, 'NOT_FOUND', on);
      return { parameterId: `p-${code}`, code, version: 1, scopeKey: scope ?? 'GLOBAL', value: D(v), unit: '%', effectiveFrom: on, effectiveTo: null, sourceName: null, sourceUrl: null };
    },
    async resolveTaxTable(on: Date) {
      return { parameterId: 'p-iusc', code: 'IUSC_TABLA_MENSUAL', version: 1, scopeKey: 'GLOBAL', unit: 'UTM', effectiveFrom: on, effectiveTo: null, sourceName: null, sourceUrl: null, brackets: BRACKETS };
    },
  };
  const prisma = {
    contractType: { findUnique: async ({ where }: { where: { id: string } }) => ({ code: where.id === PF ? 'PLAZO_FIJO' : 'INDEFINIDO' }) },
    healthInstitution: { findUnique: async ({ where }: { where: { id: string } }) => ({ type: where.id === ISAPRE ? 'ISAPRE' : 'FONASA' }) },
    legalParameter: { findFirst: async () => ({ numericValue: D('3.5') }) },
    // PROC-001: sin versión de aplicabilidad vigente, CT-06 se ejecuta como siempre (equivalencia).
    calculationProcedureVersion: { findFirst: async () => null, findUnique: async () => null },
    // Sin fórmulas configurables activas: el resultado legal debe ser idéntico al de C3.
    payrollFormula: { findMany: async () => [] },
    // SEQ-001: sin plan de secuencia activo, el motor usa el orden por dependencias del registro.
    payrollSequencePlan: { findFirst: async () => null },
    // LM-5 (CT-01L) y SG-01 (CT-07S): sin licencias ni afiliaciones sindicales en estos casos.
    payrollConcept: { findUnique: async () => null },
    // Motor parametrizable: sin acumuladores configurados en estos casos.
    payrollAccumulator: { findMany: async () => [] },
  };
  return { prisma, legal };
}

const reading = (kind: string, value: unknown, validFrom = '2026-01-01', validTo: string | null = null, recordId = 'r') =>
  ({ itemCode: '', value: { kind, value }, validFrom, validTo, recordId, recordedAt: new Date(), origin: 'CONTRACT', sourceTable: null, sourceId: null, sourceEventId: null });

interface Case {
  salary: Array<{ monthly: number; from: string; to: string | null }>;
  type?: string; from?: string; to?: string; start?: string; gratification?: string; afp?: string; health?: string; planUf?: number;
  apv?: Array<{ regime: string; amount: number; type?: string }>; missing?: string[];
}

async function run(c: Case): Promise<Extract<Outcome, { kind: 'CALCULATED' }>> {
  const { prisma, legal } = engine(c.missing);
  const reader = {
    payrollInputs: async () => [],
    instances: async () => [],
    segments: async (item: string) => (item === 'CTR.SUELDO_BASE' ? c.salary.map((s, i) => reading('numeric', String(s.monthly), s.from, s.to, `seg${i}`)) : []),
    pensionSavings: async () => (c.apv ?? []).map((a, i) => ({
      productId: `apv${i}`,
      items: {
        'APV.PRODUCTO': reading('text', a.type ?? 'APV'), 'APV.REGIMEN_TRIBUTARIO': reading('text', a.regime), 'APV.MODALIDAD': reading('text', 'MONTO'),
        'APV.MONTO': reading('numeric', String(a.amount)), 'APV.MONEDA': reading('text', 'CLP'),
      },
    })),
  };
  const svc = new PayrollEngineService(prisma as never, reader as never, legal as never, { resolve: async () => ({ regime: 'CODIGO_TRABAJO', implemented: true }) } as never);
  const values: Record<string, unknown> = {
    'CTR.SUELDO_BASE': reading('numeric', String(c.salary.at(-1)!.monthly)), 'CTR.CALIDAD': reading('ref', c.type ?? IND),
    'CTR.FECHA_INICIO': reading('date', c.start ?? '2026-01-01'), ...(c.gratification ? { 'CTR.GRATIF_MODALIDAD': reading('text', c.gratification) } : {}),
  };
  const ctx: CalcContext = {
    process: { id: 'p', legalEntityId: 'le', laborRegimeId: 'ct', type: 'REGULAR' }, laborRegime: { code: 'CODIGO_TRABAJO', engineRegime: 'CODIGO_TRABAJO' },
    period: { payrollPeriodId: 'oct', year: 2026, month: 10, start: '2026-10-01', end: '2026-10-31' }, employeeId: 'e',
    contracts: [{ contractId: 'k', from: c.from ?? '2026-10-01', to: c.to ?? '2026-10-31', values: values as never }],
    employee: {
      'PRE.AFP': reading('ref', c.afp ?? AFP_MODELO), 'SAL.INSTITUCION': reading('ref', c.health ?? FONASA),
      ...(c.planUf ? { 'SAL.PLAN_UF': reading('numeric', String(c.planUf)) } : {}),
    } as never,
    asOf: new Date(),
  };
  const out = await svc.calculate(ctx);
  if (out.kind !== 'CALCULATED') throw new Error(`${out.kind}: ${(out as { message: string }).message}`);
  return out;
}

const line = (o: Extract<Outcome, { kind: 'CALCULATED' }>, code: string) => o.lines.filter((l) => l.conceptCode === code).reduce((s, l) => s + l.amount.toNumber(), 0);

describe('C3 — motor CT contra referencia (octubre 2026)', () => {
  it('Caso 1: indefinido, Fonasa, $1.000.000, AFP Modelo', async () => {
    // AFP 10 % = 100.000; comisión 0,58 % = 5.800; salud 7 % = 70.000; AFC 0,6 % = 6.000.
    // Tributable 1.000.000 − 181.800 = 818.200 = 11,34 UTM < 13,5 → exento. Líquido 818.200.
    const o = await run({ salary: [{ monthly: 1000000, from: '2026-01-01', to: null }] });
    expect([line(o, 'SUELDO_BASE'), line(o, 'AFP'), line(o, 'AFP_COMISION'), line(o, 'SALUD'), line(o, 'AFC'), line(o, 'IMPUESTO_UNICO')]).toEqual([1000000, 100000, 5800, 70000, 6000, 0]);
    expect(o.totals.netAmount.toNumber()).toBe(818200);
    // Empleador: SIS 1,78 % 17.800; CCI 1.000; CEV 7.200; CRP 9.000; mutual 9.000; AFC 2,4 % 24.000.
    expect([line(o, 'SIS_EMPLEADOR'), line(o, 'APORTE_21735_CCI'), line(o, 'APORTE_21735_CEV'), line(o, 'APORTE_21735_CRP'), line(o, 'MUTUAL_BASICA'), line(o, 'AFC_EMPLEADOR')]).toEqual([17800, 1000, 7200, 9000, 9000, 24000]);
    expect(o.employerCost?.toNumber()).toBe(68000);
    expect(o.blocks).toEqual([]);
  });

  it('Caso 2: Isapre 6 UF, gratificación art. 50 con tope, APV B 100.000 y cotización voluntaria A 50.000, AFP Capital', async () => {
    // Gratificación: min(25 % × 2.000.000 = 500.000; 4,75 × 553.553 / 12 = 2.629.376,75 / 12 = 219.114,73) = 219.115.
    // Imponible 2.219.115. AFP 221.911,5 → 221.912; comisión 1,44 % 31.955; salud 7 % 155.338; plan 6 × 41.247,63 = 247.486
    // → adicional 92.148; AFC 0,6 % 13.315. Tributable 2.219.115 − 221.912 − 31.955 − 155.338 − 13.315 − 100.000 (APV B) = 1.696.595 = 23,51 UTM:
    // impuesto 1.696.595 × 0,04 − 0,54 × 72.151 = 67.863,80 − 38.961,54 = 28.902. Líquido 1.525.545.
    const o = await run({ salary: [{ monthly: 2000000, from: '2026-01-01', to: null }], gratification: 'ART_50', afp: AFP_CAPITAL, health: ISAPRE, planUf: 6, apv: [{ regime: 'B', amount: 100000 }, { regime: 'A', amount: 50000, type: 'COTIZACION_VOLUNTARIA' }] });
    expect([line(o, 'GRATIFICACION'), line(o, 'AFP'), line(o, 'AFP_COMISION'), line(o, 'SALUD'), line(o, 'SALUD_ADICIONAL'), line(o, 'AFC'), line(o, 'APV_B'), line(o, 'APV_A'), line(o, 'IMPUESTO_UNICO')])
      .toEqual([219115, 221912, 31955, 155338, 92148, 13315, 100000, 50000, 28902]);
    expect(o.totals.netAmount.toNumber()).toBe(1525545);
  });

  it('Caso 3: $6.000.000 con gratificación: topes AFP/salud 90 UF y AFC 135,2 UF; impuesto en cuarto tramo', async () => {
    // Imponible 6.000.000 + 219.115 = 6.219.115; tope 90 × 41.247,63 = 3.712.287; AFP 371.229; comisión 21.531; salud 259.860.
    // Tope AFC 135,2 × 41.247,63 = 5.576.680 → AFC 33.460. Tributable 5.533.035 = 76,69 UTM:
    // impuesto 5.533.035 × 0,23 − 11,14 × 72.151 = 1.272.598,05 − 803.762,14 = 468.835,91 → 468.836. Líquido 5.064.199.
    const o = await run({ salary: [{ monthly: 6000000, from: '2026-01-01', to: null }], gratification: 'ART_50' });
    expect(o.totals.totalPensionable.toNumber()).toBe(3712287);
    expect([line(o, 'AFP'), line(o, 'AFP_COMISION'), line(o, 'SALUD'), line(o, 'AFC'), line(o, 'IMPUESTO_UNICO')]).toEqual([371229, 21531, 259860, 33460, 468836]);
    expect(o.totals.netAmount.toNumber()).toBe(5064199);
  });

  it('Caso 4: cambio de renta el 16-10 ($1.000.000 → $1.300.000): 15 + 15 días comerciales', async () => {
    // 1.000.000 × 15/30 = 500.000 + 1.300.000 × 15/30 = 650.000 = 1.150.000. AFP 115.000; comisión 6.670; salud 80.500;
    // AFC 6.900. Tributable 940.930 = 13,04 UTM → exento. Líquido 940.930.
    const o = await run({ salary: [{ monthly: 1000000, from: '2026-01-01', to: '2026-10-15' }, { monthly: 1300000, from: '2026-10-16', to: null }] });
    expect(o.lines.filter((l) => l.conceptCode === 'SUELDO_BASE').map((l) => l.amount.toNumber())).toEqual([500000, 650000]);
    expect(o.totals.netAmount.toNumber()).toBe(940930);
  });

  it('Caso 5: plazo fijo con ingreso el 16-10 ($800.000, 15 días): AFC trabajador 0 %, empleador 3 %', async () => {
    // 800.000 × 15/30 = 400.000. AFP 40.000; comisión 2.320; salud 28.000; AFC 0; empleador AFC 12.000. Líquido 329.680.
    const o = await run({ salary: [{ monthly: 800000, from: '2026-10-16', to: null }], type: PF, from: '2026-10-16' });
    expect([line(o, 'SUELDO_BASE'), line(o, 'AFC'), line(o, 'AFC_EMPLEADOR')]).toEqual([400000, 0, 12000]);
    expect(o.totals.netAmount.toNumber()).toBe(329680);
  });

  it('Sin valores supuestos: parámetro obligatorio faltante bloquea el definitivo con su motivo', async () => {
    const o = await run({ salary: [{ monthly: 1000000, from: '2026-01-01', to: null }], missing: ['MUTUAL_SANNA_PCT'] });
    expect(o.blocks?.some((b) => /MUTUAL_SANNA_PCT/.test(b))).toBe(true);
    expect(line(o, 'MUTUAL_SANNA')).toBe(0);
    expect(o.totals.netAmount.toNumber()).toBe(818200); // el líquido no se altera
  });

  it('Antigüedad ≥ 11 años con tasa AFC de 11 años no aprobada: bloqueado', async () => {
    const o = await run({ salary: [{ monthly: 1000000, from: '2014-01-01', to: null }], start: '2014-01-01' });
    expect(o.blocks?.some((b) => /AFC_TRABAJADOR_INDEFINIDO_11_ANIOS_PCT/.test(b))).toBe(true);
  });
});
