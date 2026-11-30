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
export const MEMBER_SELECTORS = ['CONCEPTO', 'MARCA', 'TIPO', 'CUADRANTE', 'ACUMULADOR'] as const;
/**
 * ACUM-LEG: clasificación legal primaria de los haberes (los cuatro cuadrantes de la «Definición técnica
 * de haberes»). Cada línea de haber del trabajador (no aporte del empleador, no informativa) cae en
 * EXACTAMENTE uno, según sus propias marcas: imponible = afecta a cotización previsional (AFP); tributable =
 * afecta al impuesto único. Las marcas las fija el algoritmo legal (conceptos del sistema) o el concepto.
 */
export const QUADRANTS = ['IMP_TRIB', 'IMP_NO_TRIB', 'NO_IMP_TRIB', 'NO_IMP_NO_TRIB'] as const;
export type Quadrant = (typeof QUADRANTS)[number];
export const QUADRANT_LABELS: Record<Quadrant, string> = { IMP_TRIB: 'Imponible y tributable', IMP_NO_TRIB: 'Imponible y no tributable', NO_IMP_TRIB: 'No imponible y tributable', NO_IMP_NO_TRIB: 'No imponible y no tributable' };
/** Acumuladores LEGALES primarios (uno por cuadrante). */
export const LEGAL_PRIMARY: Record<Quadrant, string> = { IMP_TRIB: 'HAB_IMP_TRIB', IMP_NO_TRIB: 'HAB_IMP_NO_TRIB', NO_IMP_TRIB: 'HAB_NO_IMP_TRIB', NO_IMP_NO_TRIB: 'HAB_NO_IMP_NO_TRIB' };
export const quadrantOf = (pensionable: boolean, incomeTaxable: boolean): Quadrant => (pensionable ? (incomeTaxable ? 'IMP_TRIB' : 'IMP_NO_TRIB') : incomeTaxable ? 'NO_IMP_TRIB' : 'NO_IMP_NO_TRIB');
/** ACUM-LOC: prefijo reservado de los acumuladores locales (por empresa); ningún acumulador legal o del sistema lo usa. */
export const LOCAL_PREFIX = 'LOC_';
/** Etapa en que se resuelve un acumulador: PRE (lo leen fórmulas PRE y POST), POST (fórmulas POST) o FINAL (solo resultado, control y reportes). */
export const ACCUMULATOR_STAGES = ['PRE', 'POST', 'FINAL'] as const;
export type AccumulatorStage = (typeof ACCUMULATOR_STAGES)[number];
export const ACCUMULATOR_KINDS = ['LEGAL', 'SISTEMA', 'CONFIGURABLE', 'LOCAL'] as const;
export const MEMBER_FLAGS = ['IMPONIBLE', 'SALUD', 'AFC', 'TRIBUTABLE', 'LEGAL'] as const;
export const MEMBER_TYPES = ['HABER', 'DESCUENTO', 'APORTE'] as const;
/** Fuentes del sistema disponibles antes de CT-09 (etapa POST). */
export const POST_SOURCES = new Set(['IMPONIBLE', 'IMPONIBLE_TOPADO', 'SALUD_BASE', 'AFC_BASE', 'BASE_TRIBUTABLE']);

export interface AccumulatorMemberDef { selector: string; value: string; include: boolean; sign: number; factor: string }
export interface AccumulatorDef { code: string; name: string; kind: 'SISTEMA' | 'CONFIGURABLE' | 'LEGAL' | 'LOCAL'; category: string; source: string | null; versionId: string; version: number; rounding: string; members: AccumulatorMemberDef[]; stage?: AccumulatorStage; legalEntityId?: string | null; laborRegimeId?: string | null; targetGroupId?: string | null }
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
  const quadrant = type === 'HABER' ? quadrantOf(!!l.pensionable, !!l.incomeTaxable) : null;
  return { type, flags, quadrant };
}

/** Hechos de un concepto (sin líneas) con las marcas con que el motor emite sus líneas. */
export interface ConceptFacts { code: string; type: string; flags: Set<string>; quadrant: Quadrant | null }
export function conceptFacts(c: { code: string; type: string; isEmployerContribution: boolean; pensionTaxable: boolean; healthTaxable: boolean; afcTaxable: boolean; incomeTaxable: boolean }, legal: 'TAXABLE' | 'NON_TAXABLE' | null = null): ConceptFacts {
  const employer = c.isEmployerContribution;
  const earning = c.type === 'EARNING' && !employer;
  const on = (v: boolean) => earning && (legal ? legal === 'TAXABLE' : v);
  const flags = new Set<string>([...(on(c.pensionTaxable) ? ['IMPONIBLE'] : []), ...(on(c.healthTaxable) ? ['SALUD'] : []), ...(on(c.afcTaxable) ? ['AFC'] : []), ...(on(c.incomeTaxable) ? ['TRIBUTABLE'] : []), ...(!employer && !earning && LEGAL_DEDUCTIONS.has(c.code) ? ['LEGAL'] : [])]);
  return { code: c.code, type: employer ? 'APORTE' : earning ? 'HABER' : 'DESCUENTO', flags, quadrant: earning ? quadrantOf(flags.has('IMPONIBLE'), flags.has('TRIBUTABLE')) : null };
}

/** Un miembro selecciona un concepto (con sus hechos) que todavía no tiene líneas. */
export function memberMatches(m: Pick<AccumulatorMemberDef, 'selector' | 'value'>, facts: { code: string; type: string; flags: Set<string>; quadrant?: Quadrant | null }) {
  if (m.selector === 'CONCEPTO') return m.value === facts.code;
  if (m.selector === 'MARCA') return facts.flags.has(m.value);
  if (m.selector === 'TIPO') return m.value === facts.type;
  if (m.selector === 'CUADRANTE') return !!facts.quadrant && m.value === facts.quadrant;
  return false;
}

/** Veces que un acumulador (no del sistema) incluye un concepto, directamente o por acumuladores miembros. */
export function includesConcept(code: string, facts: ConceptFacts, defs: Map<string, Pick<AccumulatorDef, 'kind' | 'members'>>, seen = new Set<string>()): number {
  if (seen.has(code)) return 0;
  const d = defs.get(code);
  if (!d || d.kind === 'SISTEMA') return 0;
  const next = new Set([...seen, code]);
  const direct = d.members.some((m) => m.include && m.selector !== 'ACUMULADOR' && memberMatches(m, facts)) && !d.members.some((m) => !m.include && m.selector !== 'ACUMULADOR' && memberMatches(m, facts)) ? 1 : 0;
  return direct + d.members.filter((m) => m.include && m.selector === 'ACUMULADOR').reduce((s, m) => s + includesConcept(m.value, facts, defs, next), 0);
}

/**
 * Duplicación involuntaria dentro de UN acumulador: el mismo concepto sumado más de una vez (directo y por
 * un acumulador miembro, o por dos acumuladores miembros). Los acumuladores del sistema miembro no se
 * descomponen (son bases legales): se informa una advertencia si el acumulador además suma conceptos.
 */
export function duplicateContributions(code: string, members: AccumulatorMemberDef[], defs: Map<string, Pick<AccumulatorDef, 'kind' | 'members'>>, concepts: ConceptFacts[]): { errors: string[]; warnings: string[] } {
  const errors: string[] = [], warnings: string[] = [];
  const graph = new Map(defs); graph.set(code, { kind: 'LOCAL', members });
  for (const c of concepts) {
    const n = includesConcept(code, c, graph);
    if (n > 1) errors.push(`Duplicación: ${c.code} se sumaría ${n} veces en ${code} (directamente y/o por acumuladores miembros)`);
    const direct = members.filter((m) => m.include && m.selector !== 'ACUMULADOR' && memberMatches(m, c));
    if (direct.length > 1 && new Set(direct.map((m) => `${m.sign}:${Number(m.factor)}`)).size > 1) warnings.push(`${c.code} lo seleccionan ${direct.length} miembros con signo o factor distintos: se aplica el primero (${direct[0].selector}:${direct[0].value})`);
  }
  const sys = members.filter((m) => m.include && m.selector === 'ACUMULADOR' && defs.get(m.value)?.kind === 'SISTEMA');
  if (sys.length && members.some((m) => m.include && m.selector !== 'ACUMULADOR')) warnings.push(`Incluye bases del sistema (${sys.map((m) => m.value).join(', ')}) y además conceptos: verifique que esos conceptos no formen ya parte de esas bases`);
  return { errors, warnings };
}

/**
 * Grafo de dependencias concepto ↔ acumulador ↔ fórmula (ACUM-LOC §7). Nodos «A:código» (acumulador) y
 * «C:código» (concepto). A → C: el acumulador incluye el concepto; A → A: acumulador miembro; C → A: una
 * fórmula del concepto lee ACUM_; C → C: «Depende de» o CONCEPTO_. Devuelve el primer ciclo que pasa por
 * alguno de los nodos de inicio, o null.
 */
export function dependencyCycle(edges: Map<string, Set<string>>, starts: string[]): string[] | null {
  for (const start of starts) {
    const stack: Array<{ node: string; path: string[] }> = [{ node: start, path: [start] }];
    const seen = new Set<string>();
    while (stack.length) {
      const { node, path } = stack.pop()!;
      for (const n of edges.get(node) ?? []) {
        if (n === start) return [...path, n];
        if (seen.has(n)) continue;
        seen.add(n);
        stack.push({ node: n, path: [...path, n] });
      }
    }
  }
  return null;
}

/** Variables ACUM_ y CONCEPTO_ de un conjunto de expresiones. */
export function referencedTokens(texts: string[]): { accumulators: string[]; concepts: string[] } {
  const all = texts.join(' ');
  return {
    accumulators: [...new Set([...all.matchAll(/\bACUM_([A-Z0-9_]+)/g)].map((x) => x[1]))],
    concepts: [...new Set([...all.matchAll(/\bCONCEPTO_([A-Z0-9_]+)/g)].map((x) => x[1]))],
  };
}

/** Versión vigente de cada acumulador activo al día indicado (ACTIVE o ya reemplazada). */
export interface AccumulatorScope { legalEntityId?: string | null; laborRegimeId?: string | null }
/**
 * Versión vigente de cada acumulador al día indicado. ACUM-LOC: con alcance, los comunes (legales, del
 * sistema y configurables) y los LOCALES de la empresa del proceso (y de su régimen, si lo restringen):
 * un acumulador local de una empresa nunca entra en el cálculo de otra. Sin alcance, solo los comunes.
 */
export async function loadAccumulators(prisma: PrismaService, on: string, scope?: AccumulatorScope): Promise<AccumulatorDef[]> {
  const at = new Date(`${on}T00:00:00.000Z`);
  const rows = await prisma.payrollAccumulator.findMany({
    where: {
      isActive: true,
      AND: [
        { OR: [{ legalEntityId: null }, ...(scope?.legalEntityId ? [{ legalEntityId: scope.legalEntityId }] : [])] },
        { OR: [{ laborRegimeId: null }, ...(scope?.laborRegimeId ? [{ laborRegimeId: scope.laborRegimeId }] : [])] },
      ],
    },
    include: { versions: { where: { status: { in: ['ACTIVE', 'INACTIVE'] }, effectiveFrom: { lte: at }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: at } }] }, orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }], take: 1, include: { members: true } } },
    orderBy: { code: 'asc' },
  });
  return rows.filter((a) => a.versions.length).map((a) => {
    const v = a.versions[0];
    return {
      code: a.code, name: a.name, kind: a.kind as AccumulatorDef['kind'], category: a.category, source: a.source, versionId: v.id, version: v.version, rounding: v.rounding,
      stage: (v.stage as AccumulatorStage) ?? 'POST', legalEntityId: a.legalEntityId, laborRegimeId: a.laborRegimeId, targetGroupId: a.targetGroupId,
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
    } else if (input.stage === 'POST' && d.stage === 'FINAL') {
      result = { code, kind: d.kind, versionId: d.versionId, version: d.version, value: null, detail: { reason: 'acumulador de etapa FINAL: disponible solo al final del cálculo' } };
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
      const defs = await loadAccumulators(deps.prisma, ctx.period.end, { legalEntityId: ctx.process?.legalEntityId ?? null, laborRegimeId: ctx.process?.laborRegimeId ?? null });
      const earningCodes = new Set(state.info.get('EARNING_CODES')!.split(','));
      const r = computeAccumulators(defs, { lines: state.lines, earningCodes, values: state.values, totals: state.totals, stage: 'FINAL' });
      for (const e of r.errors) state.notes.push(e);
      // ACUM-LEG: cuadraturas de los cuatro cuadrantes con las bases y totales legales (solo control: los
      // valores legales no se modifican). Una diferencia queda en la traza y en el detalle de cada acumulador legal.
      const recon = legalReconciliation(state.lines, earningCodes, state.values, state.totals, r.values);
      state.info.set('CUADRATURA_ACUMULADORES', JSON.stringify(recon));
      for (const c of recon.checks.filter((x) => x.ok === false)) state.notes.push(`Cuadratura de acumuladores legales con diferencia: ${c.label} (${c.left} ≠ ${c.right})`);
      for (const code of Object.values(LEGAL_PRIMARY)) { const v = r.values.get(code); if (v) v.detail = { ...v.detail, cuadratura: { ok: recon.ok, checks: recon.checks } }; }
      state.accumulators = [...r.values.values()];
    },
  };
}

export interface ReconciliationCheck { code: string; label: string; left: string; right: string | null; ok: boolean | null }
/**
 * ACUM-LEG: clasificación de cada línea de haber en exactamente un cuadrante y cuadraturas:
 *  Σ cuadrantes = total de haberes (CT-09) · imponibles (IT + INT) = remuneración imponible sin tope (CT-03)
 *  · tributables (IT + NIT) = remuneración tributable bruta (CT-03) y = haberes tributables (CT-09)
 *  · no imponibles (NIT + NINT) = haberes no imponibles (CT-09) · derivados HABERES_IMPONIBLES y HABERES_NO_IMPONIBLES.
 * Un valor de comparación no calculado (régimen sin CT-03) deja la cuadratura sin evaluar (null), nunca supuesta.
 */
export function legalReconciliation(lines: OutLine[], earningCodes: Set<string>, values: Map<string, Decimal>, totals: Totals | null, accs?: Map<string, AccumulatorValue>) {
  const q: Record<Quadrant, Decimal> = { IMP_TRIB: new Dec(0), IMP_NO_TRIB: new Dec(0), NO_IMP_TRIB: new Dec(0), NO_IMP_NO_TRIB: new Dec(0) };
  let classified = 0, unclassified = 0;
  for (const l of lines.filter((x) => !x.informative)) {
    const f = lineFacts(l, earningCodes);
    if (f.type !== 'HABER') continue;
    if (!f.quadrant) { unclassified++; continue; }
    q[f.quadrant] = q[f.quadrant].plus(l.amount);
    classified++;
  }
  const s = (...k: Quadrant[]) => k.reduce((t, x) => t.plus(q[x]), new Dec(0));
  const checks: ReconciliationCheck[] = [];
  const chk = (code: string, label: string, left: Decimal, right: Decimal | null | undefined) => checks.push({ code, label, left: left.toFixed(2), right: right ? right.toFixed(2) : null, ok: right ? left.equals(right) : null });
  const all = s('IMP_TRIB', 'IMP_NO_TRIB', 'NO_IMP_TRIB', 'NO_IMP_NO_TRIB');
  chk('TOTAL_HABERES', 'Σ cuatro cuadrantes = total de haberes', all, totals?.totalEarnings);
  chk('IMPONIBLE', 'Imponibles (IT + INT) = remuneración imponible sin tope', s('IMP_TRIB', 'IMP_NO_TRIB'), values.get('IMPONIBLE'));
  chk('TRIBUTABLE_BRUTO', 'Tributables (IT + NIT) = remuneración tributable bruta', s('IMP_TRIB', 'NO_IMP_TRIB'), values.get('TRIBUTABLE_BRUTO'));
  chk('HABERES_TRIBUTABLES', 'Tributables (IT + NIT) = haberes tributables de la liquidación', s('IMP_TRIB', 'NO_IMP_TRIB'), totals?.taxableEarnings);
  chk('HABERES_NO_IMPONIBLES_TOTAL', 'No imponibles (NIT + NINT) = haberes no imponibles de la liquidación', s('NO_IMP_TRIB', 'NO_IMP_NO_TRIB'), totals?.nonTaxableEarnings);
  for (const [k, code] of Object.entries(LEGAL_PRIMARY) as Array<[Quadrant, string]>) { const v = accs?.get(code)?.value; if (accs?.has(code)) chk(code, `Acumulador ${code} = cuadrante ${QUADRANT_LABELS[k]}`, q[k], v ?? null); }
  if (accs?.has('HABERES_IMPONIBLES')) chk('HABERES_IMPONIBLES', 'Derivado HABERES_IMPONIBLES = IT + INT', s('IMP_TRIB', 'IMP_NO_TRIB'), accs.get('HABERES_IMPONIBLES')!.value);
  if (accs?.has('HABERES_NO_IMPONIBLES')) chk('HABERES_NO_IMPONIBLES', 'Derivado HABERES_NO_IMPONIBLES = NIT + NINT', s('NO_IMP_TRIB', 'NO_IMP_NO_TRIB'), accs.get('HABERES_NO_IMPONIBLES')!.value);
  return { quadrants: Object.fromEntries(Object.entries(q).map(([k, v]) => [k, v.toFixed(2)])), classified, unclassified, checks, ok: checks.every((c) => c.ok !== false) && unclassified === 0 };
}
