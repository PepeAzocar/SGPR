/**
 * Splitter (segmentación temporal del período, referencia conceptual: WPBP splits de SAP).
 *
 * Divide el período de cada contrato en segmentos contiguos, sin superposición ni días
 * duplicados, en cada fecha en que cambia un antecedente de las Clases de Datos que afecta
 * montos, elegibilidad, tiempo o imputación contable (SPLIT_TRIGGERS / SPLIT_EVENTS). Los
 * segmentos NO son liquidaciones: forman parte de la misma ejecución y la liquidación sigue
 * siendo una por colaborador y proceso (B6).
 *
 * Dos mecanismos distintos que interactúan sin confundirse:
 *  - Split temporal (CORE-SPLITTER): segmentos con sus días y condiciones vigentes. Los
 *    algoritmos que lo necesitan (CT-01 sueldo, CT-01L licencias, CORE-FORMULAS para
 *    conceptos proporcionales) calculan por segmento y consolidan UNA línea por concepto.
 *  - Distribución contable (costDistribution): reparte, después del cálculo, el monto de
 *    cada línea entre los segmentos y sus centros de costo, con resto exacto (la suma de
 *    la distribución es siempre el monto de la línea). No altera montos ni totales.
 *
 * Días computables: regla del régimen (DAY_RULES). Solo el Código del Trabajo tiene regla
 * (mes comercial de 30 días, el mismo criterio de CT-01); un régimen sin regla no tiene
 * splitter. Los días de los segmentos de un contrato se reparten de modo que su suma sea
 * exactamente los días del contrato en el período (sin días duplicados en meses de 31 días
 * ni días perdidos en febrero).
 */
import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { DataClassReader, DataReading } from '../payroll-data/data-class-reader.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { addDays, type Day } from '../payroll-data/timeline.js';
import { Dec, type CalcContract, type Decimal, type OutLine } from '../payroll-run/calculation-types.js';
import type { PayrollAlgorithm } from './algorithm.js';
import { commercialDay, COMMERCIAL_MONTH_DAYS } from './ct-rules.js';

export const SPLITTER_ALGORITHM = 'CORE-SPLITTER';

/** Efecto de un cambio sobre el cálculo: solo los que afectan algo generan corte. */
export type SplitEffect = 'MONTO' | 'TIEMPO' | 'ELEGIBILIDAD' | 'CONTABLE';

/** Antecedentes contractuales (un valor vigente por fecha) cuyo cambio genera segmento. */
export const SPLIT_TRIGGERS: Array<{ itemCode: string; label: string; effects: SplitEffect[] }> = [
  { itemCode: 'CTR.SUELDO_BASE', label: 'Sueldo base', effects: ['MONTO'] },
  { itemCode: 'CTR.JORNADA_SEMANAL', label: 'Jornada semanal', effects: ['MONTO', 'ELEGIBILIDAD'] },
  { itemCode: 'CTR.CALIDAD', label: 'Tipo de contrato', effects: ['ELEGIBILIDAD'] },
  { itemCode: 'CTR.ESTAMENTO', label: 'Estamento', effects: ['ELEGIBILIDAD'] },
  { itemCode: 'CTR.POSICION', label: 'Posición', effects: ['ELEGIBILIDAD', 'CONTABLE'] },
  { itemCode: 'CTR.AREA', label: 'Área', effects: ['ELEGIBILIDAD', 'CONTABLE'] },
  { itemCode: 'CTR.CENTRO_COSTO', label: 'Centro de costo', effects: ['ELEGIBILIDAD', 'CONTABLE'] },
];

/** Hechos con fechas (multi-instancia) cuyo inicio y fin generan segmento. */
export const SPLIT_EVENTS: Array<{ itemCode: string; label: string; effects: SplitEffect[] }> = [
  { itemCode: 'LIC.MEDICA', label: 'Licencia médica', effects: ['TIEMPO'] },
];

/** Regla de días computables de un régimen. */
export interface DayRule {
  code: string;
  description: string;
  /** Días computables del mes completo. */
  monthDays: number;
  /** Días computables de [from, to] dentro de un contrato que rige desde windowFrom en el mes. */
  rangeDays(windowFrom: Day, from: Day, to: Day): number;
}

/**
 * Mes comercial de 30 días (Código del Trabajo; criterio de CT-01, pendiente de ratificación).
 * Acumulado: el día d vale min(d, 30) y el último día del mes vale 30. Un tramo [a, b] vale
 * acum(b) − acum(a − 1); el primer tramo del contrato vale acum(b) − acum(inicio) + 1, igual
 * que commercialDays: la suma de los tramos de un contrato es exactamente commercialDays.
 */
export const COMMERCIAL_30: DayRule = {
  code: 'MES_COMERCIAL_30', monthDays: COMMERCIAL_MONTH_DAYS,
  description: 'Mes comercial de 30 días: cada día vale min(día, 30) y el último día del mes vale 30',
  rangeDays(windowFrom, from, to) {
    if (to < from) return 0;
    const start = from === windowFrom || from.endsWith('-01') ? commercialDay(from) - 1 : commercialDay(addDays(from, -1));
    return Math.max(0, commercialDay(to) - start);
  },
};

/** Reglas de días por régimen del motor: un régimen sin regla no se segmenta (no se supone el CT). */
export const DAY_RULES: Record<string, DayRule> = { CODIGO_TRABAJO: COMMERCIAL_30 };

export interface SplitReason {
  kind: 'INICIO_PERIODO' | 'INGRESO' | 'CAMBIO' | 'INICIO_EVENTO' | 'FIN_EVENTO' | 'CONFIGURACION';
  label: string;
  itemCode?: string;
  recordId?: string;
  effects?: SplitEffect[];
}

export interface SegmentEvent { itemCode: string; recordId: string; sourceId: string | null; from: Day; to: Day | null }

export interface PayrollSegment {
  id: string;
  contractId: string;
  /** Inicio del contrato en el período (base del cómputo de días). */
  windowFrom: Day;
  from: Day;
  to: Day;
  calendarDays: number;
  computableDays: number;
  dayRule: string;
  reasons: SplitReason[];
  /** Antecedentes vigentes en el segmento (lectura de las Clases de Datos). */
  values: Record<string, DataReading>;
  events: SegmentEvent[];
}

const calendarDays = (a: Day, b: Day) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;
const covers = (r: { validFrom: Day; validTo: Day | null }, day: Day) => r.validFrom <= day && (r.validTo === null || r.validTo >= day);

/**
 * Segmentos de UN contrato en su ventana del período [from, to]: un corte en cada inicio
 * de vigencia y en el día siguiente a cada término (antecedentes y eventos). Si un elemento
 * no tiene tramos leídos, rige el valor del contrato al cierre (base) en toda la ventana.
 */
export function buildSegments(input: {
  contractId: string; from: Day; to: Day; periodStart: Day; rule: DayRule;
  base: Record<string, DataReading>; timelines: Record<string, DataReading[]>; events: Array<DataReading & { itemCode: string }>;
  /** C3.0: cortes por configuración (inicio de vigencia de una versión de grupo objetivo). */
  configCuts?: Array<{ day: Day; label: string }>;
}): PayrollSegment[] {
  const { from, to } = input;
  const cuts = new Set<Day>([from]);
  const addCut = (d: Day) => { if (d > from && d <= to) cuts.add(d); };
  const ranges = [...Object.values(input.timelines).flat(), ...input.events];
  for (const r of ranges) {
    addCut(r.validFrom);
    if (r.validTo) addCut(addDays(r.validTo, 1));
  }
  for (const c of input.configCuts ?? []) addCut(c.day);
  const starts = [...cuts].sort();
  const segments: PayrollSegment[] = [];
  starts.forEach((s, i) => {
    const e = i + 1 < starts.length ? addDays(starts[i + 1], -1) : to;
    const values: Record<string, DataReading> = {};
    for (const t of SPLIT_TRIGGERS) {
      const line = input.timelines[t.itemCode];
      const r = line?.length ? line.find((x) => covers(x, s)) : input.base[t.itemCode];
      if (r) values[t.itemCode] = r;
    }
    const events = input.events.filter((x) => x.validFrom <= e && (x.validTo === null || x.validTo >= s))
      .map((x) => ({ itemCode: x.itemCode, recordId: x.recordId, sourceId: x.sourceId, from: x.validFrom, to: x.validTo }));
    const prev = segments.at(-1);
    const reasons: SplitReason[] = [];
    if (!prev) reasons.push(s > input.periodStart ? { kind: 'INGRESO', label: `Inicio del contrato en el período (${s})` } : { kind: 'INICIO_PERIODO', label: 'Inicio del período' });
    else {
      for (const t of SPLIT_TRIGGERS) {
        const a = prev.values[t.itemCode], b = values[t.itemCode];
        if ((a?.recordId ?? null) !== (b?.recordId ?? null) && JSON.stringify(a?.value ?? null) !== JSON.stringify(b?.value ?? null)) {
          reasons.push({ kind: 'CAMBIO', itemCode: t.itemCode, label: `${t.label}: cambio vigente desde ${s}`, recordId: b?.recordId, effects: t.effects });
        }
      }
      for (const ev of input.events) {
        const label = SPLIT_EVENTS.find((x) => x.itemCode === ev.itemCode)?.label ?? ev.itemCode;
        if (ev.validFrom === s) reasons.push({ kind: 'INICIO_EVENTO', itemCode: ev.itemCode, label: `${label}: inicio ${s}`, recordId: ev.recordId, effects: ['TIEMPO'] });
        if (ev.validTo && addDays(ev.validTo, 1) === s) reasons.push({ kind: 'FIN_EVENTO', itemCode: ev.itemCode, label: `${label}: término ${ev.validTo}`, recordId: ev.recordId, effects: ['TIEMPO'] });
      }
      for (const c of input.configCuts ?? []) if (c.day === s) reasons.push({ kind: 'CONFIGURACION', label: c.label, effects: ['ELEGIBILIDAD'] });
      // Corte sin efecto (un tramo nuevo con el mismo valor): se funde con el anterior.
      if (!reasons.length) {
        prev.to = e;
        prev.calendarDays = calendarDays(prev.from, e);
        prev.computableDays = input.rule.rangeDays(from, prev.from, e);
        for (const ev of events) if (!prev.events.some((x) => x.recordId === ev.recordId)) prev.events.push(ev);
        return;
      }
    }
    segments.push({
      id: `${input.contractId}:${s}`, contractId: input.contractId, windowFrom: from, from: s, to: e,
      calendarDays: calendarDays(s, e), computableDays: input.rule.rangeDays(from, s, e), dayRule: input.rule.code, reasons, values, events,
    });
  });
  return segments;
}

/** Partes de [a, b] en los segmentos de un contrato: días computables por segmento. */
export function rangeParts(segments: PayrollSegment[], a: Day, b: Day, rule: DayRule = COMMERCIAL_30): Array<{ segment: PayrollSegment; from: Day; to: Day; days: number }> {
  return segments.filter((s) => s.from <= b && s.to >= a).map((s) => {
    const from = s.from > a ? s.from : a, to = s.to < b ? s.to : b;
    return { segment: s, from, to, days: rule.rangeDays(s.windowFrom, from, to) };
  });
}

/** Tramos consecutivos de un contrato con el mismo valor de un elemento (p. ej. sueldo). */
export function runsOf(segments: PayrollSegment[], itemCode: string): Array<{ reading: DataReading | null; segments: PayrollSegment[]; from: Day; to: Day; days: number }> {
  const runs: Array<{ reading: DataReading | null; segments: PayrollSegment[]; from: Day; to: Day; days: number }> = [];
  for (const s of segments) {
    const r = s.values[itemCode] ?? null;
    const last = runs.at(-1);
    if (last && (last.reading?.recordId ?? null) === (r?.recordId ?? null)) { last.segments.push(s); last.to = s.to; last.days += s.computableDays; }
    else runs.push({ reading: r, segments: [s], from: s.from, to: s.to, days: s.computableDays });
  }
  return runs;
}

/** Reparte un monto según pesos, exacto al centavo (mayor resto); la suma es el monto. */
export function distributeAmount(amount: Decimal, weights: Decimal[]): Decimal[] {
  const total = weights.reduce((s, w) => s.plus(w), new Dec(0));
  if (!weights.length) return [];
  if (total.isZero()) return weights.map((_, i) => (i === weights.length - 1 ? amount : new Dec(0)));
  const cents = amount.times(100);
  const raw = weights.map((w) => cents.times(w).dividedBy(total));
  const floor = raw.map((r) => r.toDecimalPlaces(0, Dec.ROUND_FLOOR));
  let rest = cents.minus(floor.reduce((s, f) => s.plus(f), new Dec(0))).toNumber();
  const order = raw.map((r, i) => ({ i, frac: r.minus(floor[i]) })).sort((x, y) => y.frac.comparedTo(x.frac) || x.i - y.i);
  for (const o of order) { if (rest <= 0) break; floor[o.i] = floor[o.i].plus(1); rest -= 1; }
  return floor.map((f) => f.dividedBy(100));
}

export interface CostAllocation {
  conceptCode: string; contractId: string | null; segmentId: string; from: Day; to: Day;
  costCenterId: string | null; departmentId: string | null; positionId: string | null;
  amount: string; basis: 'SEGMENTO' | 'DIAS_CONTRATO' | 'IMPONIBLE' | 'DIAS_PERIODO';
  kind: 'HABER' | 'DESCUENTO' | 'APORTE_EMPLEADOR';
}

const refOf = (s: PayrollSegment, code: string) => (s.values[code]?.value.kind === 'ref' ? (s.values[code].value.value as string) : null);

/**
 * Distribución contable de las líneas entre segmentos y centros de costo (sin alterar montos):
 *  - línea con participación por segmento (sueldo, licencias, conceptos proporcionales,
 *    imputaciones con fecha): según esa participación (SEGMENTO);
 *  - línea de un contrato sin participación: días computables de sus segmentos (DIAS_CONTRATO);
 *  - línea del total del colaborador (cotizaciones, impuesto, cargos del empleador): según
 *    la distribución de los haberes imponibles (IMPONIBLE); sin imponible, días (DIAS_PERIODO).
 */
export function costDistribution(lines: OutLine[], segments: PayrollSegment[], earningCodes: Set<string>): CostAllocation[] {
  if (!segments.length) return [];
  const out: CostAllocation[] = [];
  const pensionableBySegment = new Map<string, Decimal>();
  const kindOf = (l: OutLine): CostAllocation['kind'] => (l.employerCost ? 'APORTE_EMPLEADOR' : earningCodes.has(l.conceptCode) ? 'HABER' : 'DESCUENTO');
  const push = (l: OutLine, shares: Array<{ segment: PayrollSegment; weight: Decimal }>, basis: CostAllocation['basis']) => {
    const amounts = distributeAmount(l.amount, shares.map((s) => s.weight));
    shares.forEach(({ segment: s }, i) => {
      out.push({
        conceptCode: l.conceptCode, contractId: l.contractId, segmentId: s.id, from: s.from, to: s.to, costCenterId: refOf(s, 'CTR.CENTRO_COSTO'),
        departmentId: refOf(s, 'CTR.AREA'), positionId: refOf(s, 'CTR.POSICION'), amount: amounts[i].toFixed(2), basis, kind: kindOf(l),
      });
      if (l.pensionable && !l.employerCost && earningCodes.has(l.conceptCode)) pensionableBySegment.set(s.id, (pensionableBySegment.get(s.id) ?? new Dec(0)).plus(amounts[i]));
    });
  };
  const byId = new Map(segments.map((s) => [s.id, s]));
  const pending: OutLine[] = [];
  for (const l of lines) {
    if (l.informative || l.amount.isZero()) continue;
    if (l.segmentShares?.length) push(l, l.segmentShares.map((x) => ({ segment: byId.get(x.segmentId)!, weight: x.weight })).filter((x) => x.segment), 'SEGMENTO');
    else if (l.contractId && segments.some((s) => s.contractId === l.contractId)) push(l, segments.filter((s) => s.contractId === l.contractId).map((s) => ({ segment: s, weight: new Dec(s.computableDays) })), 'DIAS_CONTRATO');
    else pending.push(l);
  }
  const pensionTotal = [...pensionableBySegment.values()].reduce((s, v) => s.plus(v), new Dec(0));
  for (const l of pending) {
    if (pensionTotal.greaterThan(0)) push(l, segments.filter((s) => pensionableBySegment.has(s.id)).map((s) => ({ segment: s, weight: pensionableBySegment.get(s.id)! })), 'IMPONIBLE');
    else push(l, segments.map((s) => ({ segment: s, weight: new Dec(s.computableDays) })), 'DIAS_PERIODO');
  }
  return out;
}

/** Resumen por centro de costo: haberes, descuentos del trabajador y cargos del empleador. */
export function costCenterSummary(allocations: CostAllocation[]) {
  const by = new Map<string, { costCenterId: string | null; haberes: Decimal; descuentos: Decimal; aportesEmpleador: Decimal }>();
  for (const a of allocations) {
    const k = a.costCenterId ?? '—';
    const row = by.get(k) ?? { costCenterId: a.costCenterId, haberes: new Dec(0), descuentos: new Dec(0), aportesEmpleador: new Dec(0) };
    const v = new Dec(a.amount);
    if (a.kind === 'HABER') row.haberes = row.haberes.plus(v);
    else if (a.kind === 'DESCUENTO') row.descuentos = row.descuentos.plus(v);
    else row.aportesEmpleador = row.aportesEmpleador.plus(v);
    by.set(k, row);
  }
  return [...by.values()].map((r) => ({ costCenterId: r.costCenterId, haberes: r.haberes.toFixed(2), descuentos: r.descuentos.toFixed(2), aportesEmpleador: r.aportesEmpleador.toFixed(2), costoTotal: r.haberes.plus(r.aportesEmpleador).toFixed(2) }));
}

/** Resumen serializable de los segmentos para la traza del motor. */
export const segmentTrace = (segments: PayrollSegment[]) => segments.map((s) => ({
  id: s.id, contractId: s.contractId, from: s.from, to: s.to, calendarDays: s.calendarDays, computableDays: s.computableDays, dayRule: s.dayRule, reasons: s.reasons,
  values: Object.fromEntries(Object.entries(s.values).map(([k, r]) => [k, { value: r.value.value, recordId: r.recordId, validFrom: r.validFrom, validTo: r.validTo }])),
  events: s.events,
}));

/** Lectura tolerante: un elemento que el catálogo no tiene (o no es común) no genera cortes. */
async function optionalRead<T>(read: () => Promise<T[]>, onMissing: (msg: string) => void): Promise<T[]> {
  try {
    return await read();
  } catch (err) {
    if (err instanceof NotFoundException || err instanceof BadRequestException) { onMissing(err.message); return []; }
    throw err;
  }
}

/** CORE-SPLITTER: construye los segmentos de cada contrato desde las Clases de Datos (dataAsOf). */
/**
 * C3.0: fechas del período en que cambia la versión vigente de un grupo objetivo usado por una
 * fórmula vigente (inicio de una versión o día siguiente a su término). Cada segmento queda
 * cubierto por una sola versión de cada grupo.
 */
export async function targetGroupCuts(prisma: PrismaService, start: Day, end: Day): Promise<Array<{ day: Day; label: string }>> {
  const s = new Date(`${start}T00:00:00.000Z`), e = new Date(`${end}T00:00:00.000Z`);
  const used = await prisma.payrollFormula.findMany({
    where: { targetGroupId: { not: null }, status: { in: ['ACTIVE', 'INACTIVE'] }, effectiveFrom: { lte: e }, AND: [{ OR: [{ effectiveTo: null }, { effectiveTo: { gte: s } }] }], concept: { isActive: true } },
    select: { targetGroupId: true },
  });
  const ids = [...new Set(used.map((u) => u.targetGroupId).filter((x): x is string => !!x))];
  if (!ids.length) return [];
  const versions = await prisma.payrollTargetGroupVersion.findMany({
    where: { groupId: { in: ids }, status: { in: ['ACTIVE', 'INACTIVE'] }, effectiveFrom: { lte: e }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: s } }] },
    select: { version: true, effectiveFrom: true, effectiveTo: true, group: { select: { code: true } } },
  });
  const out: Array<{ day: Day; label: string }> = [];
  for (const v of versions) {
    const from = v.effectiveFrom.toISOString().slice(0, 10) as Day;
    if (from > start && from <= end) out.push({ day: from, label: `Grupo objetivo ${v.group.code}: versión ${v.version} vigente desde ${from}` });
    if (v.effectiveTo) {
      const next = addDays(v.effectiveTo.toISOString().slice(0, 10) as Day, 1);
      if (next > start && next <= end) out.push({ day: next, label: `Grupo objetivo ${v.group.code}: versión ${v.version} vigente hasta ${addDays(next, -1)}` });
    }
  }
  return out;
}

export function splitterAlgorithm(deps: { reader: DataClassReader; prisma?: PrismaService }, regime = 'CODIGO_TRABAJO'): PayrollAlgorithm {
  const rule = DAY_RULES[regime];
  return {
    code: SPLITTER_ALGORITHM, version: 1, regimes: [regime], dependsOn: ['CORE-ANTECEDENTES'], kind: 'CORE', concepts: [], parameterCodes: [],
    description: `Segmentación temporal del período por cambios de antecedentes contractuales y licencias (${rule.description})`,
    async run({ ctx, state }) {
      const segments: PayrollSegment[] = [];
      const configCuts = deps.prisma ? await targetGroupCuts(deps.prisma, ctx.period.start as Day, ctx.period.end as Day) : [];
      const contracts: CalcContract[] = [...ctx.contracts].sort((a, b) => (a.from === b.from ? (a.contractId < b.contractId ? -1 : 1) : a.from < b.from ? -1 : 1));
      for (const c of contracts) {
        const timelines: Record<string, DataReading[]> = {};
        for (const t of SPLIT_TRIGGERS) {
          timelines[t.itemCode] = await optionalRead(() => deps.reader.segments(t.itemCode, { contractId: c.contractId }, c.from, c.to, ctx.asOf), (m) => state.notes.push(`Splitter: ${t.itemCode} no disponible (${m}); no genera cortes`));
        }
        const events: Array<DataReading & { itemCode: string }> = [];
        for (const e of SPLIT_EVENTS) {
          const rows = await optionalRead(() => deps.reader.instances(e.itemCode, { contractId: c.contractId }, c.from, c.to, ctx.asOf), (m) => state.notes.push(`Splitter: ${e.itemCode} no disponible (${m}); no genera cortes`));
          events.push(...rows.map((r) => ({ ...r, itemCode: e.itemCode })));
        }
        segments.push(...buildSegments({ contractId: c.contractId, from: c.from, to: c.to, periodStart: ctx.period.start, rule, base: c.values, timelines, events, configCuts }));
      }
      state.segments = segments;
      // Imputaciones HAB/DES (por ocurrencia): al segmento de su fecha, dentro del contrato.
      for (const l of state.lines.filter((x) => x.origin === 'VARIABLE_MOVEMENT' && x.sourceRecordId && x.contractId)) {
        const day = state.info.get(`INPUT_DATE:${l.sourceRecordId}`);
        const mine = segments.filter((s) => s.contractId === l.contractId);
        if (!day || !mine.length) continue;
        const seg = mine.find((s) => s.from <= day && s.to >= day) ?? (day < mine[0].from ? mine[0] : mine.at(-1)!);
        l.segmentShares = [{ segmentId: seg.id, weight: new Dec(1) }];
      }
      const split = segments.filter((s) => s.reasons.some((r) => r.kind !== 'INICIO_PERIODO' && r.kind !== 'INGRESO'));
      if (split.length) state.notes.push(`Splitter: ${segments.length} segmentos (${split.map((s) => `${s.from}: ${s.reasons.map((r) => r.label).join('; ')}`).join(' | ')})`);
    },
  };
}
