import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { DataClassReader, type DataReading } from '../payroll-data/data-class-reader.service.js';
import { PayrollGateService } from '../payroll-calendar/payroll-gate.service.js';
import { NOT_CALCULATED_REGIME } from '../payroll/regime-resolver.js';
import { ensureSystemConcepts } from './system-concepts.js';
import { recordJudicialApplications } from '../judicial-retentions/rj-engine.js';
import { recordAutomatedDecision } from '../privacy/automated-decisions.js';
import { EMPLOYEE_CALCULATOR, ref, type CalcContext, type CalcContract, type EmployeeCalculator, type Outcome } from './calculation-types.js';

type Db = Prisma.TransactionClient;
export type RunScope = 'GLOBAL' | 'AREA' | 'COST_CENTER' | 'STAFF_CATEGORY' | 'EMPLOYEE';
export interface ScopeRequest { scope?: RunScope; scopeReferenceId?: string; employeeIds?: string[]; description?: string }

const dateOf = (day: string) => new Date(`${day}T00:00:00.000Z`);
const SCOPE_ITEM: Partial<Record<RunScope, string>> = { AREA: 'CTR.AREA', COST_CENTER: 'CTR.CENTRO_COSTO', STAFF_CATEGORY: 'CTR.ESTAMENTO' };

export interface EmployeeOutcome { employeeId: string; contracts: CalcContract[]; outcome: Outcome }

/**
 * Nómina regular (B6). Una sola nómina regular por empleador + período + régimen (B3);
 * cada ejecución calcula un conjunto (global, área, estamento, centro de costo o
 * colaboradores), lee los antecedentes SOLO desde Clases de Datos con un corte único,
 * consolida los contratos simultáneos de cada colaborador en UNA liquidación y
 * sustituye en UNA transacción las liquidaciones vigentes del conjunto. El resto del
 * proceso no se toca. Procesos cerrados o con pagos autorizados quedan protegidos
 * también en PostgreSQL (B3).
 */
/** Antecedentes del escenario hipotético, solo en memoria: la lectura original no se altera. */
function applyEmployeeWhatIf(values: Record<string, DataReading>, whatIf?: CalcContext['whatIf']) {
  if (!whatIf?.employee) return values;
  const out = { ...values };
  for (const [code, v] of Object.entries(whatIf.employee)) {
    if (v === null) { delete out[code]; continue; }
    out[code] = { ...(values[code] ?? { itemCode: code, validFrom: '1900-01-01', validTo: null, recordId: 'simulacion', recordedAt: new Date(0), origin: 'SIMULACION', sourceTable: null, sourceId: null, sourceEventId: null }), value: v } as DataReading;
  }
  return out;
}

@Injectable()
export class RegularPayrollService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: DataClassReader,
    private readonly gate: PayrollGateService,
    @Inject(EMPLOYEE_CALCULATOR) private readonly calculator: EmployeeCalculator,
  ) {}

  async loadProcess(processId: string) {
    const process = await this.prisma.payrollProcess.findUnique({ where: { id: processId }, include: { laborRegime: true, payrollPeriod: true, regularProcess: { select: { status: true } } } });
    if (!process) throw new NotFoundException('Proceso de nómina no encontrado');
    const p = process.payrollPeriod;
    const period = {
      payrollPeriodId: p.id, year: p.year, month: p.month,
      start: `${p.year}-${String(p.month).padStart(2, '0')}-01`,
      end: new Date(Date.UTC(p.year, p.month, 0)).toISOString().slice(0, 10),
    };
    return { process, period };
  }

  async scopeLabel(req: ScopeRequest) {
    const scope = req.scope ?? 'GLOBAL';
    if (scope === 'GLOBAL') return req.employeeIds?.length ? `${req.employeeIds.length} colaborador(es)` : 'Proceso global';
    if (!req.scopeReferenceId) throw new BadRequestException('Debe seleccionar el registro correspondiente al alcance');
    const id = req.scopeReferenceId;
    const label = scope === 'AREA' ? (await this.prisma.department.findUnique({ where: { id } }))?.name
      : scope === 'COST_CENTER' ? (await this.prisma.costCenter.findUnique({ where: { id } }).then((c) => c && `${c.code} - ${c.name}`))
        : scope === 'STAFF_CATEGORY' ? (await this.prisma.staffCategory.findUnique({ where: { id } }))?.name
          : (await this.prisma.employee.findUnique({ where: { id } }).then((e) => e && `${e.firstName} ${e.lastName}`));
    if (!label) throw new BadRequestException('El registro del alcance seleccionado no existe');
    return label;
  }

  /** Calcula (sin persistir) a los colaboradores del alcance, leyendo Clases de Datos al corte `asOf`. */
  async calculateScope(loaded: Awaited<ReturnType<RegularPayrollService['loadProcess']>>, req: ScopeRequest, asOf: Date, simulation?: CalcContext['simulation'], whatIf?: CalcContext['whatIf']): Promise<EmployeeOutcome[]> {
    const { process, period } = loaded;
    const population = await this.reader.contractsInScope({ legalEntityId: process.legalEntityId, laborRegimeId: process.laborRegimeId, from: period.start, to: period.end, asOf });
    const scope = req.scope ?? 'GLOBAL';
    // El alcance selecciona COLABORADORES (por cualquiera de sus contratos); cada uno se
    // recalcula con TODOS sus contratos del proceso, para no romper la consolidación.
    const all = new Map<string, CalcContract[]>();
    const selected = new Set<string>();
    for (const c of population) {
      const values = await this.reader.contractValues(c.contractId, c.to, asOf);
      all.set(c.employeeId, [...(all.get(c.employeeId) ?? []), { contractId: c.contractId, from: c.from, to: c.to, values }]);
      const item = SCOPE_ITEM[scope];
      if (item && ref(values, item) !== req.scopeReferenceId) continue;
      if (scope === 'EMPLOYEE' && c.employeeId !== req.scopeReferenceId) continue;
      if (req.employeeIds?.length && !req.employeeIds.includes(c.employeeId)) continue;
      selected.add(c.employeeId);
    }
    const byEmployee = new Map([...all].filter(([employeeId]) => selected.has(employeeId)));
    const out: EmployeeOutcome[] = [];
    for (const [employeeId, contracts] of byEmployee) {
      const ctx: CalcContext = {
        process: { id: process.id, legalEntityId: process.legalEntityId, laborRegimeId: process.laborRegimeId, type: process.type },
        laborRegime: { code: process.laborRegime.code, engineRegime: process.laborRegime.engineRegime },
        period, employeeId, contracts, employee: applyEmployeeWhatIf(await this.reader.employeeValues(employeeId, period.end, asOf), whatIf), asOf,
        ...(simulation ? { simulation } : {}),
        ...(whatIf ? { whatIf } : {}),
      };
      let outcome: Outcome;
      try {
        outcome = await this.calculator.calculate(ctx);
      } catch (err) {
        outcome = { kind: 'ERROR', code: 'CALCULATION_ERROR', message: (err as Error).message };
      }
      out.push({ employeeId, contracts, outcome });
    }
    return out;
  }

  /** Inicia la ejecución tomando el proceso (activeRunId): impide ejecuciones simultáneas. */
  async openRun(process: { id: string; payrollPeriodId: string }, runType: 'REGULAR' | 'CORRECTION', scope: RunScope, scopeReferenceId: string | null, label: string, asOf: Date, user: string, correctionNumber: number | null, description?: string) {
    const run = await this.prisma.$transaction(async (tx) => {
      const last = await tx.payrollRun.findFirst({ where: { payrollPeriodId: process.payrollPeriodId }, orderBy: { runNumber: 'desc' }, select: { runNumber: true } });
      return tx.payrollRun.create({
        data: {
          payrollPeriodId: process.payrollPeriodId, processId: process.id, runNumber: (last?.runNumber ?? 0) + 1, runType, correctionNumber,
          description: description?.trim() || null, calculationDate: asOf, dataAsOf: asOf, status: 'RUNNING', scope, scopeReferenceId, scopeLabel: label, createdBy: user,
        },
      });
    });
    const taken = await this.prisma.payrollProcess.updateMany({ where: { id: process.id, activeRunId: null }, data: { activeRunId: run.id } });
    if (taken.count === 0) {
      await this.prisma.payrollRun.update({ where: { id: run.id }, data: { status: 'FAILED', finishedAt: new Date(), description: 'Hay otra ejecución de cálculo en curso para el proceso' } });
      throw new ConflictException('Hay otra ejecución de cálculo en curso para el proceso');
    }
    return run;
  }

  async releaseRun(processId: string, runId: string) {
    await this.prisma.payrollProcess.updateMany({ where: { id: processId, activeRunId: runId }, data: { activeRunId: null } });
  }

  /** Registra los ítems de la ejecución (un ítem por contrato) con su resultado. */
  async recordItems(tx: Db, runId: string, outcomes: EmployeeOutcome[], resultIds: Map<string, string>) {
    await tx.payrollRunItem.createMany({
      data: outcomes.flatMap((o) => o.contracts.map((c) => ({
        payrollRunId: runId, employeeId: o.employeeId, contractId: c.contractId,
        status: o.outcome.kind === 'CALCULATED' ? ('CALCULATED' as const) : o.outcome.kind === 'NOT_CALCULATED' ? ('NOT_CALCULATED' as const) : ('INCONSISTENT' as const),
        errorCode: o.outcome.kind === 'CALCULATED' ? null : o.outcome.code,
        errorMessage: o.outcome.kind === 'CALCULATED' ? null : o.outcome.message.slice(0, 1000),
        payrollResultId: resultIds.get(o.employeeId) ?? null, processedAt: new Date(),
      }))),
    });
  }

  /** Persiste una liquidación (vigente) de un colaborador, sustituyendo la anterior del mismo proceso. */
  async writeResult(tx: Db, args: {
    runId: string; process: { id: string; payrollPeriodId: string }; employeeId: string; outcome: Extract<Outcome, { kind: 'CALCULATED' }>;
    resultType: 'REGULAR' | 'CORRECTION'; mode: 'FULL' | 'DIFFERENCE'; asOf: Date; user: string; parentResultId?: string | null; previousNet?: Prisma.Decimal | null;
    concepts: Awaited<ReturnType<typeof ensureSystemConcepts>>; period: { start: string; end: string };
  }) {
    const { process, employeeId, outcome } = args;
    const previous = await tx.payrollResult.findFirst({ where: { processId: process.id, employeeId, isCurrent: true } });
    if (previous) await tx.payrollResult.update({ where: { id: previous.id }, data: { isCurrent: false, status: 'SUPERSEDED' } });
    const seq = await tx.payrollResult.aggregate({ where: { employeeId, payrollPeriodId: process.payrollPeriodId }, _max: { resultSequence: true } });
    const primary = outcome.contracts.find((c) => c.isPrimary) ?? outcome.contracts[0];
    const conceptIds = new Map(Object.values(args.concepts).map((c) => [c.code, c]));
    const missing = outcome.lines.filter((l) => !l.conceptId && !conceptIds.has(l.conceptCode)).map((l) => l.conceptCode);
    const extra = missing.length ? await tx.payrollConcept.findMany({ where: { code: { in: missing } } }) : [];
    for (const c of extra) conceptIds.set(c.code, c);
    const inputConcepts = await tx.payrollConcept.findMany({ where: { id: { in: outcome.lines.filter((l) => l.conceptId).map((l) => l.conceptId!) } } });
    const byId = new Map(inputConcepts.map((c) => [c.id, c]));
    const t = outcome.totals;
    const created = await tx.payrollResult.create({
      data: {
        payrollRunId: args.runId, payrollPeriodId: process.payrollPeriodId, processId: process.id, employeeId, contractId: primary.contractId,
        resultSequence: (seq._max.resultSequence ?? 0) + 1, resultType: args.resultType, parentResultId: args.parentResultId ?? previous?.id ?? null,
        calculationDate: new Date(), calculationMode: args.mode, dataAsOf: args.asOf,
        engineVersion: ((outcome.trace as { engineVersion?: string } | null)?.engineVersion ?? (outcome.trace as { shouldTrace?: { engineVersion?: string } } | null)?.shouldTrace?.engineVersion) ?? null,
        engineTrace: outcome.trace,
        totalEarnings: t.totalEarnings, taxableEarnings: t.taxableEarnings, nonTaxableEarnings: t.nonTaxableEarnings, totalDeductions: t.totalDeductions,
        totalLegalDeductions: t.totalLegalDeductions, totalOtherDeductions: t.totalOtherDeductions, totalTaxable: t.totalTaxable,
        totalPensionable: t.totalPensionable, totalHealthBase: t.totalHealthBase, netAmount: t.netAmount,
        previousNetAmount: args.previousNet ?? previous?.netAmount ?? null,
        differenceAmount: args.mode === 'DIFFERENCE' ? t.netAmount : previous ? t.netAmount.minus(previous.netAmount) : null,
        status: 'CALCULATED', isCurrent: true, createdBy: args.user,
        totalEmployerCost: outcome.employerCost ?? 0,
        isBlocked: (outcome.blocks?.length ?? 0) > 0,
        calculationBlocks: outcome.blocks?.length ? outcome.blocks : undefined,
        details: {
          create: outcome.lines.map((l, i) => {
            const concept = l.conceptId ? byId.get(l.conceptId)! : conceptIds.get(l.conceptCode)!;
            if (!concept) throw new Error(`Concepto ${l.conceptCode} no existe`);
            return {
              conceptId: concept.id, conceptCode: concept.code, conceptName: l.displayName ?? concept.name, conceptType: concept.type, sequence: (i + 1) * 10,
              amount: l.amount, taxable: l.taxable ?? false, pensionable: l.pensionable ?? false, healthTaxable: l.healthTaxable ?? false,
              unemploymentTaxable: l.unemploymentTaxable ?? false, incomeTaxable: l.incomeTaxable ?? false, origin: l.origin,
              sourceRecordId: l.sourceRecordId ?? null, contractId: l.contractId, employerCost: l.employerCost ?? false, informative: l.informative ?? false,
              baseAmount: l.base ?? null, rate: l.rate ?? null, quantity: l.quantity ?? null,
              algorithmCode: l.algorithmCode ?? null, algorithmVersion: l.algorithmVersion ?? null, dataItemCode: l.dataItemCode ?? null,
              dataRecordIds: l.dataRecordIds ?? (l.sourceRecordId ? [l.sourceRecordId] : []), formula: l.formula?.slice(0, 300) ?? null,
              calculationParameters: l.parameters?.length ? (l.parameters as unknown as Prisma.InputJsonValue) : undefined,
            };
          }),
        },
        // Motor parametrizable: valores de los acumuladores con la versión aplicada.
        ...(outcome.accumulators?.length ? {
          accumulators: {
            create: outcome.accumulators.filter((a) => a.value !== null).map((a) => ({ accumulatorCode: a.code, accumulatorVersionId: a.versionId, kind: a.kind, value: a.value!, detail: a.detail as unknown as Prisma.InputJsonValue })),
          },
        } : {}),
        contracts: {
          create: outcome.contracts.map((c) => ({
            contractId: c.contractId, staffCategoryId: c.staffCategoryId, costCenterId: c.costCenterId, departmentId: c.departmentId, positionId: c.positionId,
            contractTypeId: c.contractTypeId, baseSalary: c.baseSalary, weeklyHours: c.weeklyHours, validFrom: dateOf(c.from), validTo: dateOf(c.to), isPrimary: c.isPrimary,
          })),
        },
        employment: {
          create: {
            legalEntityId: null, costCenterId: primary.costCenterId, departmentId: primary.departmentId, positionId: primary.positionId,
            contractTypeId: primary.contractTypeId, weeklyHours: primary.weeklyHours, baseSalary: primary.baseSalary,
            validFrom: dateOf(args.period.start), validTo: dateOf(args.period.end),
          },
        },
      },
      select: { id: true },
    });
    // Ley 21.719 art. 8° bis: una liquidación bloqueada por el motor queda registrada con su explicación.
    await recordAutomatedDecision(tx, { employeeId, kind: 'BLOQUEO_LIQUIDACION', referenceId: created.id, reasons: outcome.blocks ?? [] });
    await recordJudicialApplications(tx, { payrollResultId: created.id, payrollRunId: args.runId, employeeId, resultType: args.resultType, periodStart: args.period.start, lines: outcome.lines });
    return created.id;
  }

  /**
   * Cálculo / recálculo de la nómina regular de un proceso para el alcance pedido.
   * Las liquidaciones vigentes del conjunto calculado se sustituyen en una sola
   * transacción; las de quienes no pudieron calcularse se conservan.
   */
  async calculate(processId: string, req: ScopeRequest, user: string) {
    const loaded = await this.loadProcess(processId);
    const { process, period } = loaded;
    if (process.type !== 'REGULAR') throw new BadRequestException('Este cálculo es de la nómina regular; las correcciones se calculan en su propio proceso');
    const { gates } = await this.gate.gatesOf(process);
    this.gate.assertGate(gates, 'regularCalculation', 'Cálculo de nómina regular');
    const label = await this.scopeLabel(req);
    const asOf = new Date();
    const run = await this.openRun(process, 'REGULAR', req.scope ?? 'GLOBAL', req.scopeReferenceId ?? null, label, asOf, user, null, req.description);
    try {
      const outcomes = await this.calculateScope(loaded, req, asOf);
      if (!outcomes.length) {
        await this.prisma.payrollRun.update({ where: { id: run.id }, data: { status: 'FAILED', finishedAt: new Date(), description: 'Sin colaboradores elegibles en el alcance' } });
        throw new BadRequestException('No existen colaboradores elegibles para el alcance seleccionado en las Clases de Datos');
      }
      const concepts = await ensureSystemConcepts(this.prisma);
      const summary = await this.prisma.$transaction(async (tx) => {
        // Puerta verificada de nuevo dentro de la transacción, con el proceso bloqueado.
        const [locked] = await tx.$queryRaw<Array<{ status: string; activeRunId: string | null; paymentLockedAt: Date | null }>>`
          SELECT "status"::text AS "status", "activeRunId", "paymentLockedAt" FROM "PayrollProcess" WHERE "id" = ${process.id} FOR UPDATE`;
        if (locked.activeRunId !== run.id || locked.paymentLockedAt || !['CALCULATION_OPEN', 'CALCULATED'].includes(locked.status)) {
          throw new ConflictException('El proceso cambió de estado durante el cálculo; no se sustituyó ninguna liquidación');
        }
        const ids = new Map<string, string>();
        for (const o of outcomes) {
          if (o.outcome.kind !== 'CALCULATED') continue;
          ids.set(o.employeeId, await this.writeResult(tx, {
            runId: run.id, process, employeeId: o.employeeId, outcome: o.outcome, resultType: 'REGULAR', mode: 'FULL', asOf, user, concepts, period,
          }));
        }
        await this.recordItems(tx, run.id, outcomes, ids);
        if (ids.size && locked.status === 'CALCULATION_OPEN') {
          await tx.payrollProcess.update({ where: { id: process.id }, data: { status: 'CALCULATED' } });
          await tx.payrollProcessEvent.create({ data: { processId: process.id, fromStatus: 'CALCULATION_OPEN', toStatus: 'CALCULATED', createdBy: user, reason: `Ejecución de cálculo N° ${run.runNumber}` } });
        }
        const inconsistent = outcomes.filter((o) => o.outcome.kind === 'ERROR').length;
        const status = ids.size === 0 ? 'FAILED' : inconsistent || outcomes.some((o) => o.outcome.kind === 'NOT_CALCULATED') ? 'COMPLETED_WITH_ERRORS' : 'COMPLETED';
        await tx.payrollRun.update({
          where: { id: run.id },
          data: { status, finishedAt: new Date(), selectedCount: outcomes.length, calculatedCount: ids.size, inconsistentCount: outcomes.length - ids.size },
        });
        if (ids.size) await tx.payrollPeriod.update({ where: { id: process.payrollPeriodId }, data: { status: 'CALCULATED' } });
        return { status, calculated: ids.size };
      }, { timeout: 120_000 });
      return {
        runId: run.id, runNumber: run.runNumber, processId: process.id, status: summary.status, scope: req.scope ?? 'GLOBAL', scopeLabel: label, dataAsOf: asOf,
        selected: outcomes.length, calculated: summary.calculated, inconsistent: outcomes.length - summary.calculated,
        notCalculated: outcomes.filter((o) => o.outcome.kind === 'NOT_CALCULATED').map((o) => ({ employeeId: o.employeeId, code: NOT_CALCULATED_REGIME })),
        errors: outcomes.filter((o) => o.outcome.kind === 'ERROR').map((o) => ({ employeeId: o.employeeId, ...(o.outcome as { code: string; message: string }) })),
      };
    } catch (err) {
      await this.prisma.payrollRun.updateMany({ where: { id: run.id, status: 'RUNNING' }, data: { status: 'FAILED', finishedAt: new Date() } });
      throw err;
    } finally {
      await this.releaseRun(process.id, run.id);
    }
  }
}
