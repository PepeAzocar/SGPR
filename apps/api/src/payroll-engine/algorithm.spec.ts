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
  it('ruta CT registrada: antecedentes → transitorio → totales; el transitorio está declarado', () => {
    const r = new AlgorithmRegistry(ctRoute({ prisma: {} as never, reader: {} as never, calculator: {} as never }));
    const plan = r.plan('CODIGO_TRABAJO');
    expect(plan.map((a) => a.code)).toEqual(['CORE-ANTECEDENTES', 'CT-TRANSITORIO', 'CORE-TOTALES']);
    expect(plan.filter((a) => a.transitional).map((a) => a.code)).toEqual(['CT-TRANSITORIO']);
    expect(plan.some((a) => /^CT-\d{2}$/.test(a.code))).toBe(false);
  });
});
