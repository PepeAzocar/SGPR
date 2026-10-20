import type { PayrollEngineRegime } from '../generated/prisma/enums.js';

/**
 * Selección del régimen del motor de nómina (D1/D2).
 *
 * La familia la define LaborRegime.engineRegime (asignada por migración). Por
 * compatibilidad histórica, un contrato registrado con el tipo antiguo
 * CODIGO_TRABAJO/HONORARIOS se clasifica como HONORARIOS: nunca se procesa con
 * los algoritmos del Código del Trabajo.
 */
export const NOT_CALCULATED_REGIME = 'NO_CALCULADO_REGIMEN_NO_IMPLEMENTADO';

/** Familias con cálculo implementado. Se amplía solo con código revisado. */
export const IMPLEMENTED_ENGINE_REGIMES: ReadonlySet<PayrollEngineRegime> = new Set<PayrollEngineRegime>(['CODIGO_TRABAJO']);

export interface RegimeSource {
  laborRegime: { code: string; engineRegime: PayrollEngineRegime | null };
  contractType: { code: string };
}

export function resolveEngineRegime(contract: RegimeSource): PayrollEngineRegime | null {
  if (contract.laborRegime.code === 'CODIGO_TRABAJO' && contract.contractType.code === 'HONORARIOS') return 'HONORARIOS';
  return contract.laborRegime.engineRegime;
}

export function isCalculableWithCodigoTrabajo(contract: RegimeSource): boolean {
  const regime = resolveEngineRegime(contract);
  return regime === 'CODIGO_TRABAJO' && IMPLEMENTED_ENGINE_REGIMES.has(regime);
}
