import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { DataClassReader } from '../payroll-data/data-class-reader.service.js';
import { LegalParameterResolutionError, LegalParameterResolverService } from '../legal-parameters/legal-parameter-resolver.service.js';
import { IMPLEMENTED_ENGINE_REGIMES, NOT_CALCULATED_REGIME, resolveEngineRegime } from '../payroll/regime-resolver.js';
import type { PayrollEngineRegime } from '../generated/prisma/enums.js';
import type { Prisma } from '../generated/prisma/client.js';
import { ref, type CalcContext, type Decimal, type EmployeeCalculator, type Outcome } from '../payroll-run/calculation-types.js';
import { AlgorithmRegistry, type AlgorithmTrace, type EngineState, type PayrollAlgorithm } from './algorithm.js';
import { type SeqStep, validateSequence, type Zone } from './sequence.js';
import { EngineParameters } from './engine-parameters.js';
import { CalculationDataError, ctRoute } from './ct-route.js';
import { formulaAlgorithm, prepareStandalone } from './configurable-formulas.js';
import { evaluateProcedure } from './procedure-applicability.js';
import { evaluateDefinition, PROCEDURE_INPUTS, type DefinitionEvaluation } from './procedure-definition.js';
import { loadDataSnapshot } from './data-functions.service.js';
import { costCenterSummary, costDistribution, segmentTrace } from './splitter.js';
import { accumulatorAlgorithm } from './accumulators.js';

export const ENGINE_VERSION = 'C3.0';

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
    // Motor parametrizable: fórmulas POST (después de bases e impuesto, con acumuladores) y acumuladores finales.
    this.registry = new AlgorithmRegistry([...ctRoute({ prisma, reader }), this.formulas, formulaAlgorithm({ prisma, reader }, 'POST'), accumulatorAlgorithm({ prisma })]);
    for (const r of IMPLEMENTED_ENGINE_REGIMES) this.registry.plan(r); // valida el catálogo al iniciar
  }

  /** SEQ-001: algoritmos registrados del régimen y su orden de referencia (dependencias + código). */
  algorithmCatalog(regime: string) {
    const ref = this.registry.plan(regime);
    return { referenceOrder: ref.map((a) => a.code), algorithms: ref.map((a) => ({ code: a.code, dependsOn: a.dependsOn, kind: a.kind ?? 'LEGAL', concepts: a.concepts ?? [], description: a.description, version: a.version })) };
  }

  private readonly planCache = new Map<string, PayrollAlgorithm[]>();
  private readonly stepAlgorithms = new Map<string, PayrollAlgorithm>();

  /**
   * SEQ-001: algoritmos de un plan en el orden de su posición. Los LEGAL/CORE son los del registro;
   * los CONFIGURABLE se interpretan con el evaluador de fórmulas en su zona. Valida antes de ejecutar.
   */
  buildPlan(regime: string, steps: SeqStep[]) {
    const v = validateSequence({ steps, ...this.algorithmCatalog(regime) });
    if (!v.ok) return { validation: v, algorithms: null };
    // SEQ-002: un paso configurable desactivado se conserva en el plan pero no se ejecuta.
    const algorithms = [...steps].filter((s) => s.active !== false).sort((a, b) => a.sequence - b.sequence).map((s) => {
      if (s.kind !== 'CONFIGURABLE') return this.registry.get(s.code)!;
      const key = `${s.code}|${s.zone}|${(s.dependsOn ?? []).join(',')}|${s.name}`;
      if (!this.stepAlgorithms.has(key)) this.stepAlgorithms.set(key, formulaAlgorithm({ prisma: this.prisma, reader: this.reader }, s.zone as Zone, { code: s.code, name: s.name ?? s.code, dependsOn: s.dependsOn ?? [] }));
      return this.stepAlgorithms.get(key)!;
    });
    return { validation: v, algorithms };
  }

  /**
   * Plan efectivo de ejecución: el plan ACTIVO vigente al cierre del período o, sin plan, el orden por
   * dependencias. SEQ-002: una simulación puede indicar un plan candidato (borrador) por su id.
   */
  async executionPlan(regime: string, on: Date, candidateId?: string) {
    const p = candidateId
      ? await this.prisma.payrollSequencePlan.findFirst({ where: { id: candidateId, engineRegime: regime, status: { not: 'DESCARTADO' } }, include: { steps: true } })
      : await this.prisma.payrollSequencePlan.findFirst({
        where: { engineRegime: regime, status: 'ACTIVO', effectiveFrom: { lte: on }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: on } }] },
        include: { steps: true },
      });
    if (candidateId && !p) throw new CalculationDataError('SEQUENCE_INVALID', 'El plan de secuencia simulado no existe, es de otro régimen o está descartado');
    if (!p) return { plan: null, algorithms: this.registry.plan(regime) };
    const build = () => {
      const steps = p.steps.map((s) => ({ code: s.code, kind: s.kind as SeqStep['kind'], sequence: s.sequence, zone: s.zone as Zone | null, dependsOn: (s.dependsOn as string[]) ?? [], name: s.name, functionalStage: s.functionalStage, active: s.active }));
      const built = this.buildPlan(regime, steps);
      if (!built.algorithms) throw new CalculationDataError('SEQUENCE_INVALID', `El plan de secuencia v${p.version} no es ejecutable: ${built.validation.errors.join(' · ')}`);
      return built.algorithms;
    };
    // Un plan activo no cambia (trigger): su lista de algoritmos se conserva en memoria. Un borrador simulado se arma cada vez.
    let algorithms: PayrollAlgorithm[];
    if (p.status !== 'ACTIVO') algorithms = build();
    else { if (!this.planCache.has(p.id)) this.planCache.set(p.id, build()); algorithms = this.planCache.get(p.id)!; }
    const cfg = p.steps.filter((s) => s.kind === 'CONFIGURABLE');
    return { plan: { id: p.id, version: p.version, status: p.status, configurable: cfg.filter((s) => s.active).map((s) => s.code), inactive: cfg.filter((s) => !s.active).map((s) => s.code) }, algorithms };
  }

  async calculate(ctx: CalcContext): Promise<Outcome> {
    const { regime, implemented } = await this.regimes.resolve(ctx);
    if (!implemented || !regime) {
      if (ctx.simulation) return this.simulateConceptsOnly(ctx, regime);
      return { kind: 'NOT_CALCULATED', code: NOT_CALCULATED_REGIME, message: `El régimen ${regime ?? ctx.laborRegime.code} no tiene cálculo implementado` };
    }
    const state: EngineState = { lines: [], contracts: [], values: new Map(), info: new Map(), totals: null, notes: [], applicability: new Map(), rules: new Map() };
    const params = new EngineParameters(this.legal);
    const executed: AlgorithmTrace[] = [];
    let sequencePlan: { id: string; version: number; status: string; configurable: string[]; inactive: string[] } | null = null;
    try {
      const periodEnd = new Date(`${ctx.period.end}T00:00:00.000Z`);
      const { plan, algorithms } = await this.executionPlan(regime, periodEnd, ctx.simulation?.sequencePlanId);
      sequencePlan = plan;
      // El evaluador de fórmulas conoce el orden del plan y lo ya ejecutado (resultados disponibles).
      state.info.set('PLAN_ORDER', algorithms.map((a) => a.code).join(','));
      state.info.set('EXECUTED', '');
      state.info.set('INACTIVE_STEPS', (plan?.inactive ?? []).join(','));
      // Fórmulas vigentes ligadas a un paso que no existe en el plan del período: no se omiten en silencio.
      const orphan = await this.prisma.payrollFormula.findMany({
        where: { sequenceStepCode: { not: null, notIn: plan?.configurable ?? [] }, OR: [{ status: { in: ['ACTIVE', 'INACTIVE'] } }, { id: { in: ctx.simulation?.formulaIds ?? [] } }], effectiveFrom: { lte: periodEnd }, AND: [{ OR: [{ effectiveTo: null }, { effectiveTo: { gte: periodEnd } }] }, { OR: [{ laborRegimeId: null }, { laborRegimeId: ctx.process.laborRegimeId }] }, { OR: [{ legalEntityId: null }, { legalEntityId: ctx.process.legalEntityId }] }], concept: { isActive: true } },
        select: { sequenceStepCode: true, version: true, concept: { select: { code: true } } },
      });
      for (const f of orphan) {
        // SEQ-002: paso desactivado expresamente en el plan: el concepto no se calcula y queda informado (no es una omisión silenciosa).
        if (plan?.inactive.includes(f.sequenceStepCode!)) state.notes.push(`Concepto ${f.concept.code} v${f.version} no calculado: el paso ${f.sequenceStepCode} está desactivado en el plan de secuencia v${plan.version}`);
        else params.block(`Concepto ${f.concept.code} v${f.version}: ligado al paso ${f.sequenceStepCode}, que no existe en el plan de secuencia vigente; no se calcula`);
      }
      for (const a of algorithms) {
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
        // PROC-002: definición configurable en modo sombra (los montos oficiales son los legales).
        const definition = PROCEDURE_INPUTS[a.code] ? await this.shadowDefinition(ctx, state, a.code, state.lines.slice(before)) : null;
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
          ...(definition ? { definition } : {}),
          ...(state.rules?.has(a.code) ? { rules: state.rules.get(a.code) } : {}),
        });
        state.info.set('EXECUTED', executed.map((e) => e.code).join(','));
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
      // SEQ-001: plan de secuencia aplicado (nulo: orden por dependencias del registro).
      sequencePlan: sequencePlan ? { id: sequencePlan.id, version: sequencePlan.version, ...(sequencePlan.status !== 'ACTIVO' ? { status: sequencePlan.status } : {}), ...(sequencePlan.inactive.length ? { inactive: sequencePlan.inactive } : {}) } : null,
      // Acumuladores parametrizables (versión aplicada y detalle por línea).
      ...(state.accumulators ? { parametrizedAccumulators: state.accumulators.map((a) => ({ ...a, value: a.value?.toString() ?? null })) } : {}),
      // Acumuladores intermedios (bases, topes y totales) para reconstruir el cálculo.
      accumulators: Object.fromEntries([...state.values].map(([k, v]) => [k, v.toString()])),
      // Splitter: segmentos del período y distribución contable de cada línea (no altera montos).
      ...(state.segments ? (() => {
        const allocations = costDistribution(state.lines, state.segments, new Set(state.info.get('EARNING_CODES')!.split(',')));
        return { segments: segmentTrace(state.segments), costDistribution: { allocations, byCostCenter: costCenterSummary(allocations) } };
      })() : {}),
      // Fase 14: elegibilidad y cálculo de cada concepto configurable evaluado (aplique o no).
      eligibility: state.info.has('ELIGIBILITY') ? JSON.parse(state.info.get('ELIGIBILITY')!) : [],
      ...(ctx.simulation ? { simulation: ctx.simulation } : {}),
    };
    return {
      kind: 'CALCULATED', lines: state.lines, totals: state.totals, contracts: state.contracts, trace: trace as unknown as Prisma.InputJsonValue,
      employerCost: state.values.get('COSTO_EMPLEADOR'), blocks: params.blocks,
      accumulators: state.accumulators?.map((a) => ({ code: a.code, kind: a.kind, versionId: a.versionId, value: a.value, detail: a.detail })),
    };
  }

  /**
   * PROC-002: evalúa la versión de definición simulada (o la activa, en modo sombra) del
   * procedimiento con un contexto de parámetros propio: nunca bloquea ni altera la liquidación
   * oficial; solo deja la comparación con el algoritmo legal en la traza.
   */
  private async shadowDefinition(ctx: CalcContext, state: EngineState, code: string, legal: Array<{ conceptCode: string; contractId: string | null; amount: Decimal }>): Promise<DefinitionEvaluation | null> {
    const end = new Date(`${ctx.period.end}T00:00:00.000Z`);
    const simId = ctx.simulation?.procedureVersionId;
    const sim = simId ? await this.prisma.calculationProcedureVersion.findUnique({ where: { id: simId } }) : null;
    const v = sim && sim.procedureCode === code && sim.kind === 'DEFINITION'
      ? sim
      : await this.prisma.calculationProcedureVersion.findFirst({ where: { procedureCode: code, kind: 'DEFINITION', status: 'ACTIVE', effectiveFrom: { lte: end }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: end } }] }, orderBy: { version: 'desc' } });
    if (!v) return null;
    const shadow = new EngineParameters(this.legal);
    const period = `${ctx.period.year}-${String(ctx.period.month).padStart(2, '0')}`;
    const result = await evaluateDefinition(v, v.id === simId, code, {
      ctx, state, params: shadow, snapshot: () => loadDataSnapshot(this.prisma, this.reader, ctx.employeeId, period, ctx.asOf),
      legalLines: legal.filter((l) => !!l.conceptCode),
    });
    result.parameters = shadow.takeUsed();
    return result;
  }

  /**
   * BIE-004: simulación de conceptos configurables para un régimen sin motor legal
   * (Ley 19.464, 19.070, 19.378): elegibilidad y cálculo del mismo paso CORE-FORMULAS, sin
   * algoritmos legales ni totales. El resultado nunca es una liquidación (no se persiste ni
   * puede autorizarse para pago).
   */
  private async simulateConceptsOnly(ctx: CalcContext, regime: PayrollEngineRegime | null): Promise<Outcome> {
    const state: EngineState = { lines: [], contracts: [], values: new Map(), info: new Map(), totals: null, notes: [], applicability: new Map(), rules: new Map() };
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
