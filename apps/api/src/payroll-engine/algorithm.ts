/**
 * Motor de cálculo (C1): contratos de algoritmos y registro con dependencias.
 *
 * Un algoritmo se identifica por código + versión, declara los regímenes del motor en
 * que aplica y los algoritmos de los que depende. El registro valida el catálogo
 * (códigos únicos, dependencias existentes y del mismo régimen, sin ciclos) y entrega
 * el plan de ejecución ordenado por dependencias. Los algoritmos CT-01..CT-10 se
 * registran en C2; hasta entonces la ruta CT usa un algoritmo transitorio declarado.
 */
import type { Prisma } from '../generated/prisma/client.js';
import type { CalcContext, ContractSnapshot, Decimal, OutLine, Totals } from '../payroll-run/calculation-types.js';
import type { EngineParameters } from './engine-parameters.js';
import type { ProcedureApplicability } from './procedure-applicability.js';
import type { DefinitionEvaluation } from './procedure-definition.js';
import type { PayrollSegment } from './splitter.js';
import type { AccumulatorValue } from './accumulators.js';

export type EngineRegime = 'CODIGO_TRABAJO' | 'ESTATUTO_ADMINISTRATIVO' | 'ESTATUTO_MUNICIPAL' | 'APS_SALUD' | 'HONORARIOS' | string;

/** Estado compartido entre algoritmos de una liquidación (aritmética Decimal). */
export interface EngineState {
  lines: OutLine[];
  contracts: ContractSnapshot[];
  /** Valores intermedios nombrados (p. ej. BASE_IMPONIBLE) para algoritmos dependientes. */
  values: Map<string, Decimal>;
  /** Antecedentes de texto derivados (p. ej. tipo de contrato) para algoritmos dependientes. */
  info: Map<string, string>;
  totals: Totals | null;
  notes: string[];
  /** PROC-001: aplicabilidad por contrato de los procedimientos con versión vigente. */
  applicability?: Map<string, ProcedureApplicability>;
  /** PROC-002: regla aplicada por contrato (traza legible del procedimiento). */
  rules?: Map<string, unknown[]>;
  /** Splitter: segmentos del período por contrato (CORE-SPLITTER). */
  segments?: PayrollSegment[];
  /** Motor parametrizable: valores finales de los acumuladores (CORE-ACUMULADORES). */
  accumulators?: AccumulatorValue[];
}

export interface AlgorithmRun {
  ctx: CalcContext;
  state: EngineState;
  params: EngineParameters;
}

export interface PayrollAlgorithm {
  code: string;
  version: number;
  description: string;
  regimes: EngineRegime[];
  dependsOn: string[];
  /** Algoritmo provisional (será reemplazado; no es definitivo para el régimen). */
  transitional?: boolean;
  /**
   * LEGAL: algoritmo normativo obligatorio (no lo modifica el operador); CORE: lectura de
   * antecedentes; CONFIGURABLE: evalúa las fórmulas del operador (Def. Proc. Cálculo).
   */
  kind?: 'LEGAL' | 'CORE' | 'CONFIGURABLE';
  /** Conceptos que produce y parámetros legales que consulta (catálogo administrativo). */
  concepts?: string[];
  parameterCodes?: string[];
  /**
   * PROC-001: aplicabilidad configurable (versionada) por contrato; el algoritmo omite los
   * contratos excluidos. Sin la marca, el procedimiento no admite versiones de aplicabilidad.
   */
  applicability?: 'PER_CONTRACT';
  run(input: AlgorithmRun): Promise<void>;
}

export interface AlgorithmTrace {
  code: string;
  version: number;
  transitional: boolean;
  startedAt: string;
  durationMs: number;
  linesAdded: string[];
  parameters: Array<{ code: string; id: string; version: number; scope?: string | null }>;
  /** PROC-001: versión de aplicabilidad usada y resultado por contrato (incluidas exclusiones). */
  procedure?: ProcedureApplicability;
  /** PROC-002: definición configurable evaluada en paralelo y su comparación con el algoritmo legal. */
  definition?: DefinitionEvaluation;
  /** PROC-002: regla aplicada por contrato (rama, antecedentes, tasas y montos). */
  rules?: unknown[];
}

export class AlgorithmRegistryError extends Error {}

export class AlgorithmRegistry {
  private readonly byCode = new Map<string, PayrollAlgorithm>();

  constructor(algorithms: PayrollAlgorithm[] = []) {
    for (const a of algorithms) this.register(a);
  }

  register(a: PayrollAlgorithm) {
    if (this.byCode.has(a.code)) throw new AlgorithmRegistryError(`Algoritmo ${a.code} registrado dos veces`);
    this.byCode.set(a.code, a);
  }

  list(): PayrollAlgorithm[] {
    return [...this.byCode.values()];
  }

  get(code: string): PayrollAlgorithm | undefined {
    return this.byCode.get(code);
  }

  /** Plan del régimen ordenado por dependencias (orden estable por código). */
  plan(regime: EngineRegime): PayrollAlgorithm[] {
    const scoped = this.list().filter((a) => a.regimes.includes(regime));
    const byCode = new Map(scoped.map((a) => [a.code, a]));
    for (const a of scoped) {
      for (const d of a.dependsOn) {
        if (!byCode.has(d)) throw new AlgorithmRegistryError(`El algoritmo ${a.code} depende de ${d}, que no está registrado para el régimen ${regime}`);
      }
    }
    const ordered: PayrollAlgorithm[] = [];
    const state = new Map<string, 'visiting' | 'done'>();
    const visit = (a: PayrollAlgorithm, path: string[]) => {
      const s = state.get(a.code);
      if (s === 'done') return;
      if (s === 'visiting') throw new AlgorithmRegistryError(`Dependencia circular: ${[...path, a.code].join(' → ')}`);
      state.set(a.code, 'visiting');
      for (const d of [...a.dependsOn].sort()) visit(byCode.get(d)!, [...path, a.code]);
      state.set(a.code, 'done');
      ordered.push(a);
    };
    for (const a of [...scoped].sort((x, y) => x.code.localeCompare(y.code))) visit(a, []);
    return ordered;
  }
}

export type EngineTrace = Prisma.InputJsonValue;
