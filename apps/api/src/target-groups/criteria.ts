/**
 * Motor parametrizable — selector de Clases de Datos: criterios estructurados (árbol AND/OR)
 * sobre elementos del catálogo de Clases de Datos y atributos derivados. Nunca SQL ni código:
 * cada hoja es { elemento, operador, valor } y se evalúa en memoria contra los antecedentes
 * vigentes del contrato (o del segmento) a la fecha.
 *
 * Resultado por hoja y por grupo: CUMPLE, NO CUMPLE o NO VERIFICABLE (antecedente ausente o de
 * otro tipo); NO VERIFICABLE nunca se convierte en falso. AND: NO CUMPLE domina, luego NO
 * VERIFICABLE. OR: CUMPLE domina, luego NO VERIFICABLE.
 */
import type { DataReading } from '../payroll-data/data-class-reader.service.js';

export type Verdict = 'CUMPLE' | 'NO CUMPLE' | 'NO VERIFICABLE';
export const OPERATORS = ['=', '!=', '>', '<', '>=', '<=', 'ENTRE', 'EN', 'NO EN', 'EXISTE', 'NO EXISTE'] as const;
export type Operator = (typeof OPERATORS)[number];

export interface CriterionLeaf { item: string; operator: Operator; value?: string | number | boolean | null; value2?: string | number | null; values?: Array<string | number>; label?: string }
export interface CriterionGroup { op: 'AND' | 'OR'; items: CriterionNode[] }
export type CriterionNode = CriterionLeaf | CriterionGroup;

export const isGroup = (n: CriterionNode): n is CriterionGroup => (n as CriterionGroup).op === 'AND' || (n as CriterionGroup).op === 'OR';

export type ValueType = 'DECIMAL' | 'INTEGER' | 'TEXT' | 'DATE' | 'BOOLEAN' | 'REFERENCE';

/** Atributos derivados (no son registros de Clases de Datos, se calculan a partir de ellos). */
export const DERIVED_ATTRIBUTES: Record<string, { name: string; valueType: ValueType; from: string }> = {
  'DER.ANTIGUEDAD_ANIOS': { name: 'Antigüedad en la relación laboral (años completos)', valueType: 'INTEGER', from: 'CTR.INICIO_RELACION o CTR.FECHA_INICIO' },
  'DER.ANTIGUEDAD_MESES': { name: 'Antigüedad en la relación laboral (meses completos)', valueType: 'INTEGER', from: 'CTR.INICIO_RELACION o CTR.FECHA_INICIO' },
  'DER.UNIDAD_N1': { name: 'Unidad organizacional de nivel 1', valueType: 'REFERENCE', from: 'CTR.AREA → jerarquía de unidades' },
  'DER.UNIDAD_N2': { name: 'Unidad organizacional de nivel 2', valueType: 'REFERENCE', from: 'CTR.AREA → jerarquía de unidades' },
  'DER.UNIDAD_N3': { name: 'Unidad organizacional de nivel 3', valueType: 'REFERENCE', from: 'CTR.AREA → jerarquía de unidades' },
  'DER.ESTABLECIMIENTO': { name: 'Establecimiento de la posición', valueType: 'REFERENCE', from: 'CTR.POSICION → Position.establishmentId' },
  'DER.GRADO': { name: 'Grado o encasillamiento de la posición', valueType: 'REFERENCE', from: 'CTR.POSICION → Position.gradeId' },
  'DER.TIENE_LICENCIA': { name: 'Registra licencia médica en el período o segmento', valueType: 'BOOLEAN', from: 'LIC.MEDICA' },
  'DER.TIENE_NOVEDAD_HAB': { name: 'Registra novedades de haberes aprobadas en el período', valueType: 'BOOLEAN', from: 'HAB.NOVEDAD' },
  'DER.TIENE_NOVEDAD_DES': { name: 'Registra novedades de descuentos aprobadas en el período', valueType: 'BOOLEAN', from: 'DES.NOVEDAD' },
};

export interface LeafResult { item: string; operator: Operator; expected: string; actual: string | null; verdict: Verdict; recordId?: string | null; label?: string }
export interface Evaluation { verdict: Verdict; leaves: LeafResult[]; explanation: string[] }

/** Valor de un antecedente: lectura de Clases de Datos o derivado (ya resuelto). */
export type AttributeValue = { value: string | number | boolean | null; recordId?: string | null } | undefined;

const toNum = (v: unknown) => (v === null || v === undefined || v === '' ? NaN : Number(v));
const fmt = (v: unknown) => (v === null || v === undefined ? '—' : String(v));

export function readingValue(r: DataReading | undefined): AttributeValue {
  if (!r) return undefined;
  return { value: r.value.value as string | number | boolean, recordId: r.recordId };
}

function compare(leaf: CriterionLeaf, type: ValueType | undefined, attr: AttributeValue): Verdict {
  if (leaf.operator === 'EXISTE') return attr && attr.value !== null && attr.value !== '' && attr.value !== false ? 'CUMPLE' : 'NO CUMPLE';
  if (leaf.operator === 'NO EXISTE') return attr && attr.value !== null && attr.value !== '' && attr.value !== false ? 'NO CUMPLE' : 'CUMPLE';
  if (!attr || attr.value === null || attr.value === undefined) return 'NO VERIFICABLE';
  const numeric = type === 'DECIMAL' || type === 'INTEGER';
  const isDate = type === 'DATE';
  const norm = (v: unknown): number | string | boolean => {
    if (numeric) return toNum(v);
    if (type === 'BOOLEAN') return v === true || v === 'true' || v === 'SI' || v === 1;
    if (isDate) return String(v).slice(0, 10);
    return String(v);
  };
  const a = norm(attr.value);
  if (numeric && Number.isNaN(a as number)) return 'NO VERIFICABLE';
  const cmp = (x: number | string | boolean, y: number | string | boolean) => (x === y ? 0 : x > y ? 1 : -1);
  switch (leaf.operator) {
    case '=': return cmp(a, norm(leaf.value)) === 0 ? 'CUMPLE' : 'NO CUMPLE';
    case '!=': return cmp(a, norm(leaf.value)) !== 0 ? 'CUMPLE' : 'NO CUMPLE';
    case '>': return cmp(a, norm(leaf.value)) > 0 ? 'CUMPLE' : 'NO CUMPLE';
    case '<': return cmp(a, norm(leaf.value)) < 0 ? 'CUMPLE' : 'NO CUMPLE';
    case '>=': return cmp(a, norm(leaf.value)) >= 0 ? 'CUMPLE' : 'NO CUMPLE';
    case '<=': return cmp(a, norm(leaf.value)) <= 0 ? 'CUMPLE' : 'NO CUMPLE';
    case 'ENTRE': return cmp(a, norm(leaf.value)) >= 0 && cmp(a, norm(leaf.value2)) <= 0 ? 'CUMPLE' : 'NO CUMPLE';
    case 'EN': return (leaf.values ?? []).some((v) => cmp(a, norm(v)) === 0) ? 'CUMPLE' : 'NO CUMPLE';
    case 'NO EN': return (leaf.values ?? []).every((v) => cmp(a, norm(v)) !== 0) ? 'CUMPLE' : 'NO CUMPLE';
    default: return 'NO VERIFICABLE';
  }
}

const expectedText = (l: CriterionLeaf) => (l.operator === 'ENTRE' ? `${fmt(l.value)} y ${fmt(l.value2)}` : l.operator === 'EN' || l.operator === 'NO EN' ? (l.values ?? []).join(', ') : l.operator === 'EXISTE' || l.operator === 'NO EXISTE' ? '' : fmt(l.value));

/** Evalúa un árbol de criterios contra los antecedentes (lectura por código de elemento). */
export function evaluateCriteria(node: CriterionNode | null | undefined, attr: (item: string) => AttributeValue, types: Record<string, ValueType>): Evaluation {
  const leaves: LeafResult[] = [];
  const walk = (n: CriterionNode): Verdict => {
    if (isGroup(n)) {
      if (!n.items.length) return 'CUMPLE';
      const vs = n.items.map(walk);
      if (n.op === 'AND') return vs.includes('NO CUMPLE') ? 'NO CUMPLE' : vs.includes('NO VERIFICABLE') ? 'NO VERIFICABLE' : 'CUMPLE';
      return vs.includes('CUMPLE') ? 'CUMPLE' : vs.includes('NO VERIFICABLE') ? 'NO VERIFICABLE' : 'NO CUMPLE';
    }
    const a = attr(n.item);
    const verdict = compare(n, types[n.item], a);
    leaves.push({ item: n.item, operator: n.operator, expected: expectedText(n), actual: a ? fmt(a.value) : null, verdict, recordId: a?.recordId ?? null, label: n.label });
    return verdict;
  };
  const verdict = node ? walk(node) : 'CUMPLE';
  const explanation = leaves.map((l) => `${l.label ?? l.item} ${l.operator}${l.expected ? ` ${l.expected}` : ''}: ${l.verdict}${l.actual !== null ? ` (valor ${l.actual})` : ' (sin antecedente)'}`);
  return { verdict, leaves, explanation };
}

/** Grupo objetivo: incluye si cumple la inclusión y NO cumple la exclusión (NO VERIFICABLE se propaga). */
export function evaluateGroup(include: CriterionNode | null | undefined, exclude: CriterionNode | null | undefined, attr: (item: string) => AttributeValue, types: Record<string, ValueType>) {
  const inc = evaluateCriteria(include, attr, types);
  const hasExclude = !!exclude && (!isGroup(exclude) || exclude.items.length > 0);
  const exc = hasExclude ? evaluateCriteria(exclude, attr, types) : null;
  let verdict: Verdict = inc.verdict;
  if (verdict === 'CUMPLE' && exc) verdict = exc.verdict === 'CUMPLE' ? 'NO CUMPLE' : exc.verdict === 'NO VERIFICABLE' ? 'NO VERIFICABLE' : 'CUMPLE';
  const explanation = [...inc.explanation.map((x) => `Inclusión — ${x}`), ...(exc ? exc.explanation.map((x) => `Exclusión — ${x}`) : [])];
  if (exc?.verdict === 'CUMPLE') explanation.push('Excluido por los criterios de exclusión');
  return { verdict, include: inc, exclude: exc, explanation };
}

/** Elementos usados por los criterios (para validar contra el catálogo). */
export function criteriaItems(node: CriterionNode | null | undefined): string[] {
  const out = new Set<string>();
  const walk = (n: CriterionNode) => (isGroup(n) ? n.items.forEach(walk) : out.add(n.item));
  if (node) walk(node);
  return [...out];
}

/** Validación estructural: operadores conocidos, valores coherentes, profundidad acotada. */
export function validateCriteria(node: unknown, known: Record<string, ValueType>, where = 'Criterios'): string[] {
  const errors: string[] = [];
  const walk = (n: unknown, depth: number) => {
    if (depth > 6) { errors.push(`${where}: anidamiento máximo 6 niveles`); return; }
    if (!n || typeof n !== 'object') { errors.push(`${where}: nodo inválido`); return; }
    const g = n as CriterionGroup;
    if (g.op === 'AND' || g.op === 'OR') {
      if (!Array.isArray(g.items)) { errors.push(`${where}: grupo ${g.op} sin elementos`); return; }
      g.items.forEach((x) => walk(x, depth + 1));
      return;
    }
    const l = n as CriterionLeaf;
    if (!l.item || !known[l.item]) { errors.push(`${where}: elemento ${l.item ?? '(vacío)'} no existe en el catálogo de Clases de Datos`); return; }
    if (!(OPERATORS as readonly string[]).includes(l.operator)) { errors.push(`${where}: operador ${l.operator} no admitido`); return; }
    const t = known[l.item];
    if (['>', '<', '>=', '<=', 'ENTRE'].includes(l.operator) && !['DECIMAL', 'INTEGER', 'DATE'].includes(t)) errors.push(`${where}: ${l.item} (${t}) no admite el operador ${l.operator}`);
    if (['=', '!=', '>', '<', '>=', '<='].includes(l.operator) && (l.value === undefined || l.value === null || l.value === '')) errors.push(`${where}: ${l.item} ${l.operator} requiere un valor`);
    if (l.operator === 'ENTRE' && (l.value == null || l.value2 == null || l.value === '' || l.value2 === '')) errors.push(`${where}: ${l.item} ENTRE requiere dos valores`);
    if ((l.operator === 'EN' || l.operator === 'NO EN') && !l.values?.length) errors.push(`${where}: ${l.item} ${l.operator} requiere una lista de valores`);
    if ((t === 'DECIMAL' || t === 'INTEGER') && ['=', '!=', '>', '<', '>=', '<='].includes(l.operator) && Number.isNaN(Number(l.value))) errors.push(`${where}: ${l.item} requiere un valor numérico`);
  };
  if (node !== null && node !== undefined) walk(node, 0);
  return errors;
}
