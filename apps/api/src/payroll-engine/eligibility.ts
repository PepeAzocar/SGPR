/**
 * Evaluación de aplicabilidad común del motor (CORE-FORMULAS y procedimientos legales):
 * cobertura leída de Clases de Datos del contrato evaluado y condiciones con las consultas
 * especializadas. Cada verificación CUMPLE, NO CUMPLE o es NO VERIFICABLE (nunca se supone).
 */
import type { DataReading } from '../payroll-data/data-class-reader.service.js';
import { ref } from '../payroll-run/calculation-types.js';
import { evaluateFormula, FormulaError, NotVerifiableError, type TableRow } from '../payroll-formulas/formula-engine.js';
import { bindDataFunctions, type DataSnapshot, type FunctionCallTrace } from './data-functions.js';

export type Verdict = 'CUMPLE' | 'NO CUMPLE' | 'NO VERIFICABLE';
export interface EligibilityCheck { kind: 'COBERTURA' | 'CONDICION'; code: string; label: string; expression?: string; result: Verdict; detail: string; calls?: FunctionCallTrace[] }
export interface ConditionDef { code: string; label: string; expression: string }

/** Criterios de cobertura: clave, etiqueta y elemento de Clase de Datos del contrato. */
export const COVERAGE_ITEMS: Array<[key: string, label: string, item: string]> = [
  ['legalEntityIds', 'Empleador', 'CTR.EMPLEADOR'], ['laborRegimeIds', 'Régimen jurídico', 'CTR.REGIMEN'], ['contractTypeIds', 'Tipo de contrato', 'CTR.CALIDAD'],
  ['staffCategoryIds', 'Estamento', 'CTR.ESTAMENTO'], ['departmentIds', 'Área', 'CTR.AREA'], ['positionIds', 'Cargo', 'CTR.POSICION'], ['costCenterIds', 'Centro de costo', 'CTR.CENTRO_COSTO'],
];

/** Cobertura del contrato evaluado (y beneficiarios o exclusiones individuales). */
export function coverageChecks(values: Record<string, DataReading>, cov: Record<string, unknown>, employeeId: string): EligibilityCheck[] {
  const out: EligibilityCheck[] = [];
  for (const [key, label, item] of COVERAGE_ITEMS) {
    const list = (cov[key] as string[] | undefined) ?? [];
    if (!list.length) continue;
    const value = ref(values, item);
    out.push(value === null
      ? { kind: 'COBERTURA', code: key, label, result: 'NO VERIFICABLE', detail: `Sin ${item} integrado en Clases de Datos al cierre del período` }
      : { kind: 'COBERTURA', code: key, label, result: list.includes(value) ? 'CUMPLE' : 'NO CUMPLE', detail: list.includes(value) ? `${label} incluido en la cobertura` : `${label} fuera de la cobertura` });
  }
  const employees = (cov.employeeIds as string[] | undefined) ?? [];
  if (employees.length) out.push({ kind: 'COBERTURA', code: 'employeeIds', label: 'Colaborador', result: employees.includes(employeeId) ? 'CUMPLE' : 'NO CUMPLE', detail: employees.includes(employeeId) ? 'Beneficiario individual' : 'No figura entre los beneficiarios individuales' });
  if (((cov.excludedEmployeeIds as string[] | undefined) ?? []).includes(employeeId)) {
    out.push({ kind: 'COBERTURA', code: 'excludedEmployeeIds', label: 'Exclusión autorizada', result: 'NO CUMPLE', detail: `Excluido: ${String(cov.exclusionReason ?? 'exclusión autorizada')}` });
  }
  return out;
}

/**
 * Condiciones (expresiones con consultas especializadas) sobre la instantánea, para el
 * contrato evaluado. Un error de definición detiene la evaluación y se informa.
 */
export function conditionChecks(conditions: ConditionDef[], env: { variables: Record<string, number | string>; tables?: Record<string, TableRow[]>; snapshot: DataSnapshot; contractId: string }): { checks: EligibilityCheck[]; definitionError: string | null } {
  const checks: EligibilityCheck[] = [];
  for (const cond of conditions) {
    const calls: FunctionCallTrace[] = [];
    const functions = bindDataFunctions(env.snapshot, calls, { contractId: env.contractId });
    try {
      const v = evaluateFormula(cond.expression, { variables: env.variables, tables: env.tables, functions });
      checks.push({ kind: 'CONDICION', code: cond.code, label: cond.label, expression: cond.expression, result: v !== 0 ? 'CUMPLE' : 'NO CUMPLE', detail: v !== 0 ? 'Se cumple' : 'No se cumple', calls });
    } catch (err) {
      if (err instanceof NotVerifiableError) checks.push({ kind: 'CONDICION', code: cond.code, label: cond.label, expression: cond.expression, result: 'NO VERIFICABLE', detail: err.message, calls });
      else if (err instanceof FormulaError) return { checks, definitionError: `Condición ${cond.code}: ${err.message}` };
      else throw err;
    }
  }
  return { checks, definitionError: null };
}

/** Resultado de un conjunto de verificaciones: alguna NO CUMPLE prevalece sobre NO VERIFICABLE. */
export function verdictOf(checks: EligibilityCheck[]): { verdict: Verdict; reason: string | null } {
  const failed = checks.filter((x) => x.result === 'NO CUMPLE');
  if (failed.length) return { verdict: 'NO CUMPLE', reason: `No cumple: ${failed.map((x) => x.label).join(', ')}` };
  const unknown = checks.filter((x) => x.result === 'NO VERIFICABLE');
  if (unknown.length) return { verdict: 'NO VERIFICABLE', reason: `No verificable: ${unknown.map((x) => `${x.label} (${x.detail})`).join('; ')}` };
  return { verdict: 'CUMPLE', reason: null };
}
