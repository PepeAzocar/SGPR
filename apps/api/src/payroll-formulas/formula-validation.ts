/**
 * CONC-001 — Validación de la definición de un concepto configurable (por versión): una
 * sola regla para guardar, para el editor asistido y para activar. Nunca se ejecuta código.
 */
import type { PrismaService } from '../prisma/prisma.service.js';
import { extractCalls, extractVariables, FormulaError, parseFormula } from './formula-engine.js';
import { DATA_FUNCTIONS, TEMPORAL_VARIABLES } from '../payroll-engine/data-functions.js';
import { doubleProportionality, ENGINE_FORMULA_VARIABLES, isLegalConcept, THEORETICAL_SUFFIX } from '../payroll-engine/configurable-formulas.js';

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
}

/** Errores (impiden guardar o activar) y lo que usa la definición. */
export async function validateDefinition(prisma: PrismaService, d: DefinitionInput) {
  const errors: string[] = [];
  const concept = await prisma.payrollConcept.findUnique({ where: { id: d.conceptId }, select: { code: true, isSystem: true } });
  if (!concept) return { errors: ['Concepto inexistente'], variables: [], functions: [] };
  if (isLegalConcept(concept)) errors.push(`${concept.code} es un concepto legal calculado por los algoritmos del régimen: no admite fórmula configurable`);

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
  const deps = (d.dependsOn ?? []).filter(Boolean);
  const allowed = new Set<string>([...Object.keys(ENGINE_FORMULA_VARIABLES), ...Object.keys(TEMPORAL_VARIABLES), ...params, ...deps, ...deps.map((x) => `${x}${THEORETICAL_SUFFIX}`), ...(d.adjustment ? ['MONTO_BASE'] : [])]);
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
      if (!allowed.has(v)) errors.push(`${e.where}: variable ${v} no disponible (variables del motor, palabras temporales, parámetros configurables${d.adjustment ? ', MONTO_BASE' : ''} y conceptos de los que depende, calculados o con sufijo ${THEORETICAL_SUFFIX})`);
      else variables.add(v);
    }
  }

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
  if (d.proportional) {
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
