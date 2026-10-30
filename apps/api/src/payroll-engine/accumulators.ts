/**
 * Motor parametrizable — acumuladores persistentes y versionados (PayrollAccumulator*).
 *
 *  - SISTEMA: proyección de una base o total legal que calcula la ruta del régimen
 *    (IMPONIBLE, IMPONIBLE_TOPADO, SALUD_BASE, AFC_BASE, BASE_TRIBUTABLE, totales de CT-09,
 *    COSTO_EMPLEADOR). Son solo lectura: los topes y reglas legales siguen en sus algoritmos y
 *    en LegalParameter. Las bases legales no se tratan como equivalentes entre sí.
 *  - CONFIGURABLE: suma de las líneas de la liquidación que cumplen sus miembros (CONCEPTO,
 *    MARCA, TIPO) con inclusión/exclusión, signo y factor, más otros acumuladores (ACUMULADOR).
 *    Una línea cuenta una sola vez por acumulador aunque la seleccionen varios miembros.
 *    Las dependencias entre acumuladores se resuelven en orden y un ciclo bloquea.
 *
 * Disponibilidad: en la etapa POST (después de CT-08 y CT-10) están las bases legales y los
 * configurables; los totales de CT-09 (líquido, total descuentos, costo) solo al final
 * (CORE-ACUMULADORES), y una fórmula POST no puede leerlos.
 */
import type { PrismaService } from '../prisma/prisma.service.js';
import { Dec, type Decimal, type OutLine, type Totals } from '../payroll-run/calculation-types.js';
import type { PayrollAlgorithm } from './algorithm.js';
import { peso } from './ct-rules.js';

export const ACCUMULATOR_ALGORITHM = 'CORE-ACUMULADORES';
export const ACCUMULATOR_PREFIX = 'ACUM_';
/** Descuentos legales del trabajador (misma lista que CT-09). */
export const LEGAL_DEDUCTIONS = new Set(['AFP', 'AFP_COMISION', 'SALUD', 'SALUD_ADICIONAL', 'AFC', 'IMPUESTO_UNICO']);
export const MEMBER_SELECTORS = ['CONCEPTO', 'MARCA', 'TIPO', 'ACUMULADOR'] as const;
export const MEMBER_FLAGS = ['IMPONIBLE', 'SALUD', 'AFC', 'TRIBUTABLE', 'LEGAL'] as const;
export const MEMBER_TYPES = ['HABER', 'DESCUENTO', 'APORTE'] as const;
/** Fuentes del sistema disponibles antes de CT-09 (etapa POST). */
export const POST_SOURCES = new Set(['IMPONIBLE', 'IMPONIBLE_TOPADO', 'SALUD_BASE', 'AFC_BASE', 'BASE_TRIBUTABLE']);

export interface AccumulatorMemberDef { selector: string; value: string; include: boolean; sign: number; factor: string }
export interface AccumulatorDef { code: string; name: string; kind: 'SISTEMA' | 'CONFIGURABLE'; category: string; source: string | null; versionId: string; version: number; rounding: string; members: AccumulatorMemberDef[] }
export interface AccumulatorValue { code: string; kind: string; versionId: string; version: number; value: Decimal | null; detail: Record<string, unknown> }

/** Hechos de una línea para la pertenencia: tipo y marcas. */
export function lineFacts(l: OutLine, earningCodes: Set<string>) {
  const type = l.employerCost ? 'APORTE' : earningCodes.has(l.conceptCode) ? 'HABER' : 'DESCUENTO';
  const flags = new Set<string>();
  if (type === 'HABER') {
    if (l.pensionable) flags.add('IMPONIBLE');
    if (l.healthTaxable) flags.add('SALUD');
    if (l.unemploymentTaxable) flags.add('AFC');
    if (l.incomeTaxable) flags.add('TRIBUTABLE');
  }
  if (type === 'DESCUENTO' && LEGAL_DEDUCTIONS.has(l.conceptCode)) flags.add('LEGAL');
  return { type, flags };
}

/** Un miembro selecciona un concepto (con sus hechos) que todavía no tiene líneas. */
export function memberMatches(m: Pick<AccumulatorMemberDef, 'selector' | 'value'>, facts: { code: string; type: string; flags: Set<string> }) {
  if (m.selector === 'CONCEPTO') return m.value === facts.code;
  if (m.selector === 'MARCA') return facts.flags.has(m.value);
  if (m.selector === 'TIPO') return m.value === facts.type;
  return false;
}

/** Versión vigente de cada acumulador activo al día indicado (ACTIVE o ya reemplazada). */
export async function loadAccumulators(prisma: PrismaService, on: string): Promise<AccumulatorDef[]> {
  const at = new Date(`${on}T00:00:00.000Z`);
  const rows = await prisma.payrollAccumulator.findMany({
    where: { isActive: true },
    include: { versions: { where: { status: { in: ['ACTIVE', 'INACTIVE'] }, effectiveFrom: { lte: at }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: at } }] }, orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }], take: 1, include: { members: true } } },
    orderBy: { code: 'asc' },
  });
  return rows.filter((a) => a.versions.length).map((a) => {
    const v = a.versions[0];
    return {
      code: a.code, name: a.name, kind: a.kind as AccumulatorDef['kind'], category: a.category, source: a.source, versionId: v.id, version: v.version, rounding: v.rounding,
      members: v.members.map((m) => ({ selector: m.selector, value: m.value, include: m.include, sign: m.sign, factor: m.factor.toString() })),
    };
  });
}

/** Ciclo entre acumuladores (miembros ACUMULADOR), o null. */
export function accumulatorCycle(defs: Array<Pick<AccumulatorDef, 'code' | 'members'>>): string[] | null {
  const by = new Map(defs.map((d) => [d.code, d.members.filter((m) => m.selector === 'ACUMULADOR' && m.include).map((m) => m.value)]));
  const state = new Map<string, 'v' | 'd'>();
  const visit = (c: string, path: string[]): string[] | null => {
    if (state.get(c) === 'd') return null;
    if (state.get(c) === 'v') return [...path.slice(path.indexOf(c)), c];
    state.set(c, 'v');
    for (const n of by.get(c) ?? []) { const r = visit(n, [...path, c]); if (r) return r; }
    state.set(c, 'd');
    return null;
  };
  for (const c of by.keys()) { const r = visit(c, []); if (r) return r; }
  return null;
}

/**
 * Valores de los acumuladores con las líneas y valores del motor disponibles. `stage` POST excluye
 * los totales de CT-09 (no disponibles todavía: su valor es null con el motivo).
 */
export function computeAccumulators(defs: AccumulatorDef[], input: { lines: OutLine[]; earningCodes: Set<string>; values: Map<string, Decimal>; totals: Totals | null; stage: 'POST' | 'FINAL' }): { values: Map<string, AccumulatorValue>; errors: string[] } {
  const out = new Map<string, AccumulatorValue>();
  const errors: string[] = [];
  const cycle = accumulatorCycle(defs);
  const cyclic = new Set(cycle ?? []);
  if (cycle) errors.push(`Acumuladores con dependencia circular: ${cycle.join(' → ')}`);
  const byCode = new Map(defs.map((d) => [d.code, d]));
  const lines = input.lines.filter((l) => !l.informative);
  const round = (v: Decimal, mode: string) => (mode === 'PESO' ? peso(v) : v.toDecimalPlaces(2, Dec.ROUND_HALF_UP));
  const system = (d: AccumulatorDef): { value: Decimal | null; reason?: string } => {
    const src = d.source ?? '';
    if (src.startsWith('TOTAL:')) {
      if (!input.totals) return { value: null, reason: 'total de CT-09: disponible solo al final del cálculo' };
      const v = (input.totals as unknown as Record<string, Decimal>)[src.slice(6)];
      return v ? { value: v } : { value: null, reason: `total ${src.slice(6)} inexistente` };
    }
    if (src === 'AFC_BASE') {
      const parts = [...input.values.entries()].filter(([k]) => k.startsWith('AFC_BASE:'));
      return parts.length ? { value: parts.reduce((s, [, v]) => s.plus(v), new Dec(0)) } : { value: null, reason: 'base AFC no calculada' };
    }
    if (src === 'COSTO_TOTAL') {
      const c = input.values.get('COSTO_EMPLEADOR');
      return input.totals && c ? { value: input.totals.totalEarnings.plus(c) } : { value: null, reason: 'disponible solo al final del cálculo' };
    }
    if (input.stage === 'POST' && !POST_SOURCES.has(src)) return { value: null, reason: `${src}: disponible solo al final del cálculo` };
    const v = input.values.get(src);
    return v ? { value: v } : { value: null, reason: `${src} no calculado por la ruta del régimen` };
  };
  const visiting = new Set<string>();
  const resolve = (code: string): AccumulatorValue | null => {
    if (out.has(code)) return out.get(code)!;
    const d = byCode.get(code);
    if (!d) return null;
    if (cyclic.has(code) || visiting.has(code)) { const r = { code, kind: d.kind, versionId: d.versionId, version: d.version, value: null, detail: { reason: 'dependencia circular' } }; out.set(code, r); return r; }
    visiting.add(code);
    let result: AccumulatorValue;
    if (d.kind === 'SISTEMA') {
      const s = system(d);
      result = { code, kind: d.kind, versionId: d.versionId, version: d.version, value: s.value, detail: { source: d.source, ...(s.reason ? { reason: s.reason } : {}) } };
    } else {
      const inc = d.members.filter((m) => m.include && m.selector !== 'ACUMULADOR'), exc = d.members.filter((m) => !m.include && m.selector !== 'ACUMULADOR');
      let total = new Dec(0);
      const used: Array<{ conceptCode: string; contractId: string | null; amount: string; member: string }> = [];
      const byContract: Record<string, Decimal> = {};
      for (const l of lines) {
        const f = lineFacts(l, input.earningCodes);
        const facts = { code: l.conceptCode, ...f };
        const m = inc.find((x) => memberMatches(x, facts));
        if (!m || exc.some((x) => memberMatches(x, facts))) continue;
        const amount = l.amount.times(m.sign).times(new Dec(m.factor));
        total = total.plus(amount);
        used.push({ conceptCode: l.conceptCode, contractId: l.contractId, amount: amount.toString(), member: `${m.selector}:${m.value}` });
        const k = l.contractId ?? '—';
        byContract[k] = (byContract[k] ?? new Dec(0)).plus(amount);
      }
      let unavailable: string | null = null;
      const accs: Array<{ code: string; value: string | null }> = [];
      for (const m of d.members.filter((x) => x.selector === 'ACUMULADOR' && x.include)) {
        const r = resolve(m.value);
        if (!r || r.value === null) { unavailable = `depende de ${m.value}, no disponible`; accs.push({ code: m.value, value: null }); continue; }
        const v = r.value.times(m.sign).times(new Dec(m.factor));
        total = total.plus(v);
        accs.push({ code: m.value, value: v.toString() });
      }
      result = {
        code, kind: d.kind, versionId: d.versionId, version: d.version, value: unavailable ? null : round(total, d.rounding),
        detail: { lines: used, accumulators: accs, byContract: Object.fromEntries(Object.entries(byContract).map(([k, v]) => [k, v.toString()])), ...(unavailable ? { reason: unavailable } : {}) },
      };
    }
    visiting.delete(code);
    out.set(code, result);
    return result;
  };
  for (const d of defs) resolve(d.code);
  return { values: out, errors };
}

/** CORE-ACUMULADORES: valores finales de todos los acumuladores vigentes (traza y persistencia). */
export function accumulatorAlgorithm(deps: { prisma: PrismaService }, regime = 'CODIGO_TRABAJO'): PayrollAlgorithm {
  return {
    code: ACCUMULATOR_ALGORITHM, version: 1, regimes: [regime], dependsOn: ['CT-09'], kind: 'CORE', concepts: [], parameterCodes: [],
    description: 'Acumuladores parametrizables vigentes: proyecciones de las bases y totales legales y sumas configurables por concepto, marca o tipo',
    async run({ ctx, state }) {
      const defs = await loadAccumulators(deps.prisma, ctx.period.end);
      const r = computeAccumulators(defs, { lines: state.lines, earningCodes: new Set(state.info.get('EARNING_CODES')!.split(',')), values: state.values, totals: state.totals, stage: 'FINAL' });
      for (const e of r.errors) state.notes.push(e);
      state.accumulators = [...r.values.values()];
    },
  };
}
