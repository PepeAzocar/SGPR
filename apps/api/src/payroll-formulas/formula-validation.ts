/**
 * CONC-001 — Validación de la definición de un concepto configurable (por versión): una
 * sola regla para guardar, para el editor asistido y para activar. Nunca se ejecuta código.
 */
import type { PrismaService } from '../prisma/prisma.service.js';
import { extractCalls, extractVariables, FormulaError, parseFormula } from './formula-engine.js';
import { DATA_FUNCTIONS, TEMPORAL_VARIABLES } from '../payroll-engine/data-functions.js';
import { ACCUMULATOR_PREFIX, CONCEPT_PREFIX, doubleProportionality, ENGINE_FORMULA_VARIABLES, isLegalConcept, isProrated, LEGAL_PARAM_PREFIX, OCCURRENCE_VARIABLES, SEGMENTATIONS, type Segmentation, THEORETICAL_SUFFIX } from '../payroll-engine/configurable-formulas.js';
import { accumulatorCycle, memberMatches, POST_SOURCES } from '../payroll-engine/accumulators.js';
import { LEGAL_PARAMETER_CATALOG } from '../legal-parameters/catalog.js';

export interface ConditionDef { code: string; label: string; expression: string }
export interface CoverageDef {
  legalEntityIds?: string[]; laborRegimeIds?: string[]; contractTypeIds?: string[]; staffCategoryIds?: string[]; departmentIds?: string[];
  positionIds?: string[]; costCenterIds?: string[]; employeeIds?: string[]; excludedEmployeeIds?: string[]; exclusionReason?: string;
}
export interface AdjustmentDef { mode: 'FIXED' | 'PERCENT_SUELDO' | 'UF' | 'UTM' | 'IMM'; amount: number; periodicity?: string; applicationDate?: string; rule?: string }

export const ADJUSTMENT_MODES: Record<AdjustmentDef['mode'], { label: string; legalParameter?: string }> = {
  FIXED: { label: 'Monto fijo en pesos' },
  PERCENT_SUELDO: { label: 'Porcentaje del sueldo base' },
  UF: { label: 'Cantidad de UF', legalParameter: 'UF' },
  UTM: { label: 'Cantidad de UTM', legalParameter: 'UTM' },
  IMM: { label: 'Cantidad de ingresos mínimos', legalParameter: 'IMM_GENERAL' },
};
export const ROUNDING_MODES = ['PESO', 'NINGUNO', 'DECENA', 'CENTENA'] as const;
const BUILTINS = new Set(['IF', 'ROUND', 'MIN', 'MAX', 'SUM', 'ABS', 'LOOKUP']);

export interface DefinitionInput {
  conceptId: string;
  formulaExpression: string;
  condition?: string | null;
  conditions?: ConditionDef[] | null;
  coverage?: CoverageDef | null;
  adjustment?: AdjustmentDef | null;
  rounding?: string | null;
  dependsOn?: string[] | null;
  /** BIE-003: monto calculado = teórico × DIAS_TRABAJADOS / 30. */
  proportional?: boolean | null;
  /** Fórmula que se valida (para excluirla al buscar ciclos). */
  formulaId?: string;
  /** Motor parametrizable: grupo objetivo, comportamiento frente al Splitter y etapa. */
  targetGroupId?: string | null;
  segmentation?: string | null;
  stage?: string | null;
}

/**
 * Nombres del catálogo documental (PayrollVariable) que el motor NO entrega a las fórmulas,
 * con la variable real que corresponde. BASE_IMPONIBLE es ambigua: el motor distingue la base
 * previsional sin tope (CT-03 IMPONIBLE) de la base con tope AFP/salud (CT-03 IMPONIBLE_TOPADO).
 */
export const VARIABLE_HINTS: Record<string, string> = {
  BASE_IMPONIBLE: 'el motor no entrega BASE_IMPONIBLE. Total de haberes imponibles sin tope: ACUM_BASE_PREVISIONAL; base con tope AFP/salud: ACUM_BASE_AFP (ambas en la etapa POST)',
  BASE_TRIBUTABLE: 'el motor no entrega BASE_TRIBUTABLE como variable: use ACUM_BASE_TRIBUTABLE (etapa POST)',
};

type ConceptFacts = { code: string; isSystem: boolean; type: string; isEmployerContribution: boolean; pensionTaxable: boolean; healthTaxable: boolean; afcTaxable: boolean; incomeTaxable: boolean };
const CONCEPT_FACTS = { code: true, isSystem: true, type: true, isEmployerContribution: true, pensionTaxable: true, healthTaxable: true, afcTaxable: true, incomeTaxable: true } as const;

/** Lo que determina qué variables admite una expresión (mismo contexto al guardar y al Testear). */
export type ExpressionInput = Pick<DefinitionInput, 'conceptId' | 'formulaExpression' | 'condition' | 'conditions' | 'dependsOn' | 'proportional' | 'formulaId' | 'segmentation' | 'stage'> & { adjustment?: AdjustmentDef | boolean | null };

/**
 * Fuente única de las variables admitidas: la usan el guardado, la validación del editor y el
 * probador (Testear). Replica el orden de resolución del motor (CORE-FORMULAS / -POST): palabras
 * temporales, MONTO_BASE, variables de ocurrencia, ENGINE_FORMULA_VARIABLES, PL_, CONCEPTO_,
 * ACUM_ (solo POST), parámetros configurables y dependencias declaradas.
 */
export async function validateExpressions(prisma: PrismaService, d: ExpressionInput) {
  const concept = (await prisma.payrollConcept.findUnique({ where: { id: d.conceptId }, select: CONCEPT_FACTS })) as ConceptFacts | null;
  if (!concept) return { errors: ['Concepto inexistente'], variables: [] as string[], functions: [] as string[], concept: null };
  const r = await checkExpressions(prisma, concept, d);
  return { errors: r.errors, variables: [...r.variables], functions: [...r.functions], concept };
}

async function checkExpressions(prisma: PrismaService, concept: ConceptFacts, d: ExpressionInput) {
  const errors: string[] = [];
  const earning = concept.type === 'EARNING' && !concept.isEmployerContribution;
  const deps = (d.dependsOn ?? []).filter(Boolean);
  const stage = d.stage ?? 'PRE';
  const mode: Segmentation = (d.segmentation as Segmentation | null) ?? (d.proportional ? 'PROPORCIONAL_SEGMENTO' : 'NO_AFECTADO');
  const expressions: Array<{ where: string; text: string }> = [{ where: 'Fórmula', text: d.formulaExpression }];
  if (d.condition) expressions.push({ where: 'Condición', text: d.condition });
  const codes = new Set<string>();
  for (const c of d.conditions ?? []) {
    if (!c.code?.trim() || !c.label?.trim() || !c.expression?.trim()) { errors.push('Cada condición requiere código, descripción y expresión'); continue; }
    if (codes.has(c.code)) errors.push(`Condición duplicada: ${c.code}`);
    codes.add(c.code);
    expressions.push({ where: `Condición ${c.code}`, text: c.expression });
  }

  const params = new Set((await prisma.payrollParameter.findMany({ where: { isActive: true }, select: { code: true } })).map((p) => p.code));
  const legalCodes = new Set(LEGAL_PARAMETER_CATALOG.map((x) => x.code));
  const allowed = new Set<string>([...Object.keys(ENGINE_FORMULA_VARIABLES), ...Object.keys(TEMPORAL_VARIABLES), ...params, ...deps, ...deps.map((x) => `${x}${THEORETICAL_SUFFIX}`), ...(d.adjustment ? ['MONTO_BASE'] : []), ...(mode === 'OCURRENCIA' ? Object.keys(OCCURRENCE_VARIABLES) : [])]);
  const prefixed: string[] = [];
  const variables = new Set<string>(), functions = new Set<string>();
  for (const e of expressions) {
    try {
      parseFormula(e.text);
    } catch (err) {
      errors.push(`${e.where}: ${err instanceof FormulaError ? err.message : String(err)}`);
      continue;
    }
    for (const call of extractCalls(e.text)) {
      if (BUILTINS.has(call.name)) continue;
      const def = DATA_FUNCTIONS.find((f) => f.code === call.name);
      if (!def) errors.push(`${e.where}: función desconocida ${call.name}`);
      else if (def.params.length !== call.argc) errors.push(`${e.where}: ${call.name} requiere ${def.params.length} argumento(s) (${def.params.map((p) => p.name).join(', ')})`);
      else functions.add(call.name);
    }
    for (const v of extractVariables(e.text)) {
      if (!allowed.has(v) && (v.startsWith(LEGAL_PARAM_PREFIX) || v.startsWith(CONCEPT_PREFIX) || v.startsWith(ACCUMULATOR_PREFIX))) { prefixed.push(v); variables.add(v); continue; }
      if (!allowed.has(v)) errors.push(VARIABLE_HINTS[v] ? `${e.where}: variable ${v} no disponible: ${VARIABLE_HINTS[v]}` : `${e.where}: variable ${v} no disponible (variables del motor, palabras temporales, parámetros configurables${d.adjustment ? ', MONTO_BASE' : ''}, conceptos de los que depende, calculados o con sufijo ${THEORETICAL_SUFFIX}, y variables con prefijo ${LEGAL_PARAM_PREFIX}, ${CONCEPT_PREFIX} o ${ACCUMULATOR_PREFIX})`);
      else variables.add(v);
    }
  }

  // Etapas de las versiones vigentes o en trámite de un concepto configurable.
  const stagesOf = async (code: string) => new Set((await prisma.payrollFormula.findMany({
    where: { concept: { code }, status: { in: ['ACTIVE', 'APPROVED', 'PENDING_APPROVAL', 'TESTING', 'DRAFT'] }, ...(d.formulaId ? { id: { not: d.formulaId } } : {}) },
    select: { stage: true },
  })).map((x) => x.stage));
  for (const dep of deps) {
    const st = await stagesOf(dep);
    if (stage === 'PRE' && st.has('POST') && !st.has('PRE')) errors.push(`Depende de ${dep}: se calcula en la etapa POST, después de esta fórmula (etapa PRE)`);
  }

  // Variables con prefijo: parámetro legal del catálogo, resultado de un concepto y acumulador (POST).
  const conceptRows = prefixed.some((v) => v.startsWith(CONCEPT_PREFIX)) ? await prisma.payrollConcept.findMany({ select: { code: true, isSystem: true } }) : [];
  const accRows = prefixed.some((v) => v.startsWith(ACCUMULATOR_PREFIX))
    ? await prisma.payrollAccumulator.findMany({ where: { isActive: true }, include: { versions: { where: { status: { in: ['ACTIVE', 'DRAFT', 'TESTING', 'PENDING_APPROVAL', 'APPROVED'] } }, orderBy: { version: 'desc' }, take: 1, include: { members: true } } } })
    : [];
  for (const v of [...new Set(prefixed)]) {
    if (v.startsWith(LEGAL_PARAM_PREFIX)) {
      if (!legalCodes.has(v.slice(LEGAL_PARAM_PREFIX.length))) errors.push(`Variable ${v}: ${v.slice(LEGAL_PARAM_PREFIX.length)} no es un parámetro legal del catálogo`);
    } else if (v.startsWith(CONCEPT_PREFIX)) {
      const code = v.slice(CONCEPT_PREFIX.length);
      const ref = conceptRows.find((x) => x.code === code);
      if (!ref) errors.push(`Variable ${v}: concepto ${code} inexistente`);
      else if (code === concept.code) errors.push(`Variable ${v}: un concepto no puede leer su propio resultado`);
      else if (stage === 'PRE' && isLegalConcept(ref) && code !== 'SUELDO_BASE') errors.push(`Variable ${v}: ${code} se calcula después de la etapa PRE; use la etapa POST`);
      else if (!isLegalConcept(ref)) {
        // Concepto configurable: debe estar calculado antes que esta fórmula.
        const st = await stagesOf(code);
        if (stage === 'PRE' && st.has('POST') && !st.has('PRE')) errors.push(`Variable ${v}: ${code} se calcula en la etapa POST, después de esta fórmula`);
        else if (st.has(stage) && !deps.includes(code)) errors.push(`Variable ${v}: ${code} se calcula en la misma etapa; declárelo en «Depende de» para calcularlo antes`);
      }
    } else {
      const code = v.slice(ACCUMULATOR_PREFIX.length);
      const acc = accRows.find((x) => x.code === code);
      if (stage !== 'POST') errors.push(`Variable ${v}: los acumuladores se leen solo en la etapa POST (después de las bases legales)`);
      else if (!acc) errors.push(`Variable ${v}: acumulador ${code} inexistente o inactivo`);
      else if (acc.kind === 'SISTEMA' && !POST_SOURCES.has(acc.source ?? '')) errors.push(`Variable ${v}: ${code} es un total de la liquidación y solo está disponible al final del cálculo`);
      else {
        // Ciclo: el concepto alimentaría el acumulador que lee (directa o indirectamente).
        const facts = { code: concept.code, type: concept.isEmployerContribution ? 'APORTE' : concept.type === 'EARNING' ? 'HABER' : 'DESCUENTO', flags: new Set<string>([...(earning && concept.pensionTaxable ? ['IMPONIBLE'] : []), ...(earning && concept.healthTaxable ? ['SALUD'] : []), ...(earning && concept.afcTaxable ? ['AFC'] : []), ...(earning && concept.incomeTaxable ? ['TRIBUTABLE'] : [])]) };
        const feeds = (c: string, seen = new Set<string>()): boolean => {
          if (seen.has(c)) return false;
          seen.add(c);
          const a = accRows.find((x) => x.code === c);
          const ms = a?.versions[0]?.members ?? [];
          if (ms.some((m) => m.include && m.selector !== 'ACUMULADOR' && memberMatches(m, facts)) && !ms.some((m) => !m.include && memberMatches(m, facts))) return true;
          return ms.some((m) => m.include && m.selector === 'ACUMULADOR' && feeds(m.value, seen));
        };
        if (acc.kind === 'CONFIGURABLE' && feeds(code)) errors.push(`Dependencia circular: ${concept.code} alimenta el acumulador ${code} que su fórmula lee`);
        const cycle = accumulatorCycle(accRows.map((a) => ({ code: a.code, members: (a.versions[0]?.members ?? []).map((m) => ({ selector: m.selector, value: m.value, include: m.include, sign: m.sign, factor: m.factor.toString() })) })));
        if (cycle) errors.push(`Acumuladores con dependencia circular: ${cycle.join(' → ')}`);
      }
    }
  }
  return { errors, variables, functions };
}

/** Errores (impiden guardar o activar) y lo que usa la definición. */
export async function validateDefinition(prisma: PrismaService, d: DefinitionInput) {
  const errors: string[] = [];
  const concept = (await prisma.payrollConcept.findUnique({ where: { id: d.conceptId }, select: CONCEPT_FACTS })) as ConceptFacts | null;
  if (!concept) return { errors: ['Concepto inexistente'], variables: [], functions: [] };
  if (isLegalConcept(concept)) errors.push(`${concept.code} es un concepto legal calculado por los algoritmos del régimen: no admite fórmula configurable`);

  const deps = (d.dependsOn ?? []).filter(Boolean);
  const stage = d.stage ?? 'PRE';
  const mode: Segmentation = (d.segmentation as Segmentation | null) ?? (d.proportional ? 'PROPORCIONAL_SEGMENTO' : 'NO_AFECTADO');
  if (!['PRE', 'POST'].includes(stage)) errors.push(`Etapa inválida: ${stage}`);
  if (d.segmentation && !SEGMENTATIONS[d.segmentation as Segmentation]) errors.push(`Comportamiento frente al Splitter inválido: ${d.segmentation}`);
  if (mode === 'OCURRENCIA' && stage !== 'PRE') errors.push('Un concepto por ocurrencia se calcula en la etapa PRE');
  const earning = concept.type === 'EARNING' && !concept.isEmployerContribution;
  if (stage === 'POST' && earning && (concept.pensionTaxable || concept.incomeTaxable)) errors.push('Etapa POST: un haber imponible o tributable debe calcularse en la etapa PRE (antes de las bases legales)');
  if (d.targetGroupId) {
    const g = await prisma.payrollTargetGroup.findUnique({ where: { id: d.targetGroupId }, select: { isActive: true, code: true } });
    if (!g) errors.push('Grupo objetivo inexistente');
    else if (!g.isActive) errors.push(`El grupo objetivo ${g.code} está desactivado`);
  }
  const checked = await checkExpressions(prisma, concept, d);
  errors.push(...checked.errors);
  const { variables, functions } = checked;

  if (d.adjustment) {
    if (!ADJUSTMENT_MODES[d.adjustment.mode]) errors.push(`Reajustabilidad: modalidad inválida ${d.adjustment.mode}`);
    if (!(Number(d.adjustment.amount) > 0)) errors.push('Reajustabilidad: el monto base debe ser mayor que 0');
  }
  if (d.rounding && !(ROUNDING_MODES as readonly string[]).includes(d.rounding)) errors.push(`Redondeo inválido: ${d.rounding}`);

  // Cobertura: referencias existentes.
  const cov = d.coverage ?? {};
  const check = async (ids: string[] | undefined, label: string, count: (i: string[]) => Promise<number>) => {
    if (ids?.length && (await count(ids)) !== new Set(ids).size) errors.push(`Cobertura: hay ${label} inexistentes`);
  };
  await Promise.all([
    check(cov.legalEntityIds, 'empleadores', (i) => prisma.legalEntity.count({ where: { id: { in: i } } })),
    check(cov.laborRegimeIds, 'regímenes', (i) => prisma.laborRegime.count({ where: { id: { in: i } } })),
    check(cov.contractTypeIds, 'tipos de contrato', (i) => prisma.contractType.count({ where: { id: { in: i } } })),
    check(cov.staffCategoryIds, 'estamentos', (i) => prisma.staffCategory.count({ where: { id: { in: i } } })),
    check(cov.departmentIds, 'áreas', (i) => prisma.department.count({ where: { id: { in: i } } })),
    check(cov.positionIds, 'cargos', (i) => prisma.position.count({ where: { id: { in: i } } })),
    check(cov.costCenterIds, 'centros de costo', (i) => prisma.costCenter.count({ where: { id: { in: i } } })),
    check([...(cov.employeeIds ?? []), ...(cov.excludedEmployeeIds ?? [])], 'colaboradores', (i) => prisma.employee.count({ where: { id: { in: i } } })),
  ]);
  if (cov.excludedEmployeeIds?.length && !cov.exclusionReason?.trim()) errors.push('Cobertura: las exclusiones requieren su autorización o motivo');

  // Dependencias: conceptos configurables existentes y sin ciclos (con las fórmulas activas).
  if (deps.length && stage === 'PRE') {
    const post = await prisma.payrollFormula.findMany({ where: { stage: 'POST', status: { in: ['ACTIVE', 'APPROVED'] }, concept: { code: { in: deps } } }, select: { concept: { select: { code: true } } } });
    for (const x of post) errors.push(`Dependencia ${x.concept.code}: se calcula en la etapa POST; una fórmula PRE no puede depender de ella`);
  }
  if (deps.length) {
    const depConcepts = await prisma.payrollConcept.findMany({ where: { code: { in: deps } }, select: { code: true, isSystem: true } });
    for (const code of deps) {
      const c = depConcepts.find((x) => x.code === code);
      if (!c) errors.push(`Dependencia inexistente: ${code}`);
      else if (isLegalConcept(c)) errors.push(`Dependencia ${code}: los conceptos legales se calculan después; use las variables del motor`);
    }
    if (deps.includes(concept.code)) errors.push('Un concepto no puede depender de sí mismo');
    const active = await prisma.payrollFormula.findMany({ where: { status: 'ACTIVE', ...(d.formulaId ? { id: { not: d.formulaId } } : {}) }, select: { dependsOn: true, concept: { select: { code: true } } } });
    const graph = new Map<string, string[]>(active.map((f) => [f.concept.code, f.dependsOn]));
    graph.set(concept.code, deps);
    const cycle = findCycle(graph);
    if (cycle) errors.push(`Dependencia circular entre conceptos: ${cycle.join(' → ')}`);
  }
  // Doble proporcionalidad: una versión proporcional usa montos teóricos.
  if (isProrated(mode)) {
    const depFormulas = deps.length ? await prisma.payrollFormula.findMany({ where: { status: 'ACTIVE', proportional: true, concept: { code: { in: deps } } }, select: { concept: { select: { code: true } } } }) : [];
    errors.push(...doubleProportionality([...variables], new Set(depFormulas.map((x) => x.concept.code))).map((m) => `Fórmula: ${m}`));
  }
  return { errors, variables: [...variables], functions: [...functions] };
}

/** Primer ciclo del grafo de dependencias (o null). */
export function findCycle(graph: Map<string, string[]>): string[] | null {
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (n: string, path: string[]): string[] | null => {
    if (state.get(n) === 'done') return null;
    if (state.get(n) === 'visiting') return [...path.slice(path.indexOf(n)), n];
    state.set(n, 'visiting');
    for (const m of graph.get(n) ?? []) {
      const c = visit(m, [...path, n]);
      if (c) return c;
    }
    state.set(n, 'done');
    return null;
  };
  for (const n of graph.keys()) {
    const c = visit(n, []);
    if (c) return c;
  }
  return null;
}
