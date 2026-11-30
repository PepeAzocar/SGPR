/**
 * ACUM-01 — grafo único de dependencias concepto ↔ acumulador ↔ fórmula y catálogo de hechos de los
 * conceptos (marcas y cuadrante con que el motor emite sus líneas). Lo usan el mantenedor de acumuladores
 * (validación, dependencias, impacto) y la validación de fórmulas: una sola regla de ciclos para ambos.
 */
import type { PrismaService } from '../prisma/prisma.service.js';
import { conceptFacts, includesConcept, referencedTokens, type AccumulatorDef, type AccumulatorMemberDef, type ConceptFacts } from '../payroll-engine/accumulators.js';
import { EMPLOYER_LEGAL_CODES, INFORMATIVE_LEGAL_CODES, systemConceptCategory } from '../payroll-run/system-concepts.js';

/** Estados de una versión de fórmula que todavía pueden calcular (o llegar a calcular). */
export const LIVE_FORMULA_STATUSES = ['DRAFT', 'TESTING', 'PENDING_APPROVAL', 'APPROVED', 'ACTIVE'] as const;
/** Estados de una versión de acumulador cuya composición cuenta para el grafo (la vigente y la que se prepara). */
const LIVE_ACC_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'ACTIVE'] as const;

export interface ConceptCatalogRow { code: string; name: string; type: string; isActive: boolean; isSystem: boolean; isLibraryModel: boolean; laborRegimeIds: string[]; facts: ConceptFacts }

/** Conceptos con las marcas con que el motor emite sus líneas (los legales, con su clasificación fija). */
export async function loadConceptCatalog(prisma: PrismaService): Promise<ConceptCatalogRow[]> {
  const rows = await prisma.payrollConcept.findMany({
    select: { code: true, name: true, type: true, isActive: true, isSystem: true, isLibraryModel: true, isEmployerContribution: true, pensionTaxable: true, healthTaxable: true, afcTaxable: true, incomeTaxable: true, laborRegimes: { select: { laborRegimeId: true, isActive: true } } },
    orderBy: { code: 'asc' },
  });
  return (rows ?? []).filter((c) => !INFORMATIVE_LEGAL_CODES.has(c.code)).map((c) => ({
    code: c.code, name: c.name, type: c.type, isActive: c.isActive, isSystem: c.isSystem, isLibraryModel: c.isLibraryModel,
    laborRegimeIds: (c.laborRegimes ?? []).filter((r) => r.isActive !== false).map((r) => r.laborRegimeId),
    facts: conceptFacts({ ...c, isEmployerContribution: c.isEmployerContribution || EMPLOYER_LEGAL_CODES.has(c.code) }, systemConceptCategory(c.code) as 'TAXABLE' | 'NON_TAXABLE' | null),
  }));
}

export interface GraphAccumulator { id: string; code: string; kind: AccumulatorDef['kind']; legalEntityId: string | null; stage: string; members: AccumulatorMemberDef[] }
export interface GraphFormula { id: string; conceptCode: string; stage: string; status: string; legalEntityId: string | null; laborRegimeId: string | null; targetGroupId: string | null; effectiveTo: Date | null; dependsOn: string[]; texts: string[] }

/**
 * Acumuladores visibles desde una empresa (comunes + locales de esa empresa) con la composición de su versión
 * más reciente no definitiva (borrador o en circuito) o, si no hay, la activa.
 */
export async function loadGraphAccumulators(prisma: PrismaService, legalEntityId: string | null): Promise<GraphAccumulator[]> {
  const rows = await prisma.payrollAccumulator.findMany({
    where: { OR: [{ legalEntityId: null }, ...(legalEntityId ? [{ legalEntityId }] : [])] },
    include: { versions: { where: { status: { in: [...LIVE_ACC_STATUSES] } }, orderBy: { version: 'desc' }, include: { members: true } } },
  });
  return (rows ?? []).map((a) => {
    const v = a.versions?.[0]; // la de número mayor: el borrador o la versión en circuito, si existe; si no, la activa
    return { id: a.id, code: a.code, kind: a.kind as AccumulatorDef['kind'], legalEntityId: a.legalEntityId, stage: v?.stage ?? 'POST', members: (v?.members ?? []).map((m) => ({ selector: m.selector, value: m.value, include: m.include, sign: m.sign, factor: m.factor.toString() })) };
  });
}

/** Fórmulas vivas que pueden calcular en una empresa (generales y de esa empresa). */
export async function loadGraphFormulas(prisma: PrismaService, legalEntityId: string | null): Promise<GraphFormula[]> {
  const rows = await prisma.payrollFormula.findMany({
    where: { status: { in: [...LIVE_FORMULA_STATUSES] }, ...(legalEntityId ? { OR: [{ legalEntityId: null }, { legalEntityId }] } : {}) },
    select: { id: true, stage: true, status: true, legalEntityId: true, laborRegimeId: true, targetGroupId: true, effectiveTo: true, dependsOn: true, formulaExpression: true, condition: true, conditions: true, concept: { select: { code: true } } },
  });
  return (rows ?? []).filter((f) => f.concept).map((f) => ({ id: f.id, conceptCode: f.concept.code, stage: f.stage, status: f.status, legalEntityId: f.legalEntityId, laborRegimeId: f.laborRegimeId, targetGroupId: f.targetGroupId, effectiveTo: f.effectiveTo, dependsOn: f.dependsOn ?? [], texts: [f.formulaExpression, f.condition ?? '', JSON.stringify(f.conditions ?? [])] }));
}

/** Aristas del grafo: «A:código» y «C:código». */
export function buildEdges(accs: GraphAccumulator[], formulas: GraphFormula[], concepts: ConceptCatalogRow[]): Map<string, Set<string>> {
  const edges = new Map<string, Set<string>>();
  const add = (a: string, b: string) => { const s = edges.get(a) ?? new Set<string>(); s.add(b); edges.set(a, s); };
  for (const a of accs) {
    if (a.kind === 'SISTEMA') continue;
    for (const m of a.members.filter((x) => x.include && x.selector === 'ACUMULADOR')) add(`A:${a.code}`, `A:${m.value}`);
    for (const c of concepts) if (includesConcept(a.code, c.facts, new Map([[a.code, { kind: a.kind, members: a.members.filter((x) => x.selector !== 'ACUMULADOR') }]]))) add(`A:${a.code}`, `C:${c.code}`);
  }
  for (const f of formulas) {
    const t = referencedTokens(f.texts);
    for (const x of t.accumulators) add(`C:${f.conceptCode}`, `A:${x}`);
    for (const x of [...t.concepts, ...f.dependsOn]) if (x !== f.conceptCode) add(`C:${f.conceptCode}`, `C:${x}`);
  }
  return edges;
}

/** Nodos alcanzables (dependencias indirectas) desde un nodo, y nodos que lo alcanzan (dependientes). */
export function reach(edges: Map<string, Set<string>>, start: string): { downstream: string[]; upstream: string[] } {
  const walk = (next: (n: string) => Iterable<string>) => {
    const seen = new Set<string>(); const stack = [start];
    while (stack.length) for (const n of next(stack.pop()!)) if (!seen.has(n) && n !== start) { seen.add(n); stack.push(n); }
    return [...seen].sort();
  };
  const reverse = new Map<string, Set<string>>();
  for (const [a, bs] of edges) for (const b of bs) { const s = reverse.get(b) ?? new Set<string>(); s.add(a); reverse.set(b, s); }
  return { downstream: walk((n) => edges.get(n) ?? []), upstream: walk((n) => reverse.get(n) ?? []) };
}
