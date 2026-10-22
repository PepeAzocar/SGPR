import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { DataClassReader } from '../payroll-data/data-class-reader.service.js';
import { LegalParameterResolutionError, LegalParameterResolverService } from '../legal-parameters/legal-parameter-resolver.service.js';
import { IMPLEMENTED_ENGINE_REGIMES, NOT_CALCULATED_REGIME, resolveEngineRegime } from '../payroll/regime-resolver.js';
import type { PayrollEngineRegime } from '../generated/prisma/enums.js';
import type { Prisma } from '../generated/prisma/client.js';
import { ref, type CalcContext, type EmployeeCalculator, type Outcome } from '../payroll-run/calculation-types.js';
import { AlgorithmRegistry, type AlgorithmTrace, type EngineState } from './algorithm.js';
import { EngineParameters } from './engine-parameters.js';
import { CalculationDataError, ctRoute } from './ct-route.js';
import { formulaAlgorithm, prepareStandalone } from './configurable-formulas.js';
import { evaluateProcedure } from './procedure-applicability.js';

export const ENGINE_VERSION = 'C2.3';

/**
 * Selección del régimen del motor (D1/D2) para una liquidación: la familia del régimen
 * jurídico del proceso; un contrato del tipo antiguo Código del Trabajo/Honorarios se
 * trata como HONORARIOS. Solo las familias implementadas tienen ruta de cálculo.
 */
@Injectable()
export class RegimeResolver {
  constructor(private readonly prisma: PrismaService) {}

  async resolve(ctx: CalcContext): Promise<{ regime: PayrollEngineRegime | null; implemented: boolean }> {
    const primary = [...ctx.contracts].sort((a, b) => (a.from === b.from ? (a.contractId < b.contractId ? -1 : 1) : a.from < b.from ? -1 : 1))[0];
    const typeId = primary ? ref(primary.values, 'CTR.CALIDAD') : null;
    const type = typeId ? await this.prisma.contractType.findUnique({ where: { id: typeId }, select: { code: true } }) : null;
    const regime = resolveEngineRegime({ laborRegime: { code: ctx.laborRegime.code, engineRegime: ctx.laborRegime.engineRegime as PayrollEngineRegime | null }, contractType: { code: type?.code ?? '' } });
    return { regime, implemented: !!regime && IMPLEMENTED_ENGINE_REGIMES.has(regime) };
  }
}

/**
 * Motor de cálculo (C1). Resuelve el régimen; los no implementados quedan
 * NO_CALCULADO_REGIMEN_NO_IMPLEMENTADO (sin liquidación, por lo tanto nunca
 * autorizable para pago). Para el Código del Trabajo ejecuta el plan del registro en
 * orden de dependencias y deja la traza de cada algoritmo (código, versión, si es
 * transitorio, duración, líneas y parámetros legales usados).
 */
@Injectable()
export class PayrollEngineService implements EmployeeCalculator {
  readonly registry: AlgorithmRegistry;
  private readonly formulas: ReturnType<typeof formulaAlgorithm>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: DataClassReader,
    private readonly legal: LegalParameterResolverService,
    private readonly regimes: RegimeResolver,
  ) {
    // Un solo motor: los algoritmos legales de la ruta y el paso de fórmulas configurables.
    this.formulas = formulaAlgorithm({ prisma, reader });
    this.registry = new AlgorithmRegistry([...ctRoute({ prisma, reader }), this.formulas]);
    for (const r of IMPLEMENTED_ENGINE_REGIMES) this.registry.plan(r); // valida el catálogo al iniciar
  }

  async calculate(ctx: CalcContext): Promise<Outcome> {
    const { regime, implemented } = await this.regimes.resolve(ctx);
    if (!implemented || !regime) {
      if (ctx.simulation) return this.simulateConceptsOnly(ctx, regime);
      return { kind: 'NOT_CALCULATED', code: NOT_CALCULATED_REGIME, message: `El régimen ${regime ?? ctx.laborRegime.code} no tiene cálculo implementado` };
    }
    const state: EngineState = { lines: [], contracts: [], values: new Map(), info: new Map(), totals: null, notes: [], applicability: new Map() };
    const params = new EngineParameters(this.legal);
    const executed: AlgorithmTrace[] = [];
    try {
      for (const a of this.registry.plan(regime)) {
        const t0 = Date.now();
        const before = state.lines.length;
        // PROC-001: aplicabilidad versionada por contrato (sin versión vigente: comportamiento original).
        const procedure = a.applicability ? await evaluateProcedure({ prisma: this.prisma, reader: this.reader }, ctx, a.code) : null;
        if (procedure) {
          state.applicability!.set(a.code, procedure);
          for (const c of procedure.contracts.filter((x) => x.verdict === 'NO VERIFICABLE')) params.block(`Procedimiento ${a.code} v${procedure.version}: aplicabilidad no verificable para el contrato ${c.contractId} — ${c.reason}`);
        }
        await a.run({ ctx, state, params });
        const used = params.takeUsed();
        // Cada línea conserva el algoritmo que la produjo y los parámetros legales que usó.
        for (const l of state.lines.slice(before)) {
          l.algorithmCode = a.code;
          l.algorithmVersion = a.version;
          l.parameters ??= used;
        }
        executed.push({
          code: a.code, version: a.version, transitional: !!a.transitional, startedAt: new Date(t0).toISOString(), durationMs: Date.now() - t0,
          linesAdded: state.lines.slice(before).map((l) => l.conceptCode), parameters: used,
          ...(procedure ? { procedure } : {}),
        });
      }
    } catch (err) {
      if (err instanceof CalculationDataError) return { kind: 'ERROR', code: err.code, message: err.message };
      if (err instanceof LegalParameterResolutionError) return { kind: 'ERROR', code: 'LEGAL_PARAMETER', message: err.message };
      throw err;
    }
    if (!state.totals) return { kind: 'ERROR', code: 'ENGINE_NO_TOTALS', message: 'El plan del régimen no produjo totales' };
    const trace = {
      engineVersion: ENGINE_VERSION, regime, dataAsOf: ctx.asOf.toISOString(),
      transitional: executed.some((e) => e.transitional), algorithms: executed, notes: state.notes, blocks: params.blocks,
      // Fase 14: elegibilidad y cálculo de cada concepto configurable evaluado (aplique o no).
      eligibility: state.info.has('ELIGIBILITY') ? JSON.parse(state.info.get('ELIGIBILITY')!) : [],
      ...(ctx.simulation ? { simulation: ctx.simulation } : {}),
    };
    return {
      kind: 'CALCULATED', lines: state.lines, totals: state.totals, contracts: state.contracts, trace: trace as unknown as Prisma.InputJsonValue,
      employerCost: state.values.get('COSTO_EMPLEADOR'), blocks: params.blocks,
    };
  }

  /**
   * BIE-004: simulación de conceptos configurables para un régimen sin motor legal
   * (Ley 19.464, 19.070, 19.378): elegibilidad y cálculo del mismo paso CORE-FORMULAS, sin
   * algoritmos legales ni totales. El resultado nunca es una liquidación (no se persiste ni
   * puede autorizarse para pago).
   */
  private async simulateConceptsOnly(ctx: CalcContext, regime: PayrollEngineRegime | null): Promise<Outcome> {
    const state: EngineState = { lines: [], contracts: [], values: new Map(), info: new Map(), totals: null, notes: [], applicability: new Map() };
    const params = new EngineParameters(this.legal);
    prepareStandalone(ctx, state);
    const procedures = [];
    try {
      if (ctx.simulation?.procedureVersionId) {
        const v = await this.prisma.calculationProcedureVersion.findUnique({ where: { id: ctx.simulation.procedureVersionId }, select: { procedureCode: true } });
        const p = v ? await evaluateProcedure({ prisma: this.prisma, reader: this.reader }, ctx, v.procedureCode) : null;
        if (p) procedures.push(p);
      }
      await this.formulas.run({ ctx, state, params });
    } catch (err) {
      if (err instanceof LegalParameterResolutionError) return { kind: 'ERROR', code: 'LEGAL_PARAMETER', message: err.message };
      throw err;
    }
    const message = `El régimen ${regime ?? ctx.laborRegime.code} no tiene motor legal implementado: simulación del concepto sin liquidación pagable`;
    const trace = {
      engineVersion: ENGINE_VERSION, regime, legalEngine: false, dataAsOf: ctx.asOf.toISOString(), algorithms: [{ code: this.formulas.code, version: this.formulas.version }],
      notes: state.notes, blocks: params.blocks, eligibility: state.info.has('ELIGIBILITY') ? JSON.parse(state.info.get('ELIGIBILITY')!) : [], simulation: ctx.simulation,
      // PROC-001: los procedimientos legales no se ejecutan sin motor del régimen; su aplicabilidad simulada se informa.
      procedures,
    };
    return { kind: 'CONCEPT_SIMULATION', code: NOT_CALCULATED_REGIME, message, trace: trace as unknown as Prisma.InputJsonValue, blocks: params.blocks };
  }
}
