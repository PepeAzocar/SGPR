/**
 * PROC-002 — Definición configurable de un procedimiento legal (primera etapa: CT-06).
 *
 * Una definición es una secuencia de operaciones en el lenguaje de CORE-FORMULAS:
 *  - VARIABLE: calcula un valor intermedio (p. ej. la tasa del trabajador);
 *  - LINE: produce una línea de un concepto del procedimiento (redondeo configurado).
 * Cada operación puede tener una condición (si no se cumple, no se ejecuta). Las fuentes
 * de información son explícitas: entradas del procedimiento (resultados de los algoritmos
 * de los que depende, p. ej. BASE_AFC de CT-03), parámetros legales del procedimiento con
 * PARAM('CODIGO') (versionados, nunca supuestos) y las consultas especializadas a Clases de
 * Datos sobre el contrato evaluado.
 *
 * En esta etapa la definición se evalúa EN PARALELO al algoritmo legal (modo sombra) y se
 * compara línea a línea: los montos oficiales siguen siendo los del algoritmo legal.
 */
import type { EngineState } from './algorithm.js';
import type { EngineParameters } from './engine-parameters.js';
import type { CalcContext, Decimal } from '../payroll-run/calculation-types.js';
import { Dec } from '../payroll-run/calculation-types.js';
import { evaluateFormula, extractCalls, extractVariables, FormulaError, NotVerifiableError, parseFormula, type ExternalFunction } from '../payroll-formulas/formula-engine.js';
import { LegalParameterResolutionError } from '../legal-parameters/legal-parameter-resolver.service.js';
import { bindDataFunctions, DATA_FUNCTIONS, TEMPORAL_VARIABLES, temporalValues, type DataSnapshot, type FunctionCallTrace } from './data-functions.js';
import { roundAmount } from './configurable-formulas.js';

const ROUNDING = ['PESO', 'NINGUNO', 'DECENA', 'CENTENA'];

export interface ProcedureOperation {
  code: string; label: string; condition?: string | null; expression: string;
  output: 'VARIABLE' | 'LINE'; conceptCode?: string | null; employerCost?: boolean; emit?: 'IF_POSITIVE' | 'ALWAYS'; rounding?: string;
}
export interface ProcedureDefinition { operations: ProcedureOperation[] }
export interface ProcedureInput { code: string; description: string; source: string; value: (state: EngineState, contractId: string) => Decimal | undefined }

const BUILTINS = new Set(['IF', 'ROUND', 'MIN', 'MAX', 'SUM', 'ABS', 'LOOKUP']);
const PARAM_RE = /PARAM\(\s*'([^']+)'\s*\)/g;
const paramCodes = (e: string) => [...e.matchAll(PARAM_RE)].map((m) => m[1]);

/** Entradas explícitas por procedimiento (resultados de los algoritmos de los que depende). */
export const PROCEDURE_INPUTS: Record<string, ProcedureInput[]> = {
  'CT-06': [{ code: 'BASE_AFC', description: 'Base del seguro de cesantía del contrato, con el tope imponible AFC repartido entre contratos', source: 'CT-03', value: (s, c) => s.values.get(`AFC_BASE:${c}`) }],
};

/** Plantilla que reproduce la regla legal vigente (punto de partida para versionar). */
export const DEFINITION_TEMPLATES: Record<string, ProcedureDefinition> = {
  'CT-06': {
    operations: [
      { code: 'TIPO', label: 'Tipo de contrato con regla de cotización', output: 'VARIABLE', expression: "IF(TIPO_CONTRATO(FIN_PERIODO) = 'INDEFINIDO', 1, IF(TIPO_CONTRATO(FIN_PERIODO) = 'PLAZO_FIJO' OR TIPO_CONTRATO(FIN_PERIODO) = 'POR_OBRA_O_FAENA', 2, 0))" },
      { code: 'ANOS_RELACION', label: 'Años de la relación laboral (límite de 11 años por relación)', output: 'VARIABLE', expression: 'ANTIGUEDAD_RELACION_ANOS(FIN_PERIODO)' },
      { code: 'VERIFICABLE', label: 'La continuidad no acreditada no cambia la regla', output: 'VARIABLE',
        expression: "IF(TIPO = 1 AND CONTINUIDAD_RELACION(FIN_PERIODO) = 'NO_ACREDITADA' AND (ANOS_RELACION >= 11) <> (ANTIGUEDAD_ANOS(FIN_PERIODO) >= 11), 0, 1)" },
      { code: 'TASA_TRABAJADOR', label: 'Tasa del trabajador (Ley 19.728)', output: 'VARIABLE', condition: 'TIPO > 0 AND VERIFICABLE = 1',
        expression: "IF(TIPO = 1, IF(ANOS_RELACION >= 11, PARAM('AFC_TRABAJADOR_INDEFINIDO_11_ANIOS_PCT'), PARAM('AFC_TRABAJADOR_INDEFINIDO_PCT')), PARAM('AFC_TRABAJADOR_PLAZO_FIJO_PCT'))" },
      { code: 'TASA_EMPLEADOR', label: 'Tasa del empleador (Ley 19.728)', output: 'VARIABLE', condition: 'TIPO > 0 AND VERIFICABLE = 1',
        expression: "IF(TIPO = 1, IF(ANOS_RELACION >= 11, PARAM('AFC_EMPLEADOR_INDEFINIDO_11_ANIOS_PCT'), PARAM('AFC_EMPLEADOR_INDEFINIDO_PCT')), PARAM('AFC_EMPLEADOR_PLAZO_FIJO_PCT'))" },
      { code: 'AFC', label: 'Seguro de cesantía (trabajador)', output: 'LINE', conceptCode: 'AFC', emit: 'IF_POSITIVE', rounding: 'PESO', condition: 'TIPO > 0 AND VERIFICABLE = 1', expression: 'BASE_AFC * TASA_TRABAJADOR / 100' },
      { code: 'AFC_EMPLEADOR', label: 'Seguro de cesantía (empleador)', output: 'LINE', conceptCode: 'AFC_EMPLEADOR', employerCost: true, emit: 'ALWAYS', rounding: 'PESO', condition: 'TIPO > 0 AND VERIFICABLE = 1', expression: 'BASE_AFC * TASA_EMPLEADOR / 100' },
    ],
  },
};

/**
 * Validación estática: códigos, expresiones, funciones (catálogo + PARAM), parámetros del
 * procedimiento, variables disponibles en orden y conceptos del procedimiento.
 */
export function validateDefinition(d: ProcedureDefinition | null | undefined, p: { code: string; concepts: string[]; parameterCodes: string[] }): string[] {
  const errors: string[] = [];
  const inputs = PROCEDURE_INPUTS[p.code];
  if (!inputs) return [`${p.code}: su definición aún no es configurable (primera etapa: CT-06)`];
  const ops = d?.operations ?? [];
  if (!ops.length) return ['La definición requiere al menos una operación'];
  const known = new Set<string>([...inputs.map((i) => i.code), ...Object.keys(TEMPORAL_VARIABLES)]);
  const lineConcepts = new Set<string>();
  const codes = new Set<string>();
  for (const op of ops) {
    const where = `Operación ${op.code || '(sin código)'}`;
    if (!/^[A-Z][A-Z0-9_]*$/.test(op.code ?? '')) { errors.push(`${where}: código en mayúsculas, números y guion bajo`); continue; }
    if (codes.has(op.code)) errors.push(`${where}: código duplicado`);
    if (known.has(op.code) && !codes.has(op.code)) errors.push(`${where}: el código coincide con una entrada o palabra temporal`);
    if (!op.label?.trim()) errors.push(`${where}: requiere descripción`);
    if (op.output !== 'VARIABLE' && op.output !== 'LINE') errors.push(`${where}: salida VARIABLE o LINE`);
    if (op.output === 'LINE') {
      if (!op.conceptCode || !p.concepts.includes(op.conceptCode)) errors.push(`${where}: el concepto debe ser del procedimiento (${p.concepts.join(', ')})`);
      else if (lineConcepts.has(op.conceptCode)) errors.push(`${where}: el concepto ${op.conceptCode} ya tiene una operación de línea`);
      else lineConcepts.add(op.conceptCode);
      if (op.emit && op.emit !== 'IF_POSITIVE' && op.emit !== 'ALWAYS') errors.push(`${where}: emisión IF_POSITIVE o ALWAYS`);
      if (op.rounding && !ROUNDING.includes(op.rounding)) errors.push(`${where}: redondeo ${ROUNDING.join(', ')}`);
    }
    for (const [label, text] of [['expresión', op.expression], ['condición', op.condition]] as const) {
      if (!text?.trim()) { if (label === 'expresión') errors.push(`${where}: requiere expresión`); continue; }
      try { parseFormula(text); } catch (err) { errors.push(`${where} (${label}): ${err instanceof FormulaError ? err.message : String(err)}`); continue; }
      for (const call of extractCalls(text)) {
        if (BUILTINS.has(call.name)) continue;
        if (call.name === 'PARAM') { if (call.argc !== 1) errors.push(`${where} (${label}): PARAM requiere 1 argumento: el código del parámetro entre comillas`); continue; }
        const def = DATA_FUNCTIONS.find((f) => f.code === call.name);
        if (!def) errors.push(`${where} (${label}): función desconocida ${call.name}`);
        else if (def.params.length !== call.argc) errors.push(`${where} (${label}): ${call.name} requiere ${def.params.length} argumento(s)`);
      }
      for (const code of paramCodes(text)) if (!p.parameterCodes.includes(code)) errors.push(`${where} (${label}): el parámetro ${code} no es del procedimiento (${p.parameterCodes.join(', ')})`);
      for (const v of extractVariables(text)) if (!known.has(v)) errors.push(`${where} (${label}): variable ${v} no disponible en este punto (entradas, palabras temporales y operaciones anteriores)`);
    }
    codes.add(op.code);
    if (op.output === 'VARIABLE') known.add(op.code);
  }
  return errors;
}

export interface DefinitionContractResult {
  contractId: string; status: 'CALCULADO' | 'EXCLUIDO' | 'BLOQUEADO' | 'NO VERIFICABLE'; reason: string | null;
  steps: Array<{ code: string; applied: boolean; value?: string; detail?: string; calls?: FunctionCallTrace[] }>;
  lines: Array<{ conceptCode: string; amount: string; employerCost: boolean }>;
}
export interface DefinitionEvaluation {
  versionId: string; version: number; simulated: boolean; mode: 'SOMBRA';
  contracts: DefinitionContractResult[];
  comparison: Array<{ conceptCode: string; contractId: string; legal: string; configurable: string; difference: string }>;
  equivalent: boolean; parameters: Array<{ code: string; id: string; version: number }>;
}

/**
 * Evalúa la definición para cada contrato con las mismas entradas que el algoritmo legal y la
 * compara con las líneas legales del mismo paso (por concepto y contrato).
 */
export async function evaluateDefinition(
  v: { id: string; version: number; definition: unknown }, simulated: boolean, procedureCode: string,
  env: { ctx: CalcContext; state: EngineState; params: EngineParameters; snapshot: () => Promise<DataSnapshot>; legalLines: Array<{ conceptCode: string; contractId: string | null; amount: Decimal }> },
): Promise<DefinitionEvaluation> {
  const def = v.definition as ProcedureDefinition;
  const inputs = PROCEDURE_INPUTS[procedureCode] ?? [];
  const { ctx, state, params } = env;
  const period = `${ctx.period.year}-${String(ctx.period.month).padStart(2, '0')}`;
  // Parámetros referidos: se resuelven por la vía versionada; un faltante solo importa si se usa.
  const resolved = new Map<string, Decimal | Error>();
  for (const code of [...new Set(def.operations.flatMap((o) => [...paramCodes(o.expression), ...paramCodes(o.condition ?? '')]))]) {
    try { resolved.set(code, await params.number(code, ctx.period.end)); } catch (err) { if (err instanceof LegalParameterResolutionError) resolved.set(code, err); else throw err; }
  }
  const PARAM: ExternalFunction = ([code]) => {
    const r = resolved.get(String(code));
    if (r === undefined) throw new NotVerifiableError('PARAM', `PARAM: parámetro ${code} no declarado`);
    if (r instanceof Error) throw new NotVerifiableError('PARAM', `PARAM: falta el parámetro legal ${code} vigente al ${ctx.period.end} — ${r.message}`);
    return r.toNumber();
  };
  const snapshot = await env.snapshot();
  const contracts: DefinitionContractResult[] = [];
  for (const c of state.contracts) {
    const out: DefinitionContractResult = { contractId: c.contractId, status: 'CALCULADO', reason: null, steps: [], lines: [] };
    contracts.push(out);
    const gate = state.applicability?.get(procedureCode)?.contracts.find((x) => x.contractId === c.contractId);
    if (gate && !gate.applicable) { out.status = 'EXCLUIDO'; out.reason = gate.reason; continue; }
    const variables: Record<string, number | string> = { ...temporalValues(period) };
    for (const i of inputs) { const x = i.value(state, c.contractId); if (x !== undefined) variables[i.code] = x.toNumber(); }
    for (const op of def.operations) {
      const calls: FunctionCallTrace[] = [];
      const functions = { ...bindDataFunctions(snapshot, calls, { contractId: c.contractId }), PARAM };
      try {
        if (op.condition?.trim() && evaluateFormula(op.condition, { variables, functions }) === 0) { out.steps.push({ code: op.code, applied: false, detail: 'Condición no cumplida', calls }); continue; }
        const raw = evaluateFormula(op.expression, { variables, functions });
        if (op.output === 'VARIABLE') { variables[op.code] = raw; out.steps.push({ code: op.code, applied: true, value: String(raw), calls }); continue; }
        // Normaliza el error binario de la aritmética antes del redondeo legal (mitad hacia arriba).
        const amount = roundAmount(new Dec(Number(raw)).toDecimalPlaces(8), op.rounding ?? 'PESO');
        out.steps.push({ code: op.code, applied: true, value: amount.toString(), calls });
        if (op.emit === 'IF_POSITIVE' && !amount.greaterThan(0)) continue;
        out.lines.push({ conceptCode: op.conceptCode!, amount: amount.toString(), employerCost: !!op.employerCost });
      } catch (err) {
        if (err instanceof NotVerifiableError) { out.status = 'NO VERIFICABLE'; out.reason = `${op.code}: ${err.message}`; }
        else if (err instanceof FormulaError) { out.status = 'BLOQUEADO'; out.reason = `${op.code}: ${err.message}`; }
        else throw err;
        out.steps.push({ code: op.code, applied: false, detail: out.reason ?? undefined, calls });
        out.lines = [];
        break;
      }
    }
  }
  // Comparación línea a línea con el algoritmo legal (los montos oficiales son los legales).
  const key = (concept: string, contract: string | null) => `${concept}|${contract ?? ''}`;
  const legal = new Map<string, Decimal>(), conf = new Map<string, Decimal>();
  for (const l of env.legalLines) legal.set(key(l.conceptCode, l.contractId), (legal.get(key(l.conceptCode, l.contractId)) ?? new Dec(0)).plus(l.amount));
  for (const c of contracts) for (const l of c.lines) conf.set(key(l.conceptCode, c.contractId), (conf.get(key(l.conceptCode, c.contractId)) ?? new Dec(0)).plus(l.amount));
  const comparison = [...new Set([...legal.keys(), ...conf.keys()])].sort().map((k) => {
    const [conceptCode, contractId] = k.split('|');
    const a = legal.get(k) ?? new Dec(0), b = conf.get(k) ?? new Dec(0);
    return { conceptCode, contractId, legal: a.toFixed(0), configurable: b.toFixed(0), difference: b.minus(a).toFixed(0) };
  });
  return {
    versionId: v.id, version: v.version, simulated, mode: 'SOMBRA', contracts, comparison,
    equivalent: comparison.every((x) => x.difference === '0'),
    parameters: [],
  };
}
