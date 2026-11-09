import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PayrollGateService } from '../payroll-calendar/payroll-gate.service.js';
import { RegularPayrollService } from './regular-payroll.service.js';
import { ensureSystemConcepts } from './system-concepts.js';
import { assertNoBlockedResults } from './blocks.js';
import { diffLines, diffTotals, sumTotals, zeroTotals, type PriorLine } from './correction-diff.js';
import type { Outcome } from './calculation-types.js';
import type { EmployeeOutcome } from './regular-payroll.service.js';

const NO_DIFFERENCE = 'SIN_DIFERENCIA';

/**
 * Nóminas de corrección (B7, D12). Cada corrección es un proceso propio, numerado, que
 * NUNCA sustituye la nómina regular: liquida solo la diferencia entre lo que
 * corresponde hoy (Clases de Datos al corte actual) y lo ya liquidado por la regular
 * y las correcciones anteriores del colaborador. Las novedades rezagadas (retroactivas
 * identificadas en B5) se aplican una sola vez; las diferencias negativas quedan como
 * saldo por cobrar (D9), sin descuento automático.
 */
@Injectable()
export class CorrectionPayrollService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gate: PayrollGateService,
    private readonly regular: RegularPayrollService,
  ) {}

  /** Lo ya liquidado para el colaborador: regular vigente + correcciones anteriores no anuladas. */
  async prior(regularId: string, correctionNumber: number, employeeId: string) {
    const regularResult = await this.prisma.payrollResult.findFirst({ where: { processId: regularId, employeeId, isCurrent: true }, include: { details: true } });
    const corrections = await this.prisma.payrollResult.findMany({
      where: { employeeId, isCurrent: true, process: { regularProcessId: regularId, type: 'CORRECTION', status: { not: 'CANCELLED' } } },
      include: { details: true, process: { select: { id: true, correctionNumber: true, status: true } } },
    });
    const earlier = corrections.filter((c) => (c.process?.correctionNumber ?? 0) < correctionNumber);
    const later = corrections.filter((c) => (c.process?.correctionNumber ?? 0) > correctionNumber);
    if (later.length) throw new ConflictException(`hay una corrección posterior (N° ${later[0].process?.correctionNumber}) con liquidación para el colaborador`);
    const open = earlier.find((c) => !['APPROVED', 'CLOSED'].includes(c.process!.status));
    if (open) throw new ConflictException(`la corrección anterior N° ${open.process?.correctionNumber} del colaborador aún no está aprobada`);
    const results = [...(regularResult ? [regularResult] : []), ...earlier];
    const lines: PriorLine[] = results.flatMap((r) => r.details.map((d) => ({ conceptCode: d.conceptCode, conceptId: d.conceptId, contractId: d.contractId, sourceRecordId: d.sourceRecordId, conceptName: d.conceptName, amount: new Prisma.Decimal(d.amount.toString()), employerCost: d.employerCost, informative: d.informative })));
    return { regularResult, results, lines, totals: sumTotals(results) };
  }

  async calculate(correctionId: string, req: { employeeIds?: string[]; description?: string }, user: string) {
    const loaded = await this.regular.loadProcess(correctionId);
    const { process } = loaded;
    if (process.type !== 'CORRECTION' || !process.regularProcessId) throw new BadRequestException('El proceso no es una nómina de corrección');
    const { gates } = await this.gate.gatesOf(process);
    this.gate.assertGate(gates, 'correction', 'Cálculo de corrección');
    const regularLoaded = await this.regular.loadProcess(process.regularProcessId);
    const pending = await this.prisma.integrationRetroactivity.findMany({ where: { processId: process.regularProcessId, status: 'PENDING_CORRECTION' } });
    // COR-01: sin lista explícita se usa la selección del asistente; sin selección, las novedades rezagadas pendientes.
    const selection = req.employeeIds?.length ? [] : (await this.prisma.payrollCorrectionEmployee.findMany({ where: { processId: correctionId }, select: { employeeId: true } })).map((x) => x.employeeId);
    const employeeIds = [...new Set(req.employeeIds?.length ? req.employeeIds : selection.length ? selection : pending.map((p) => p.employeeId).filter((e): e is string => !!e))];
    if (!employeeIds.length) throw new BadRequestException('No hay novedades rezagadas pendientes para la nómina regular: indique los colaboradores a corregir');

    const asOf = new Date();
    const run = await this.regular.openRun(process, 'CORRECTION', 'GLOBAL', null, `${employeeIds.length} colaborador(es)`, asOf, user, process.correctionNumber, req.description);
    try {
      const should = await this.regular.calculateScope(regularLoaded, { employeeIds }, asOf);
      const concepts = await ensureSystemConcepts(this.prisma);
      const outcomes: Array<EmployeeOutcome & { parentResultId: string | null; previousNet: Prisma.Decimal | null; empty: boolean }> = [];
      for (const employeeId of employeeIds) {
        const s = should.find((o) => o.employeeId === employeeId);
        let outcome: Outcome;
        let parentResultId: string | null = null;
        let previousNet: Prisma.Decimal | null = null;
        let empty = false;
        try {
          const p = await this.prior(process.regularProcessId, process.correctionNumber!, employeeId);
          if (s && s.outcome.kind !== 'CALCULATED') {
            outcome = s.outcome;
          } else if (!s && !p.results.length) {
            outcome = { kind: 'ERROR', code: 'NOT_IN_PROCESS', message: 'El colaborador no pertenece a la nómina regular corregida' };
          } else {
            const calc = s?.outcome.kind === 'CALCULATED' ? s.outcome : null;
            const lines = diffLines(calc?.lines ?? [], p.lines);
            const totals = diffTotals(calc?.totals ?? zeroTotals(), p.totals);
            parentResultId = p.regularResult?.id ?? null;
            previousNet = p.totals.netAmount;
            empty = lines.length === 0;
            outcome = {
              kind: 'CALCULATED', lines, totals,
              contracts: calc?.contracts ?? [],
              employerCost: lines.filter((l) => l.employerCost).reduce((s, l) => s.plus(l.amount), new Prisma.Decimal(0)),
              blocks: calc?.blocks,
              trace: { mode: 'DIFFERENCE', regularResultId: parentResultId, priorResultIds: p.results.map((r) => r.id), retroactivityIds: pending.filter((x) => x.employeeId === employeeId).map((x) => x.id), shouldTrace: (calc?.trace ?? null) as Prisma.InputJsonValue },
            };
          }
        } catch (err) {
          outcome = { kind: 'ERROR', code: 'PRIOR_CORRECTION', message: (err as Error).message };
        }
        outcomes.push({ employeeId, contracts: s?.contracts ?? [], outcome, parentResultId, previousNet, empty });
      }

      const summary = await this.prisma.$transaction(async (tx) => {
        const [locked] = await tx.$queryRaw<Array<{ status: string; activeRunId: string | null; paymentLockedAt: Date | null }>>`
          SELECT "status"::text AS "status", "activeRunId", "paymentLockedAt" FROM "PayrollProcess" WHERE "id" = ${process.id} FOR UPDATE`;
        if (locked.activeRunId !== run.id || locked.paymentLockedAt || !['DRAFT', 'CALCULATED'].includes(locked.status)) {
          throw new ConflictException('La corrección cambió de estado durante el cálculo; no se registró ninguna diferencia');
        }
        const ids = new Map<string, string>();
        for (const o of outcomes) {
          if (o.outcome.kind !== 'CALCULATED') continue;
          if (o.empty) {
            // Sin diferencia: una liquidación anterior de ESTA corrección deja de estar vigente.
            await tx.payrollResult.updateMany({ where: { processId: process.id, employeeId: o.employeeId, isCurrent: true }, data: { isCurrent: false, status: 'SUPERSEDED' } });
            continue;
          }
          ids.set(o.employeeId, await this.regular.writeResult(tx, {
            runId: run.id, process, employeeId: o.employeeId, outcome: o.outcome, resultType: 'CORRECTION', mode: 'DIFFERENCE', asOf, user, concepts,
            period: loaded.period, parentResultId: o.parentResultId, previousNet: o.previousNet,
          }));
        }
        const items = outcomes.map((o) => (o.empty ? { ...o, outcome: { kind: 'ERROR' as const, code: NO_DIFFERENCE, message: 'Sin diferencias respecto de lo ya liquidado' } } : o));
        await this.regular.recordItems(tx, run.id, items, ids);
        // Los ítems "sin diferencia" quedan como calculados (evaluados) con su código informativo.
        await tx.payrollRunItem.updateMany({ where: { payrollRunId: run.id, errorCode: NO_DIFFERENCE }, data: { status: 'CALCULATED' } });
        if (ids.size && locked.status === 'DRAFT') {
          await tx.payrollProcess.update({ where: { id: process.id }, data: { status: 'CALCULATED' } });
          await tx.payrollProcessEvent.create({ data: { processId: process.id, fromStatus: 'DRAFT', toStatus: 'CALCULATED', createdBy: user, reason: `Cálculo de corrección, ejecución N° ${run.runNumber}` } });
        }
        const errors = outcomes.filter((o) => o.outcome.kind !== 'CALCULATED').length;
        await tx.payrollRun.update({
          where: { id: run.id },
          data: { status: errors === outcomes.length ? 'FAILED' : errors ? 'COMPLETED_WITH_ERRORS' : 'COMPLETED', finishedAt: new Date(), selectedCount: outcomes.length, calculatedCount: ids.size, inconsistentCount: errors },
        });
        return { calculated: ids.size, noDifference: outcomes.filter((o) => o.empty).length, errors };
      }, { timeout: 120_000 });
      return {
        runId: run.id, processId: process.id, correctionNumber: process.correctionNumber, dataAsOf: asOf, selected: employeeIds.length, ...summary,
        pendingRetroactivities: pending.length,
        details: outcomes.map((o) => ({ employeeId: o.employeeId, result: o.empty ? NO_DIFFERENCE : o.outcome.kind, ...(o.outcome.kind === 'CALCULATED' ? { net: o.outcome.totals.netAmount.toString() } : { code: o.outcome.code, message: o.outcome.message }) })),
      };
    } catch (err) {
      await this.prisma.payrollRun.updateMany({ where: { id: run.id, status: 'RUNNING' }, data: { status: 'FAILED', finishedAt: new Date() } });
      throw err;
    } finally {
      await this.regular.releaseRun(process.id, run.id);
    }
  }

  /**
   * Cierre de una corrección APROBADA: sus diferencias quedan FINAL, las negativas como
   * saldo por cobrar (D9) y las novedades rezagadas evaluadas se marcan aplicadas (una vez).
   */
  async close(correctionId: string, user: string, reason?: string) {
    const process = await this.prisma.payrollProcess.findUnique({ where: { id: correctionId } });
    if (!process || process.type !== 'CORRECTION' || !process.regularProcessId) throw new BadRequestException('El proceso no es una nómina de corrección');
    if (process.status !== 'APPROVED') throw new ConflictException('Solo se cierra una corrección aprobada');
    await assertNoBlockedResults(this.prisma, correctionId, 'Cierre de la corrección');
    await this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<Array<{ status: string; activeRunId: string | null }>>`SELECT "status"::text AS "status", "activeRunId" FROM "PayrollProcess" WHERE "id" = ${correctionId} FOR UPDATE`;
      if (locked.status !== 'APPROVED' || locked.activeRunId) throw new ConflictException('La corrección cambió de estado; vuelva a intentarlo');
      const results = await tx.payrollResult.findMany({ where: { processId: correctionId, isCurrent: true } });
      await tx.payrollResult.updateMany({ where: { processId: correctionId, isCurrent: true, status: 'CALCULATED' }, data: { status: 'FINAL' } });
      const negatives = results.filter((r) => r.netAmount.lessThan(0));
      if (negatives.length) {
        await tx.payrollReceivable.createMany({
          data: negatives.map((r) => ({ employeeId: r.employeeId, correctionProcessId: correctionId, payrollResultId: r.id, amount: r.netAmount.abs(), createdBy: user, notes: 'Diferencia negativa de corrección: saldo por cobrar (sin descuento automático)' })),
        });
      }
      // Novedades rezagadas de los colaboradores evaluados por esta corrección.
      const evaluated = await tx.payrollRunItem.findMany({
        where: { payrollRun: { processId: correctionId }, status: 'CALCULATED' }, select: { employeeId: true }, distinct: ['employeeId'],
      });
      const employeeIds = evaluated.map((e) => e.employeeId);
      const retros = await tx.integrationRetroactivity.findMany({ where: { processId: process.regularProcessId!, status: 'PENDING_CORRECTION', employeeId: { in: employeeIds } } });
      for (const r of retros) {
        await tx.integrationRetroactivityApplication.create({
          data: { retroactivityId: r.id, correctionProcessId: correctionId, payrollResultId: results.find((x) => x.employeeId === r.employeeId)?.id ?? null, appliedBy: user },
        });
      }
      if (retros.length) await tx.integrationRetroactivity.updateMany({ where: { id: { in: retros.map((r) => r.id) } }, data: { status: 'APPLIED' } });
      await tx.payrollProcess.update({ where: { id: correctionId }, data: { status: 'CLOSED', closedAt: new Date(), closedBy: user } });
      await tx.payrollProcessEvent.create({ data: { processId: correctionId, fromStatus: 'APPROVED', toStatus: 'CLOSED', createdBy: user, reason: reason ?? 'Cierre de la nómina de corrección' } });
    });
    return this.prisma.payrollProcess.findUnique({ where: { id: correctionId }, include: { receivables: true, retroApplications: true } });
  }
}
