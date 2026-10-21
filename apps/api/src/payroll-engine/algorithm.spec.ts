import { AlgorithmRegistry, AlgorithmRegistryError, type PayrollAlgorithm } from './algorithm.js';
import { ctRoute } from './ct-route.js';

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
  it('ruta CT (C2): CT-01..CT-10 en orden de dependencias, sin algoritmos transitorios', () => {
    const r = new AlgorithmRegistry(ctRoute({ prisma: {} as never, reader: {} as never }));
    const plan = r.plan('CODIGO_TRABAJO').map((a) => a.code);
    expect(plan).toEqual(['CORE-ANTECEDENTES', 'CT-01', 'CT-02', 'CT-03', 'CT-04', 'CT-05', 'CT-06', 'CT-07', 'CT-08', 'CT-10', 'CT-09']);
    expect(r.list().some((a) => a.transitional)).toBe(false);
    expect(plan.at(-1)).toBe('CT-09');
  });
});
