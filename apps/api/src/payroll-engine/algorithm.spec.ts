import { AlgorithmRegistry, AlgorithmRegistryError, type PayrollAlgorithm } from './algorithm.js';
import { ctRoute } from './ct-route.js';
import { formulaAlgorithm } from './configurable-formulas.js';
import { accumulatorAlgorithm } from './accumulators.js';
import { LEGAL_PARAMETER_CATALOG } from '../legal-parameters/catalog.js';

const alg = (code: string, dependsOn: string[] = [], regimes = ['CODIGO_TRABAJO']): PayrollAlgorithm => ({ code, version: 1, description: code, regimes, dependsOn, run: async () => undefined });

describe('registro de algoritmos del motor', () => {
  it('ordena el plan por dependencias', () => {
    const r = new AlgorithmRegistry([alg('C', ['B']), alg('A'), alg('B', ['A'])]);
    expect(r.plan('CODIGO_TRABAJO').map((a) => a.code)).toEqual(['A', 'B', 'C']);
  });
  it('rechaza códigos duplicados', () => {
    expect(() => new AlgorithmRegistry([alg('A'), alg('A')])).toThrow(AlgorithmRegistryError);
  });
  it('rechaza dependencias inexistentes o de otro régimen', () => {
    expect(() => new AlgorithmRegistry([alg('B', ['X'])]).plan('CODIGO_TRABAJO')).toThrow(/depende de X/);
    expect(() => new AlgorithmRegistry([alg('A', [], ['HONORARIOS']), alg('B', ['A'])]).plan('CODIGO_TRABAJO')).toThrow(/no está registrado para el régimen/);
  });
  it('rechaza dependencias circulares', () => {
    expect(() => new AlgorithmRegistry([alg('A', ['B']), alg('B', ['A'])]).plan('CODIGO_TRABAJO')).toThrow(/circular/);
  });
  it('un régimen sin algoritmos tiene plan vacío (no calculable)', () => {
    expect(new AlgorithmRegistry([alg('A')]).plan('ESTATUTO_ADMINISTRATIVO')).toEqual([]);
  });
  it('ruta CT (C2): splitter, CT-01..CT-10 en orden de dependencias, fórmulas configurables tras CT-01, sin transitorios', () => {
    const r = new AlgorithmRegistry([...ctRoute({ prisma: {} as never, reader: {} as never }), formulaAlgorithm({ prisma: {} as never }), formulaAlgorithm({ prisma: {} as never }, 'POST'), accumulatorAlgorithm({ prisma: {} as never })]);
    const plan = r.plan('CODIGO_TRABAJO').map((a) => a.code);
    // LM-5 agregó CT-01L y SG-01 CT-07S; el splitter (CORE-SPLITTER) va tras los antecedentes y antes del sueldo.
    // Motor parametrizable (C3.0): fórmulas POST tras CT-08/CT-10 y acumuladores al final.
    expect(plan).toEqual(['CORE-ANTECEDENTES', 'CORE-SPLITTER', 'CT-01', 'CORE-FORMULAS', 'CT-01L', 'CT-02', 'CT-03', 'CT-04', 'CT-05', 'CT-06', 'CT-07', 'CT-07S', 'CT-08', 'CT-10', 'CORE-FORMULAS-POST', 'CT-09', 'CORE-ACUMULADORES']);
    expect(r.list().filter((a) => a.kind === 'LEGAL').map((a) => a.code).sort()).toEqual(['CT-01', 'CT-01L', 'CT-02', 'CT-03', 'CT-04', 'CT-05', 'CT-06', 'CT-07', 'CT-07S', 'CT-08', 'CT-09', 'CT-10']);
    expect(r.list().find((a) => a.code === 'CORE-SPLITTER')?.kind).toBe('CORE');
    expect(r.list().find((a) => a.code === 'CORE-FORMULAS')?.kind).toBe('CONFIGURABLE');
    expect(r.list().some((a) => a.transitional)).toBe(false);
    expect(plan.at(-1)).toBe('CORE-ACUMULADORES');
  });
  it('catálogo CT: cada parámetro legal declarado existe en el catálogo de parámetros', () => {
    const known = new Set(LEGAL_PARAMETER_CATALOG.map((p) => p.code));
    const declared = ctRoute({ prisma: {} as never, reader: {} as never }).flatMap((a) => a.parameterCodes ?? []);
    expect(declared.filter((c) => !known.has(c))).toEqual([]);
  });
});
