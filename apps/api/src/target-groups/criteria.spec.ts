/** Motor parametrizable — selector de Clases de Datos: operadores, tipos, AND/OR, exclusiones y no verificables. */
import { evaluateCriteria, evaluateGroup, validateCriteria, type CriterionNode, type ValueType } from './criteria.js';

const types: Record<string, ValueType> = { 'CTR.SUELDO_BASE': 'DECIMAL', 'CTR.CENTRO_COSTO': 'REFERENCE', 'CTR.FECHA_INICIO': 'DATE', 'PRE.TRABAJO_PESADO': 'BOOLEAN', 'CTR.JORNADA_SEMANAL': 'INTEGER', 'DER.ANTIGUEDAD_ANIOS': 'INTEGER' };
const data: Record<string, { value: string | number | boolean | null; recordId?: string }> = {
  'CTR.SUELDO_BASE': { value: '1200000', recordId: 'r1' }, 'CTR.CENTRO_COSTO': { value: 'cc-edu', recordId: 'r2' }, 'CTR.FECHA_INICIO': { value: '2024-03-01' },
  'PRE.TRABAJO_PESADO': { value: false }, 'CTR.JORNADA_SEMANAL': { value: '42' }, 'DER.ANTIGUEDAD_ANIOS': { value: 2 },
};
const attr = (i: string) => data[i];
const leaf = (item: string, operator: string, value?: unknown, extra: Record<string, unknown> = {}) => ({ item, operator, value, ...extra }) as CriterionNode;

describe('selector de Clases de Datos', () => {
  it('operadores de comparación respetando el tipo de dato', () => {
    const cases: Array<[CriterionNode, string]> = [
      [leaf('CTR.SUELDO_BASE', '=', 1200000), 'CUMPLE'], [leaf('CTR.SUELDO_BASE', '!=', 1200000), 'NO CUMPLE'],
      [leaf('CTR.SUELDO_BASE', '>', 1000000), 'CUMPLE'], [leaf('CTR.SUELDO_BASE', '<', 1000000), 'NO CUMPLE'],
      [leaf('CTR.SUELDO_BASE', '>=', '1200000'), 'CUMPLE'], [leaf('CTR.SUELDO_BASE', '<=', 1199999), 'NO CUMPLE'],
      [leaf('CTR.SUELDO_BASE', 'ENTRE', 1000000, { value2: 1500000 }), 'CUMPLE'],
      [leaf('CTR.CENTRO_COSTO', 'EN', undefined, { values: ['cc-adm', 'cc-edu'] }), 'CUMPLE'], [leaf('CTR.CENTRO_COSTO', 'NO EN', undefined, { values: ['cc-edu'] }), 'NO CUMPLE'],
      [leaf('CTR.FECHA_INICIO', '<', '2025-01-01'), 'CUMPLE'], [leaf('CTR.JORNADA_SEMANAL', '=', 42), 'CUMPLE'],
      [leaf('PRE.TRABAJO_PESADO', 'EXISTE'), 'NO CUMPLE'], [leaf('CTR.SUELDO_BASE', 'EXISTE'), 'CUMPLE'], [leaf('CTR.AREA', 'NO EXISTE'), 'CUMPLE'],
      [leaf('DER.ANTIGUEDAD_ANIOS', '>=', 1), 'CUMPLE'],
    ];
    for (const [n, v] of cases) expect([JSON.stringify(n), evaluateCriteria(n, attr, types).verdict]).toEqual([JSON.stringify(n), v]);
  });

  it('AND / OR anidados y antecedente ausente = NO VERIFICABLE (nunca falso)', () => {
    const missing = leaf('CTR.AREA', '=', 'x');
    expect(evaluateCriteria({ op: 'AND', items: [leaf('CTR.SUELDO_BASE', '>', 1), missing] }, attr, types).verdict).toBe('NO VERIFICABLE');
    expect(evaluateCriteria({ op: 'AND', items: [leaf('CTR.SUELDO_BASE', '<', 1), missing] }, attr, types).verdict).toBe('NO CUMPLE');
    expect(evaluateCriteria({ op: 'OR', items: [leaf('CTR.SUELDO_BASE', '>', 1), missing] }, attr, types).verdict).toBe('CUMPLE');
    expect(evaluateCriteria({ op: 'OR', items: [leaf('CTR.SUELDO_BASE', '<', 1), missing] }, attr, types).verdict).toBe('NO VERIFICABLE');
    const r = evaluateCriteria({ op: 'AND', items: [leaf('CTR.SUELDO_BASE', '>=', 1000000), { op: 'OR', items: [leaf('CTR.CENTRO_COSTO', '=', 'cc-edu'), leaf('CTR.JORNADA_SEMANAL', '<', 30)] }] }, attr, types);
    expect(r.verdict).toBe('CUMPLE');
    expect(r.explanation[0]).toMatch(/CTR.SUELDO_BASE >= 1000000: CUMPLE \(valor 1200000\)/);
  });

  it('exclusión: cumple la inclusión pero está excluido', () => {
    const g = evaluateGroup(leaf('CTR.SUELDO_BASE', '>', 0), leaf('CTR.CENTRO_COSTO', '=', 'cc-edu'), attr, types);
    expect(g.verdict).toBe('NO CUMPLE');
    expect(g.explanation.at(-1)).toMatch(/Excluido/);
    expect(evaluateGroup(leaf('CTR.SUELDO_BASE', '>', 0), { op: 'AND', items: [] }, attr, types).verdict).toBe('CUMPLE');
  });

  it('validación: elementos del catálogo, operadores por tipo y valores requeridos (sin SQL ni código)', () => {
    expect(validateCriteria(leaf('CTR.SUELDO_BASE', '>', 1), types)).toEqual([]);
    expect(validateCriteria(leaf('X.NO_EXISTE', '=', 1), types)[0]).toMatch(/no existe en el catálogo/);
    expect(validateCriteria(leaf('CTR.CENTRO_COSTO', '>', 'a'), types)[0]).toMatch(/no admite el operador/);
    expect(validateCriteria(leaf('CTR.SUELDO_BASE', 'LIKE', 1), types)[0]).toMatch(/no admitido/);
    expect(validateCriteria(leaf('CTR.SUELDO_BASE', '=', "1; DROP TABLE x"), types)[0]).toMatch(/valor numérico/);
    expect(validateCriteria(leaf('CTR.SUELDO_BASE', 'ENTRE', 1), types)[0]).toMatch(/dos valores/);
  });
});
