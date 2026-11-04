/**
 * PARAM-VIG-01 — Vigencias prolongadas de parámetros legales y topes previsionales (pruebas críticas, herméticas).
 *
 * El motor se ejecuta con el RESOLVEDOR REAL (LegalParameterResolverService) sobre versiones en memoria,
 * para probar la selección por vigencia tal como en producción.
 *
 * Valores (hechos, versiones aprobadas de la base gpr): SIS 1,78 % y CEV 0,72 % desde 2026-08-01;
 * CCI 0,1 % y CRP 0,9 % (total 3,5 %); topes 90 UF y 135,2 UF; AFP 10 %; comisiones 1,44 % y 0,58 %;
 * salud 7 %; AFC 0,6 % / 2,4 %; Ley 16.744 básica 0,9 %; UF 31-10-2026 $41.247,63; UTM nov. $72.440.
 * HIPOTÉTICOS (solo prueban el mecanismo, no son valores oficiales): UF de fin de mes posteriores a
 * octubre 2026 ($41.300 / $41.500), UTM posteriores a noviembre 2026, SIS 1,62 % y CEV 0,88 % desde
 * 2027-04-01, comisión 0,49 % desde 2027-01-01, SANNA y adicional en 0 %.
 */
import { Prisma } from '../generated/prisma/client.js';
import { LegalParameterResolverService } from './legal-parameter-resolver.service.js';
import { LegalParametersService } from './legal-parameters.service.js';
import { assertNotDuplicate, LegalParameterRuleError, validityStatus, type StatusVersion } from './rules.js';
import { natureOf, getDefinition } from './catalog.js';
import { PayrollEngineService } from '../payroll-engine/payroll-engine.service.js';
import type { CalcContext, Outcome } from '../payroll-run/calculation-types.js';

const D = (v: string | number) => new Prisma.Decimal(v);
const day = (d: string) => new Date(`${d}T00:00:00.000Z`);

interface Row extends StatusVersion {
  parameterCode: string; scopeKey: string; periodicity: 'DAILY' | 'MONTHLY' | 'RANGE'; sourceName: string | null; sourceUrl: string | null;
  taxBrackets?: Array<{ fromUtm: Prisma.Decimal; toUtm: Prisma.Decimal | null; factor: Prisma.Decimal; deductionUtm: Prisma.Decimal }>;
}
let seq = 0;
const row = (code: string, value: string | null, from: string, to: string | null = null, extra: Partial<Row> = {}): Row => ({
  id: `${code}-${++seq}`, parameterCode: code, scopeKey: 'GLOBAL', version: seq, status: 'APPROVED', isExample: false, periodicity: 'RANGE',
  numericValue: value === null ? null : D(value), effectiveFrom: day(from), effectiveTo: to ? day(to) : null, sourceName: 'fuente', sourceUrl: 'https://x', ...extra,
});

const NORMATIVA = [['0', '13.5', '0', '0'], ['13.5', '30', '0.04', '0.54'], ['30', '50', '0.08', '1.74'], ['50', '70', '0.135', '4.49'], ['70', '90', '0.23', '11.14'], ['90', '120', '0.304', '17.8'], ['120', '310', '0.35', '23.32'], ['310', null, '0.4', '38.82']]
  .map(([f, t, k, r]) => ({ fromUtm: D(f!), toUtm: t === null ? null : D(t), factor: D(k!), deductionUtm: D(r!) }));
const AFP_A = 'afp-capital', AFP_B = 'afp-modelo';

/** Repositorio central: UNA versión por tasa (vigencia abierta) y valores periódicos por día/mes. */
function baseRepository(): Row[] {
  const rows: Row[] = [
    row('TOPE_IMPONIBLE_AFP_SALUD_UF', '90', '2026-02-01'), row('TOPE_IMPONIBLE_AFC_UF', '135.2', '2026-02-01'),
    row('AFP_COTIZACION_OBLIGATORIA_PCT', '10', '2026-01-01'), row('SALUD_COTIZACION_PCT', '7', '2026-01-01'),
    row('AFP_COMISION_PCT', '1.44', '2026-10-01', null, { scopeKey: `AFP:${AFP_A}` }), row('AFP_COMISION_PCT', '0.58', '2026-10-01', null, { scopeKey: `AFP:${AFP_B}` }),
    row('AFC_TRABAJADOR_INDEFINIDO_PCT', '0.6', '2026-01-01'), row('AFC_EMPLEADOR_INDEFINIDO_PCT', '2.4', '2026-01-01'),
    row('SIS_TASA_PCT', '1.78', '2026-08-01'), row('APORTE_EMPLEADOR_21735_CEV_PCT', '0.72', '2026-08-01'),
    row('APORTE_EMPLEADOR_21735_CCI_PCT', '0.1', '2026-08-01'), row('APORTE_EMPLEADOR_21735_CRP_PCT', '0.9', '2026-08-01'),
    row('APORTE_EMPLEADOR_21735_TOTAL_PCT', '3.5', '2026-08-01'),
    row('MUTUAL_COTIZACION_BASICA_PCT', '0.9', '2026-01-01'), row('MUTUAL_SANNA_PCT', '0', '2020-01-01'),
    row('MUTUAL_COTIZACION_ADICIONAL_PCT', '0', '2026-01-01', null, { scopeKey: 'LEGAL_ENTITY:le' }),
    row('IUSC_TABLA_MENSUAL', null, '2026-01-01', null, { taxBrackets: NORMATIVA }),
  ];
  // UF solo del último día de cada mes (lo que exigen los topes) y UTM por mes.
  const ufEom: Record<string, string> = { '2026-10-31': '41247.63' };
  const months: string[] = [];
  for (let y = 2026, m = 8; y < 2028 || m <= 8; m === 12 ? (y++, (m = 1)) : m++) months.push(`${y}-${String(m).padStart(2, '0')}`);
  for (const ym of months) {
    const [y, m] = ym.split('-').map(Number);
    const eom = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    rows.push(row('UF', ufEom[eom] ?? (ym <= '2027-06' ? '41300' : '41500'), eom, eom, { periodicity: 'DAILY' }));
    rows.push(row('UTM', ym === '2026-11' ? '72440' : '72500', `${ym}-01`, eom, { periodicity: 'MONTHLY' }));
  }
  return rows;
}

function engine(rows: Row[]) {
  const prisma = {
    legalParameter: {
      findMany: async ({ where }: { where: { parameterCode: string; scopeKey: string } }) => rows.filter((r) => r.parameterCode === where.parameterCode && r.scopeKey === where.scopeKey).sort((a, b) => a.version - b.version),
      findFirst: async ({ where }: { where: { parameterCode: string; effectiveFrom: { lte: Date } } }) =>
        rows.find((r) => r.parameterCode === where.parameterCode && r.status === 'APPROVED' && r.effectiveFrom <= where.effectiveFrom.lte && (!r.effectiveTo || r.effectiveTo >= where.effectiveFrom.lte)) ?? null,
    },
    contractType: { findUnique: async () => ({ code: 'INDEFINIDO' }) },
    healthInstitution: { findUnique: async () => ({ type: 'FONASA' }) },
    calculationProcedureVersion: { findFirst: async () => null, findUnique: async () => null },
    payrollFormula: { findMany: async () => [] },
    payrollSequencePlan: { findFirst: async () => null },
    payrollConcept: { findUnique: async () => null },
    payrollAccumulator: { findMany: async () => [] },
  };
  const resolver = new LegalParameterResolverService(prisma as never);
  return { prisma, resolver };
}

const reading = (kind: string, value: unknown, validFrom = '2026-01-01', recordId = 'r') =>
  ({ itemCode: '', value: { kind, value }, validFrom, validTo: null, recordId, recordedAt: new Date(), origin: 'CONTRACT', sourceTable: null, sourceId: null, sourceEventId: null });

async function calculate(rows: Row[], month: string, salary: number, afp = AFP_A) {
  const { prisma, resolver } = engine(rows);
  const reader = {
    payrollInputs: async () => [], instances: async () => [], pensionSavings: async () => [],
    segments: async (item: string) => (item === 'CTR.SUELDO_BASE' ? [reading('numeric', String(salary), '2026-01-01', 'seg0')] : []),
  };
  const svc = new PayrollEngineService(prisma as never, reader as never, resolver, { resolve: async () => ({ regime: 'CODIGO_TRABAJO', implemented: true }) } as never);
  const [y, m] = month.split('-').map(Number);
  const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const ctx: CalcContext = {
    process: { id: 'p', legalEntityId: 'le', laborRegimeId: 'ct', type: 'REGULAR' }, laborRegime: { code: 'CODIGO_TRABAJO', engineRegime: 'CODIGO_TRABAJO' },
    period: { payrollPeriodId: month, year: y, month: m, start: `${month}-01`, end }, employeeId: 'e',
    contracts: [{ contractId: 'k', from: `${month}-01`, to: end, values: { 'CTR.SUELDO_BASE': reading('numeric', String(salary)), 'CTR.CALIDAD': reading('ref', 'ind'), 'CTR.FECHA_INICIO': reading('date', '2026-01-01') } as never }],
    employee: { 'PRE.AFP': reading('ref', afp), 'SAL.INSTITUCION': reading('ref', 'fonasa') } as never,
    asOf: new Date(),
  };
  const out = await svc.calculate(ctx);
  if (out.kind !== 'CALCULATED') throw new Error(`${out.kind}: ${(out as { message: string }).message}`);
  return out as Extract<Outcome, { kind: 'CALCULATED' }>;
}
const amounts = (o: Extract<Outcome, { kind: 'CALCULATED' }>) => Object.fromEntries(o.lines.map((l) => [l.conceptCode, l.amount.toString()]));
const pct = (base: number, rate: string) => D(base).times(rate).dividedBy(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toString();
const ct03 = (o: Extract<Outcome, { kind: 'CALCULATED' }>) =>
  (o.trace as unknown as { algorithms: Array<{ code: string; version: number; rules?: Array<Record<string, unknown>> }> }).algorithms.find((a) => a.code === 'CT-03')!;

// ---------------------------------------------------------------------------
describe('Topes previsionales (CT-03 v2) — caso noviembre 2026, $5.450.000', () => {
  it('sobre el tope: AFP, comisión, salud, SIS, Ley 21.735 y Ley 16.744 sobre 90 UF; AFC sin topar (bajo 135,2 UF)', async () => {
    const o = await calculate(baseRepository(), '2026-11', 5450000);
    const cap = 3717000; // 90 × UF 30-11-2026 HIPOTÉTICA 41.300
    const a = amounts(o);
    expect(a).toMatchObject({
      AFP: '371700', AFP_COMISION: pct(cap, '1.44'), SALUD: '260190',
      AFC: '32700', AFC_EMPLEADOR: '130800',
      SIS_EMPLEADOR: pct(cap, '1.78'), APORTE_21735_CCI: '3717', APORTE_21735_CEV: pct(cap, '0.72'), APORTE_21735_CRP: '33453', MUTUAL_BASICA: '33453',
    });
    expect(a.AFP_COMISION).toBe('53525');
    expect(ct03(o)).toMatchObject({ version: 2 });
    expect(ct03(o).rules![0]).toMatchObject({ ufDate: '2026-11-30', uf: '41300', caps: { afpSalud: '3717000', afc: '5583760' }, bases: { imponibleSinTope: '5450000', afp: '3717000', salud: '3717000', sisLey21735Ley16744: '3717000', afcPorContrato: { k: '5450000' } } });
    // Base tributable con las cotizaciones topadas: 5.450.000 − 371.700 − 53.525 − 260.190 − 32.700.
    expect((o.trace as unknown as { algorithms: Array<{ code: string; rules?: Array<{ base: string }> }> }).algorithms.find((x) => x.code === 'CT-08')!.rules![0].base).toBe('4731885');
    expect(o.totals!.totalPensionable.toString()).toBe('3717000');
    expect(o.totals!.netAmount.toString()).toBe(D(5450000).minus(371700).minus(53525).minus(260190).minus(32700).minus(a.IMPUESTO_UNICO).toString());
    expect(o.blocks ?? []).toEqual([]);
  });

  it('el caso reportado (todo sobre $5.450.000) ya no se reproduce', async () => {
    const a = amounts(await calculate(baseRepository(), '2026-11', 5450000));
    expect(a.AFP).not.toBe('545000');
    expect(a.AFP_COMISION).not.toBe('78480');
    expect(a.SALUD).not.toBe('381500');
    expect(a.MUTUAL_BASICA).not.toBe('49050');
    expect(a.APORTE_21735_CRP).not.toBe('49050');
    expect(a.APORTE_21735_CCI).not.toBe('5450');
  });

  it('sin UF del 30-11: bloquea y NO usa la remuneración sin tope (ninguna cotización topada ni impuesto)', async () => {
    const rows = baseRepository().filter((r) => !(r.parameterCode === 'UF' && r.effectiveFrom.toISOString().startsWith('2026-11-30')));
    const o = await calculate(rows, '2026-11', 5450000);
    const a = amounts(o);
    for (const c of ['AFP', 'AFP_COMISION', 'SALUD', 'AFC', 'AFC_EMPLEADOR', 'SIS_EMPLEADOR', 'APORTE_21735_CCI', 'APORTE_21735_CEV', 'APORTE_21735_CRP', 'MUTUAL_BASICA', 'IMPUESTO_UNICO']) expect(a[c]).toBeUndefined();
    expect(o.blocks!.some((b) => /Topes imponibles: falta el parámetro legal UF vigente al 2026-11-30/.test(b))).toBe(true);
    expect((o.trace as { notes: string[] }).notes.some((n) => /no se usa la remuneración sin tope/.test(n))).toBe(true);
  });

  it('bajo el tope ($1.500.000): bases sin topar, iguales a la remuneración', async () => {
    const a = amounts(await calculate(baseRepository(), '2026-11', 1500000));
    expect(a).toMatchObject({ AFP: '150000', AFP_COMISION: '21600', SALUD: '105000', AFC: '9000', SIS_EMPLEADOR: '26700', APORTE_21735_CEV: '10800', MUTUAL_BASICA: '13500' });
  });

  it('sobre ambos topes ($7.000.000): AFC topado en 135,2 UF', async () => {
    const o = await calculate(baseRepository(), '2026-11', 7000000);
    expect(amounts(o)).toMatchObject({ AFP: '371700', AFC: pct(5583760, '0.6'), AFC_EMPLEADOR: pct(5583760, '2.4') });
  });

  it('octubre 2026 con la UF oficial del 31-10 ($41.247,63): tope $3.712.287', async () => {
    const o = await calculate(baseRepository(), '2026-10', 5450000);
    expect(amounts(o)).toMatchObject({ AFP: '371229', SALUD: '259860' });
    expect(ct03(o).rules![0]).toMatchObject({ caps: { afpSalud: '3712287' } });
  });
});

// ---------------------------------------------------------------------------
describe('Vigencia prolongada en el motor (repositorio central versionado)', () => {
  it('SIS 1,78 % registrado UNA vez rige 24 meses consecutivos (2026-08 a 2028-07) sin registros mensuales', async () => {
    const rows = baseRepository();
    expect(rows.filter((r) => r.parameterCode === 'SIS_TASA_PCT')).toHaveLength(1);
    const ids = new Set<string>();
    for (let y = 2026, m = 8, n = 0; n < 24; n++, m === 12 ? (y++, (m = 1)) : m++) {
      const ym = `${y}-${String(m).padStart(2, '0')}`;
      const o = await calculate(rows, ym, 1500000);
      expect(amounts(o).SIS_EMPLEADOR).toBe('26700');
      expect((o.blocks ?? []).filter((b) => /SIS|21\.735/.test(b))).toEqual([]);
      const ct10 = (o.trace as unknown as { algorithms: Array<{ code: string; parameters: Array<{ code: string; id: string }> }> }).algorithms.find((a) => a.code === 'CT-10')!;
      ids.add(ct10.parameters.find((p) => p.code === 'SIS_TASA_PCT')!.id);
    }
    expect(ids.size).toBe(1);
  });

  it('cambio de tasa a mitad de año: la nueva versión cierra la anterior; marzo conserva 1,78 % y abril usa 1,62 % (SIS + CEV = 2,5 %)', async () => {
    const rows = baseRepository();
    const sis = rows.find((r) => r.parameterCode === 'SIS_TASA_PCT')!, cev = rows.find((r) => r.parameterCode === 'APORTE_EMPLEADOR_21735_CEV_PCT')!;
    sis.effectiveTo = day('2027-03-31'); cev.effectiveTo = day('2027-03-31');
    rows.push(row('SIS_TASA_PCT', '1.62', '2027-04-01'), row('APORTE_EMPLEADOR_21735_CEV_PCT', '0.88', '2027-04-01'));
    const mar = amounts(await calculate(rows, '2027-03', 1500000)), apr = amounts(await calculate(rows, '2027-04', 1500000));
    expect([mar.SIS_EMPLEADOR, mar.APORTE_21735_CEV]).toEqual(['26700', '10800']);
    expect([apr.SIS_EMPLEADOR, apr.APORTE_21735_CEV]).toEqual(['24300', '13200']);
    expect(D(apr.SIS_EMPLEADOR).plus(apr.APORTE_21735_CEV).toString()).toBe(D(mar.SIS_EMPLEADOR).plus(mar.APORTE_21735_CEV).toString());
  });

  it('coexistencia: UF diaria, UTM mensual y tasas de vigencia prolongada en el mismo cálculo', async () => {
    const o = await calculate(baseRepository(), '2027-05', 3000000);
    const used = (o.trace as unknown as { algorithms: Array<{ code: string; parameters: Array<{ code: string }> }> }).algorithms.flatMap((a) => a.parameters.map((p) => p.code));
    for (const c of ['UF', 'UTM', 'IUSC_TABLA_MENSUAL', 'SIS_TASA_PCT', 'TOPE_IMPONIBLE_AFP_SALUD_UF', 'AFP_COMISION_PCT']) expect(used).toContain(c);
    expect(o.blocks ?? []).toEqual([]);
  });

  it('cambio de AFP: la comisión se toma del ámbito de la AFP vigente; un cambio de comisión de una AFP no afecta a otra', async () => {
    const rows = baseRepository();
    rows.find((r) => r.scopeKey === `AFP:${AFP_B}`)!.effectiveTo = day('2026-12-31');
    rows.push(row('AFP_COMISION_PCT', '0.49', '2027-01-01', null, { scopeKey: `AFP:${AFP_B}` }));
    expect(amounts(await calculate(rows, '2026-12', 1000000, AFP_A)).AFP_COMISION).toBe('14400');
    expect(amounts(await calculate(rows, '2026-12', 1000000, AFP_B)).AFP_COMISION).toBe('5800');
    expect(amounts(await calculate(rows, '2027-01', 1000000, AFP_B)).AFP_COMISION).toBe('4900');
    expect(amounts(await calculate(rows, '2027-01', 1000000, AFP_A)).AFP_COMISION).toBe('14400');
  });

  it('Ley 21.735: cada componente una sola vez (SIS incluido) y sin aplicar el total de control', async () => {
    const o = await calculate(baseRepository(), '2026-12', 2000000);
    const codes = o.lines.map((l) => l.conceptCode);
    for (const c of ['SIS_EMPLEADOR', 'APORTE_21735_CCI', 'APORTE_21735_CEV', 'APORTE_21735_CRP']) expect(codes.filter((x) => x === c)).toHaveLength(1);
    expect(codes.some((c) => /TOTAL|SIS_CEV/.test(c))).toBe(false);
    const a = amounts(o);
    expect(D(a.SIS_EMPLEADOR).plus(a.APORTE_21735_CCI).plus(a.APORTE_21735_CEV).plus(a.APORTE_21735_CRP).toString()).toBe('70000'); // 3,5 % de 2.000.000
  });

  it('sin SIS vigente: bloquea el definitivo con mensaje claro (no se calcula con un valor supuesto)', async () => {
    const rows = baseRepository();
    rows.find((r) => r.parameterCode === 'SIS_TASA_PCT')!.effectiveTo = day('2026-10-31');
    const o = await calculate(rows, '2026-11', 1500000);
    expect(amounts(o).SIS_EMPLEADOR).toBeUndefined();
    expect(o.blocks!.some((b) => /SIS \(empleador\): falta el parámetro legal SIS_TASA_PCT vigente al 2026-11-30 .*vencida/.test(b))).toBe(true);
  });

  it('liquidación histórica: aprobar versiones futuras no altera el recálculo de un período anterior', async () => {
    const before = amounts(await calculate(baseRepository(), '2026-10', 5450000));
    const rows = baseRepository();
    rows.find((r) => r.parameterCode === 'SIS_TASA_PCT')!.effectiveTo = day('2027-03-31');
    rows.push(row('SIS_TASA_PCT', '1.62', '2027-04-01'));
    expect(amounts(await calculate(rows, '2026-10', 5450000))).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
describe('Estado de vigencia (mantenedor)', () => {
  const st = (code: string, versions: Row[], on: string) => {
    const def = getDefinition(code)!;
    return validityStatus({ periodicity: def.periodicity, ...natureOf(def) }, versions, day(on));
  };
  it('clasificación A/B/C/D', () => {
    expect(['UF', 'UTM', 'SIS_TASA_PCT', 'AFP_COMISION_PCT', 'MUTUAL_COTIZACION_BASICA_PCT', 'TOPE_IMPONIBLE_AFP_SALUD_UF', 'IMM_GENERAL', 'APORTE_EMPLEADOR_21735_CEV_PCT', 'IUSC_TABLA_MENSUAL'].map((c) => natureOf(getDefinition(c)!).nature))
      .toEqual(['PERIODICO', 'PERIODICO', 'PROLONGADO', 'PROLONGADO', 'PROLONGADO', 'ANUAL', 'ANUAL', 'GRADUAL', 'PROLONGADO']);
  });
  it('una tasa abierta de 24 meses no requiere actualización en ningún mes', () => {
    const v = [row('SIS_TASA_PCT', '1.78', '2026-08-01')];
    for (const on of ['2026-08-15', '2027-03-01', '2028-07-31']) expect(st('SIS_TASA_PCT', v, on)).toMatchObject({ needsUpdate: [], current: { version: v[0].version } });
  });
  it('término próximo sin sucesor: aviso; con sucesor aprobado: sin aviso y la futura se informa', () => {
    const a = row('SIS_TASA_PCT', '1.78', '2026-08-01', '2026-11-30');
    expect(st('SIS_TASA_PCT', [a], '2026-11-04').needsUpdate.map((n) => n.reason)).toEqual(['VENCE']);
    const b = row('SIS_TASA_PCT', '1.62', '2026-12-01');
    const s = st('SIS_TASA_PCT', [a, b], '2026-11-04');
    expect(s.needsUpdate).toEqual([]);
    expect(s.future.map((f) => f.version)).toEqual([b.version]);
    expect(st('SIS_TASA_PCT', [a, b], '2027-01-10')).toMatchObject({ current: { version: b.version }, history: [{ version: a.version }] });
  });
  it('anual: aviso de revisión a los 12 meses, sin vencer (sigue vigente)', () => {
    const t = [row('TOPE_IMPONIBLE_AFP_SALUD_UF', '90', '2026-02-01')];
    expect(st('TOPE_IMPONIBLE_AFP_SALUD_UF', t, '2026-11-04').needsUpdate).toEqual([]);
    const s = st('TOPE_IMPONIBLE_AFP_SALUD_UF', t, '2027-02-01');
    expect(s.current).not.toBeNull();
    expect(s.needsUpdate.map((n) => [n.reason, n.blocking])).toEqual([['REVISION_ANUAL', false]]);
  });
  it('sin vigente: bloqueante; brecha entre versiones: aviso', () => {
    const a = row('SIS_TASA_PCT', '1.78', '2026-08-01', '2026-10-31'), b = row('SIS_TASA_PCT', '1.62', '2027-01-01');
    expect(st('SIS_TASA_PCT', [a, b], '2026-11-04').needsUpdate.map((n) => [n.reason, n.blocking])).toEqual([['SIN_VIGENTE', true], ['BRECHA', false]]);
  });
  it('UF: avisa si falta el valor del último día del mes (topes)', () => {
    const uf = [row('UF', '41295.46', '2026-11-04', '2026-11-04', { periodicity: 'DAILY' })];
    expect(st('UF', uf, '2026-11-04').needsUpdate.map((n) => n.reason)).toEqual(['PERIODO_PENDIENTE']);
  });
});

describe('Registro sin duplicados', () => {
  const sis = row('SIS_TASA_PCT', '1.78', '2026-08-01');
  it('el mismo valor ya vigente no se registra otra vez (p. ej. una "versión de noviembre")', () => {
    expect(() => assertNotDuplicate('RANGE', [sis], D('1.78'), day('2026-11-01'))).toThrow(/ya está vigente en la versión v\d+ desde 2026-08-01 \(vigencia abierta\)/);
  });
  it('el mismo valor a continuación de una versión cerrada: se pide extender, no duplicar', () => {
    const closed = row('SIS_TASA_PCT', '1.78', '2026-08-01', '2026-10-31');
    expect(() => assertNotDuplicate('RANGE', [closed], D('1.78'), day('2026-11-01'))).toThrow(/extienda su vigencia/);
  });
  it('un valor distinto (cambio legal) sí se registra; los diarios/mensuales no se evalúan', () => {
    expect(() => assertNotDuplicate('RANGE', [sis], D('1.62'), day('2027-04-01'))).not.toThrow();
    expect(() => assertNotDuplicate('DAILY', [sis], D('1.78'), day('2026-11-01'))).not.toThrow();
  });
  it('es un error de regla (400), no de base', () => {
    expect(() => assertNotDuplicate('RANGE', [sis], D('1.78'), day('2026-09-01'))).toThrow(LegalParameterRuleError);
  });
});

// ---------------------------------------------------------------------------
// Servicio: aprobación en bloque SIS + CEV y término de vigencia (base en memoria).
// ---------------------------------------------------------------------------
type Mem = Record<string, unknown> & { id: string };
function matches(r: Mem, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([k, cond]) => {
    if (cond === undefined) return true;
    if (k === 'OR') return (cond as Record<string, unknown>[]).some((c) => matches(r, c));
    const v = r[k];
    if (cond === null) return v === null || v === undefined;
    if (cond instanceof Date) return v instanceof Date && v.getTime() === cond.getTime();
    if (typeof cond === 'object') {
      const c = cond as { not?: unknown; lte?: Date; gte?: Date; gt?: Date; in?: unknown[] };
      if ('not' in c && v === c.not) return false;
      if (c.lte && !(v instanceof Date && v.getTime() <= c.lte.getTime())) return false;
      if (c.gte && !(v instanceof Date && v.getTime() >= c.gte.getTime())) return false;
      if (c.gt && !(v instanceof Date && v.getTime() > c.gt.getTime())) return false;
      if (c.in && !c.in.includes(v)) return false;
      return true;
    }
    return v === cond;
  });
}
function store() {
  const rows: Mem[] = [];
  const db = {
    legalParameter: {
      findUnique: async ({ where }: { where: { id: string } }) => { const r = rows.find((p) => p.id === where.id); return r ? { ...r, taxBrackets: [] } : null; },
      findFirst: async ({ where }: { where: Record<string, unknown> }) => rows.find((p) => matches(p, where)) ?? null,
      findMany: async ({ where }: { where: Record<string, unknown> }) => rows.filter((p) => matches(p, where)),
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => { const r = rows.find((p) => p.id === where.id)!; Object.assign(r, data); return { ...r, taxBrackets: [] }; },
    },
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
  };
  const add = (id: string, code: string, value: string, from: string, to: string | null, status = 'APPROVED') =>
    rows.push({ id, parameterCode: code, scopeKey: 'GLOBAL', laborRegimeId: null, version: rows.length + 1, status, periodicity: 'RANGE', isExample: false, normativeStatus: 'VERIFIED', numericValue: D(value), effectiveFrom: day(from), effectiveTo: to ? day(to) : null, sourceName: 'SP', sourceUrl: 'https://x', lockedThrough: null });
  for (const [c, v] of [['APORTE_EMPLEADOR_21735_TOTAL_PCT', '3.5'], ['APORTE_EMPLEADOR_21735_CCI_PCT', '0.1'], ['SIS_TASA_PCT', '1.78'], ['APORTE_EMPLEADOR_21735_CEV_PCT', '0.72'], ['APORTE_EMPLEADOR_21735_CRP_PCT', '0.9']] as const) add(`${c}-1`, c, v, '2026-08-01', null);
  return { rows, svc: new LegalParametersService(db as never) };
}

describe('Aprobación de una nueva vigencia', () => {
  it('SIS y CEV que cambian juntos: aprobar solo uno rompe el 3,5 %; en bloque se aprueban y cierran las anteriores el día previo', async () => {
    const s = store();
    s.rows.push({ ...s.rows.find((r) => r.id === 'SIS_TASA_PCT-1')!, id: 'sis-2', version: 9, status: 'DRAFT', numericValue: D('1.62'), effectiveFrom: day('2027-04-01') });
    s.rows.push({ ...s.rows.find((r) => r.id === 'APORTE_EMPLEADOR_21735_CEV_PCT-1')!, id: 'cev-2', version: 9, status: 'DRAFT', numericValue: D('0.88'), effectiveFrom: day('2027-04-01') });
    await expect(s.svc.approve('sis-2', 'admin')).rejects.toThrow(/inconsistente al 2027-04-01/);
    // El rechazo no deja cambios a medias (en la base real la transacción se revierte; aquí se restaura).
    s.rows.find((r) => r.id === 'SIS_TASA_PCT-1')!.effectiveTo = null;
    s.rows.find((r) => r.id === 'sis-2')!.status = 'DRAFT';
    await s.svc.approveMany(['sis-2', 'cev-2'], 'admin');
    expect(s.rows.find((r) => r.id === 'SIS_TASA_PCT-1')!.effectiveTo).toEqual(day('2027-03-31'));
    expect(s.rows.find((r) => r.id === 'APORTE_EMPLEADOR_21735_CEV_PCT-1')!.effectiveTo).toEqual(day('2027-03-31'));
    expect(s.rows.filter((r) => r.status === 'APPROVED' && r.parameterCode === 'SIS_TASA_PCT').map((r) => String(r.numericValue))).toEqual(['1.78', '1.62']);
  });

  it('término de vigencia: retirar un término artificial deja la tasa abierta; no se permite traslapar una versión posterior', async () => {
    const s = store();
    s.rows.find((r) => r.id === 'SIS_TASA_PCT-1')!.effectiveTo = day('2026-10-31');
    s.rows.find((r) => r.id === 'APORTE_EMPLEADOR_21735_CEV_PCT-1')!.effectiveTo = day('2026-10-31');
    await s.svc.setValidityEnd('SIS_TASA_PCT-1', null, 'término artificial', 'admin');
    await s.svc.setValidityEnd('APORTE_EMPLEADOR_21735_CEV_PCT-1', null, 'término artificial', 'admin');
    expect(s.rows.find((r) => r.id === 'SIS_TASA_PCT-1')!.effectiveTo).toBeNull();
    s.rows.push({ ...s.rows.find((r) => r.id === 'SIS_TASA_PCT-1')!, id: 'sis-fut', version: 7, numericValue: D('1.62'), effectiveFrom: day('2027-04-01'), effectiveTo: null });
    await expect(s.svc.setValidityEnd('sis-fut', '2027-03-01', 'x', 'admin')).rejects.toThrow(/anterior al inicio/);
    s.rows.find((r) => r.id === 'SIS_TASA_PCT-1')!.effectiveTo = day('2027-03-31');
    await expect(s.svc.setValidityEnd('SIS_TASA_PCT-1', null, 'x', 'admin')).rejects.toThrow(/traslaparía con la versión aprobada v7/);
    await expect(s.svc.setValidityEnd('SIS_TASA_PCT-1', null, ' ', 'admin')).rejects.toThrow(/motivo/);
  });
});

// ---------------------------------------------------------------------------
// Alta simple: valor + vigencia desde; fuente del catálogo; aprobado en un paso.
// ---------------------------------------------------------------------------
function simpleStore() {
  const s = store();
  const db = (s.svc as unknown as { prisma: Record<string, Record<string, unknown>> }).prisma;
  db.legalParameter.create = async ({ data }: { data: Record<string, unknown> }) => { const r = { id: `new-${s.rows.length + 1}`, normativeStatus: 'UNVERIFIED', lockedThrough: null, laborRegimeId: null, ...data } as Mem; s.rows.push(r); return { ...r, taxBrackets: [] }; };
  db.legalParameter.delete = async ({ where }: { where: { id: string } }) => { const i = s.rows.findIndex((r) => r.id === where.id); return s.rows.splice(i, 1)[0]; };
  db.taxBracket = { deleteMany: async () => ({ count: 0 }) };
  const first = db.legalParameter.findFirst as (a: { where: Record<string, unknown>; orderBy?: unknown }) => Promise<Mem | null>;
  db.legalParameter.findFirst = async (a: { where: Record<string, unknown>; orderBy?: { version?: string } }) =>
    a.orderBy?.version ? [...s.rows].filter((r) => matches(r, a.where)).sort((x, y) => Number(y.version) - Number(x.version))[0] ?? null : first(a);
  s.rows.push({ id: 'mut-1', parameterCode: 'MUTUAL_COTIZACION_BASICA_PCT', scopeKey: 'GLOBAL', laborRegimeId: null, version: 1, status: 'APPROVED', periodicity: 'RANGE', isExample: false, normativeStatus: 'VERIFIED', numericValue: D('0.9'), effectiveFrom: day('2026-01-01'), effectiveTo: null, sourceName: 'DT', sourceUrl: 'https://x', lockedThrough: null });
  return s;
}

describe('Alta simple de un parámetro fijo', () => {
  it('solo valor y fecha: queda aprobado, con fuente del catálogo, y cierra el valor anterior el día previo', async () => {
    const s = simpleStore();
    const out = await s.svc.registerAndApprove({ parameterCode: 'MUTUAL_COTIZACION_BASICA_PCT', numericValue: '0.93', effectiveFrom: '2027-01-01' } as never, 'admin');
    expect(out).toMatchObject({ status: 'APPROVED', effectiveTo: null, normativeStatus: 'VERIFIED', sourceName: 'Dirección del Trabajo / SUSESO', sourceDocument: 'Ley 16.744' });
    expect(s.rows.find((r) => r.id === 'mut-1')!.effectiveTo).toEqual(day('2026-12-31'));
  });
  it('el mismo valor ya vigente se rechaza y no deja borrador', async () => {
    const s = simpleStore();
    await expect(s.svc.registerAndApprove({ parameterCode: 'MUTUAL_COTIZACION_BASICA_PCT', numericValue: '0.9', effectiveFrom: '2027-01-01' } as never, 'admin')).rejects.toThrow(/ya está vigente/);
    expect(s.rows.filter((r) => r.parameterCode === 'MUTUAL_COTIZACION_BASICA_PCT')).toHaveLength(1);
  });
  it('si la aprobación falla (SIS sin su CEV), no queda borrador', async () => {
    const s = simpleStore();
    await expect(s.svc.registerAndApprove({ parameterCode: 'SIS_TASA_PCT', numericValue: '1.62', effectiveFrom: '2027-04-01' } as never, 'admin')).rejects.toThrow(/inconsistente/);
    expect(s.rows.some((r) => r.status === 'DRAFT')).toBe(false);
  });
  it('un término 31-12-9999 se guarda como vigencia abierta; un borrador antiguo sin fuente se verifica con la del catálogo', async () => {
    const s = simpleStore();
    const d = await s.svc.createVersion({ parameterCode: 'MUTUAL_COTIZACION_BASICA_PCT', numericValue: '0.95', effectiveFrom: '2028-01-01', effectiveTo: '9999-12-31' } as never, 'admin');
    expect(d.effectiveTo).toBeNull();
    s.rows.push({ id: 'old', parameterCode: 'MUTUAL_COTIZACION_BASICA_PCT', scopeKey: 'GLOBAL', laborRegimeId: null, version: 9, status: 'DRAFT', periodicity: 'RANGE', isExample: false, normativeStatus: 'UNVERIFIED', numericValue: D('0'), effectiveFrom: day('2029-01-01'), effectiveTo: day('9999-12-31'), sourceName: null, sourceUrl: null, sourceDocument: null, lockedThrough: null });
    const v = await s.svc.verify('old', 'admin');
    expect(v).toMatchObject({ normativeStatus: 'VERIFIED', effectiveTo: null, sourceName: 'Dirección del Trabajo / SUSESO' });
  });
});
