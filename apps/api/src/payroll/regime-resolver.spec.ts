import { isCalculableWithCodigoTrabajo, resolveEngineRegime } from './regime-resolver.js';

const contract = (code: string, engineRegime: Parameters<typeof resolveEngineRegime>[0]['laborRegime']['engineRegime'], type: string) => ({
  laborRegime: { code, engineRegime },
  contractType: { code: type },
});

describe('regime-resolver (D1/D2)', () => {
  it('Código del Trabajo se calcula con su motor', () => {
    expect(resolveEngineRegime(contract('CODIGO_TRABAJO', 'CODIGO_TRABAJO', 'INDEFINIDO'))).toBe('CODIGO_TRABAJO');
    expect(isCalculableWithCodigoTrabajo(contract('CODIGO_TRABAJO', 'CODIGO_TRABAJO', 'PLAZO_FIJO'))).toBe(true);
  });

  it('Honorarios es un régimen propio y no usa el motor del Código del Trabajo', () => {
    expect(resolveEngineRegime(contract('HONORARIOS', 'HONORARIOS', 'HONORARIOS'))).toBe('HONORARIOS');
    expect(isCalculableWithCodigoTrabajo(contract('HONORARIOS', 'HONORARIOS', 'HONORARIOS'))).toBe(false);
  });

  it('compatibilidad histórica: el tipo antiguo CODIGO_TRABAJO/HONORARIOS se clasifica como Honorarios', () => {
    expect(resolveEngineRegime(contract('CODIGO_TRABAJO', 'CODIGO_TRABAJO', 'HONORARIOS'))).toBe('HONORARIOS');
    expect(isCalculableWithCodigoTrabajo(contract('CODIGO_TRABAJO', 'CODIGO_TRABAJO', 'HONORARIOS'))).toBe(false);
  });

  it('regímenes sin motor implementado o sin familia no se calculan con Código del Trabajo', () => {
    expect(isCalculableWithCodigoTrabajo(contract('LEY_19070', 'ESTATUTO_DOCENTE', 'TITULAR'))).toBe(false);
    expect(isCalculableWithCodigoTrabajo(contract('LEY_19378', 'APS_19378', 'CONTRATA'))).toBe(false);
    expect(resolveEngineRegime(contract('LEY_21109', null, 'X'))).toBeNull();
    expect(isCalculableWithCodigoTrabajo(contract('LEY_21109', null, 'X'))).toBe(false);
  });
});
