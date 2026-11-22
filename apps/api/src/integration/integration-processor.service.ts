import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PayrollDataLoaderService, lockAggregate, type DataAggregateType } from '../payroll-data/payroll-data-loader.service.js';
import { IntegrationOutboxService } from './integration-outbox.service.js';
import { createHash } from 'node:crypto';
import { dayOf, subjectKey } from '../payroll-data/timeline.js';
import { evaluateGates, resolveCalendar } from '../payroll-calendar/gates.js';
import { todayDay } from '../contracts/agreement-validity.js';
import {
  affectedProcesses,
  changedRanges,
  CLASSIFICATION_LABELS,
  decide,
  rangeBounds,
  widenWithIntegrated,
  type ProcessHit,
  type ProcessRef,
} from './impact.js';

type Db = Prisma.TransactionClient;

const PENDING_STATUSES = ['PENDING', 'RETRY', 'HELD'] as const;
const dateOf = (day: string | null) => (day ? new Date(`${day}T00:00:00.000Z`) : null);

interface Config {
  enabled: boolean;
  pollMs: number;
  maxAttempts: number;
  retryBaseMs: number;
  holdRecheckMs: number;
  exceptionRecheckMs: number;
}

function config(): Config {
  const n = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  return {
    // ARQ-PORTAL-02: el servicio público nunca ejecuta procesos administrativos en segundo plano.
    enabled: (process.env.INTEGRATION_PROCESSOR ?? 'on').toLowerCase() !== 'off' && (process.env.GPR_API_SURFACE ?? 'all').trim().toLowerCase() !== 'portal',
    pollMs: n(process.env.INTEGRATION_POLL_MS, 15_000),
    maxAttempts: n(process.env.INTEGRATION_MAX_ATTEMPTS, 5),
    retryBaseMs: n(process.env.INTEGRATION_RETRY_BASE_MS, 30_000),
    holdRecheckMs: n(process.env.INTEGRATION_HOLD_RECHECK_MS, 60_000),
    exceptionRecheckMs: n(process.env.INTEGRATION_EXCEPTION_RECHECK_MS, 300_000),
  };
}

/** Clases de Datos que alimenta cada origen de evento ('*': conciliación de todo el agregado). */
const SOURCE_CLASSES: Record<string, string[]> = {
  CONTRACT: ['CTR.', 'BIE.'], CONTRACT_ANNEX: ['CTR.'], EMPLOYEE_EVENT: ['CTR.'], POSITION: ['CTR.'],
  EMPLOYEE_AFP: ['PRE.'], HEALTH_AFFILIATION: ['SAL.'], PENSION_SAVING: ['APV.'], BANK_ACCOUNT: ['BAN.'],
  EMPLOYEE: ['TRI.'], LEGAL_ENTITY: ['EMP.'], MANUAL_RECONCILE: ['*'], EXCEPTION_RECHECK: ['*'],
  LEAVE: ['LIC.'], SUPPLEMENTAL: ['DTE.', 'DEM.', 'ASI.', 'AFA.', 'CAP.', 'IND.'], EXPERIENCE: ['BIE.'], BIENNIUM_POLICY: ['BIE.'], MEDICAL_LEAVE: ['LIC.'], UNION_AFFILIATION: ['SIN.'], FAMILY_ALLOWANCE: ['AFA.PAGO_'], JUDICIAL_RETENTION: ['RJU.'], CONTRACT_PROFILE: ['CTR.'], APS_CAREER: [],
};

function relatedToConflicts(sourceType: string, conflicts: Array<{ itemCode: string }>): boolean {
  if (!conflicts.length) return false;
  const classes = SOURCE_CLASSES[sourceType] ?? ['*'];
  return conflicts.some((c) => classes.some((p) => p === '*' || c.itemCode.startsWith(p)));
}

/** Decisión retenida: se revierte la transacción y se registra la retención. */
class HoldSignal extends Error {
  constructor(
    readonly reasons: string[],
    readonly heldProcessIds: string[],
    readonly eventIds: string[],
    /** INT-001: incidencias del origen evaluadas en el plan, aunque la integración quede retenida. */
    readonly conflicts: Array<{ itemCode: string; subject: string; message: string }> = [],
  ) {
    super('HOLD');
  }
}

export interface ProcessorStatus {
  processorId: string;
  enabled: boolean;
  running: boolean;
  startedAt: Date | null;
  lastCycleAt: Date | null;
  lastCycle: { aggregates: number; integrated: number; held: number; errors: number } | null;
  lastExceptionRecheckAt: Date | null;
  lastExceptionRecheck: { open: number; enqueued: number } | null;
  config: Omit<Config, 'enabled'>;
}

/**
 * Procesador persistente de novedades (B5, D7). La cola es la tabla IntegrationEvent:
 * sobrevive a reinicios (al arrancar procesa lo pendiente) y cada agregado
 * (colaborador / empleador) se procesa en estricto orden de secuencia, en una sola
 * transacción con su bloqueo: o se integra completo o no queda nada a medias.
 *
 * Las puertas del calendario (B3) se evalúan DENTRO de la transacción, con los
 * procesos y calendarios bloqueados, inmediatamente antes de confirmar.
 */
@Injectable()
export class IntegrationProcessorService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('IntegrationProcessor');
  readonly processorId = `${hostname()}:${process.pid}`;
  private readonly cfg = config();
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private rerun = false;
  private startedAt: Date | null = null;
  private lastCycleAt: Date | null = null;
  private lastCycle: ProcessorStatus['lastCycle'] = null;
  private recheckTimer: NodeJS.Timeout | null = null;
  private lastExceptionRecheckAt: Date | null = null;
  private lastExceptionRecheck: ProcessorStatus['lastExceptionRecheck'] = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly loader: PayrollDataLoaderService,
    private readonly outbox: IntegrationOutboxService,
  ) {}

  onApplicationBootstrap() {
    if (!this.cfg.enabled) {
      this.logger.warn('Procesador de integración DESACTIVADO (INTEGRATION_PROCESSOR=off): los eventos quedan en cola');
      return;
    }
    this.startedAt = new Date();
    // Recuperación tras reinicio: el primer ciclo procesa todo lo pendiente.
    this.timer = setInterval(() => void this.runCycle(false), this.cfg.pollMs);
    setTimeout(() => void this.runCycle(true), 1_000);
    // INT-001: las incidencias abiertas se reevalúan también sin eventos nuevos.
    this.recheckTimer = setInterval(() => void this.recheckExceptions(), this.cfg.exceptionRecheckMs);
    setTimeout(() => void this.recheckExceptions(), 5_000);
    this.logger.log(`Procesador de integración activo (${this.processorId}, cada ${this.cfg.pollMs} ms)`);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    if (this.recheckTimer) clearInterval(this.recheckTimer);
  }

  status(): ProcessorStatus {
    const { enabled, ...rest } = this.cfg;
    return {
      processorId: this.processorId, enabled, running: this.running, startedAt: this.startedAt, lastCycleAt: this.lastCycleAt, lastCycle: this.lastCycle,
      lastExceptionRecheckAt: this.lastExceptionRecheckAt, lastExceptionRecheck: this.lastExceptionRecheck, config: rest,
    };
  }

  /**
   * INT-001: conciliación periódica de incidencias abiertas. Para cada colaborador o
   * empleador con incidencias abiertas y sin eventos en cola, recalcula (solo lectura)
   * el plan desde el origen. Si alguna incidencia ya no se presenta, cambió su detalle
   * o el origen difiere de lo integrado (p. ej. una corrección sin evento), encola una
   * conciliación RECONCILE: el procesador la integra con las mismas puertas y resuelve
   * las incidencias con fecha y motivo. Sin cambios no se encola nada.
   */
  private rechecking = false;

  async recheckExceptions(): Promise<ProcessorStatus['lastExceptionRecheck']> {
    if (!this.cfg.enabled) return null;
    if (this.rechecking) return this.lastExceptionRecheck; // sin ejecuciones simultáneas
    this.rechecking = true;
    try {
      return await this.recheckOnce();
    } finally {
      this.rechecking = false;
    }
  }

  private async recheckOnce(): Promise<ProcessorStatus['lastExceptionRecheck']> {
    let enqueued = 0;
    const open = await this.prisma.integrationException.findMany({ where: { status: 'OPEN' } });
    const aggregates = new Map<string, { type: DataAggregateType; id: string; open: typeof open }>();
    for (const x of open) {
      const type: DataAggregateType = x.employeeId ? 'EMPLOYEE' : 'LEGAL_ENTITY';
      const id = (x.employeeId ?? x.legalEntityId)!;
      const k = `${type}|${id}`;
      aggregates.set(k, { type, id, open: [...(aggregates.get(k)?.open ?? []), x] });
    }
    for (const a of aggregates.values()) {
      try {
        const queued = await this.prisma.integrationEvent.count({ where: { aggregateType: a.type, aggregateId: a.id, status: { in: [...PENDING_STATUSES, 'FAILED'] } } });
        if (queued) continue; // el procesamiento normal reevaluará al integrar esos eventos
        const { plan } = await this.loader.planAggregate(this.prisma, a.type, a.id);
        const current = new Map(plan.conflicts.map((c) => [`${c.itemCode}|${c.subject}`, c.message]));
        const changed = a.open.some((x) => current.get(`${x.itemCode}|${x.subjectId}`) !== x.message);
        const drift = plan.insert.length + plan.supersede.length > 0;
        if (!changed && !drift) continue;
        const signature = createHash('sha256').update(JSON.stringify([...current].sort()) + (drift ? `|${plan.insert.length}:${plan.supersede.length}` : '')).digest('hex').slice(0, 24);
        enqueued += await this.prisma.$transaction((tx) => this.outbox.record(tx, {
          aggregateType: a.type, aggregateId: a.id, sourceType: 'EXCEPTION_RECHECK', sourceTable: 'IntegrationException', sourceId: a.open.map((x) => x.id).sort().join(',').slice(0, 191),
          operation: 'RECONCILE', idempotencyKey: `RECHECK:${a.type}:${a.id}:${signature}`, recordedBy: `integration:${this.processorId}`,
          payload: { reason: changed ? 'incidencia sin vigencia o con detalle distinto en el origen' : 'origen distinto de lo integrado', openExceptions: a.open.map((x) => x.id) },
        }));
      } catch (err) {
        this.logger.warn(`Reevaluación de incidencias de ${a.type}:${a.id} con error: ${(err as Error).message}`);
      }
    }
    this.lastExceptionRecheckAt = new Date();
    this.lastExceptionRecheck = { open: open.length, enqueued };
    if (enqueued) void this.runCycle(false);
    return this.lastExceptionRecheck;
  }

  /**
   * Un ciclo: agregados con eventos vencidos. `force` reevalúa también lo retenido
   * aunque no haya vencido su próxima revisión (p. ej. tras abrir una ventana).
   */
  async runCycle(force: boolean): Promise<ProcessorStatus['lastCycle']> {
    if (!this.cfg.enabled) return this.lastCycle;
    if (this.running) {
      this.rerun = this.rerun || force;
      return this.lastCycle;
    }
    this.running = true;
    const stats = { aggregates: 0, integrated: 0, held: 0, errors: 0 };
    try {
      for (const a of await this.dueAggregates(force)) {
        stats.aggregates++;
        const outcome = await this.processAggregate(a.type, a.id, force);
        if (outcome === 'HELD') stats.held++;
        else if (outcome === 'ERROR') stats.errors++;
        else if (outcome) stats.integrated++;
      }
    } catch (err) {
      this.logger.error(`Ciclo de integración interrumpido: ${(err as Error).message}`);
    } finally {
      this.running = false;
      this.lastCycleAt = new Date();
      this.lastCycle = stats;
    }
    if (this.rerun) {
      this.rerun = false;
      return this.runCycle(true);
    }
    return stats;
  }

  /** Agregados cuyo primer evento pendiente está vencido; los bloqueados por un FALLIDO esperan. */
  private async dueAggregates(force: boolean) {
    const now = new Date();
    const rows = await this.prisma.integrationEvent.findMany({
      where: { status: { in: [...PENDING_STATUSES, 'FAILED'] } },
      select: { aggregateType: true, aggregateId: true, status: true, nextAttemptAt: true, sequence: true },
      orderBy: { sequence: 'asc' },
      take: 5_000,
    });
    const heads = new Map<string, (typeof rows)[number]>();
    for (const r of rows) {
      const k = `${r.aggregateType}|${r.aggregateId}`;
      if (!heads.has(k)) heads.set(k, r);
    }
    return [...heads.values()]
      .filter((h) => h.status !== 'FAILED')
      .filter((h) => h.status === 'PENDING' || (h.status === 'HELD' && force) || !h.nextAttemptAt || h.nextAttemptAt <= now)
      .map((h) => ({ type: h.aggregateType as DataAggregateType, id: h.aggregateId }));
  }

  /** Procesa un agregado. Devuelve el resultado o null si no había nada que hacer. */
  async processAggregate(type: DataAggregateType, id: string, force = false): Promise<string | null> {
    const startedAt = new Date();
    try {
      return await this.prisma.$transaction((tx) => this.integrate(tx, type, id, startedAt, force), { timeout: 60_000, maxWait: 10_000 });
    } catch (err) {
      if (err instanceof HoldSignal) return this.recordHold(type, id, startedAt, err);
      return this.recordFailure(type, id, startedAt, err);
    }
  }

  private async integrate(tx: Db, type: DataAggregateType, id: string, startedAt: Date, force: boolean): Promise<string | null> {
    await lockAggregate(tx, type, id);
    const events = await tx.$queryRaw<Array<{ id: string; status: string; nextAttemptAt: Date | null; statusReason: string | null; sourceType: string }>>`
      SELECT "id", "status"::text AS "status", "nextAttemptAt", "statusReason", "sourceType" FROM "IntegrationEvent"
      WHERE "aggregateType" = ${type}::"IntegrationAggregateType" AND "aggregateId" = ${id}
        AND "status" IN ('PENDING', 'RETRY', 'HELD', 'FAILED')
      ORDER BY "sequence" FOR UPDATE`;
    if (!events.length || events.some((e) => e.status === 'FAILED')) return null;
    const head = events[0];
    if (head.status !== 'PENDING' && !(head.status === 'HELD' && force) && head.nextAttemptAt && head.nextAttemptAt > new Date()) return null;
    const eventIds = events.map((e) => e.id);

    // 1) Plan contra el estado confirmado del origen (bajo el bloqueo del agregado).
    const { plan, existing } = await this.loader.planAggregate(tx, type, id);
    const hasChanges = plan.insert.length + plan.supersede.length > 0;
    const ranges = changedRanges(existing, plan);

    // 2) Procesos alcanzados, bloqueados mientras dure la integración.
    const { hits, processes } = await this.affected(tx, type, id, ranges, existing);
    const gate = await this.integrationGates(tx, [...processes.values()]);
    let decision = decide(hasChanges, plan.conflicts.length > 0, hits, processes, gate);
    if (!decision.apply) throw new HoldSignal(decision.reasons, decision.heldProcessIds, eventIds, plan.conflicts);

    // 3) Aplicación del plan (única vía de escritura de las Clases de Datos).
    const runId = randomUUID();
    const applied = hasChanges ? await this.loader.applyPlan(tx, plan, `INTEGRATION-${runId}`, `integration:${this.processorId}`) : { inserted: [], superseded: [] };

    // 4) Verificación final de la autorización antes de confirmar (puede haber cambiado el día).
    decision = decide(hasChanges, plan.conflicts.length > 0, hits, processes, await this.integrationGates(tx, [...processes.values()]));
    if (!decision.apply) throw new HoldSignal(decision.reasons, decision.heldProcessIds, eventIds, plan.conflicts);

    const retro = this.mergeRetro(decision.retroHits);
    // Resultado por evento: los vinculados a un antecedente inconsistente quedan RETENIDOS
    // POR INCONSISTENCIA (no definitivo; se reevalúan hasta corregirse en el origen); el
    // resto se integra. Lo inconsistente nunca entra a las Clases de Datos.
    const heldIds = new Set(events.filter((e) => relatedToConflicts(e.sourceType, plan.conflicts)).map((e) => e.id));
    const outcome = plan.conflicts.length ? 'OBSERVED' : hasChanges ? 'INTEGRATED' : 'NOT_APPLICABLE';
    const eventOutcome = hasChanges ? 'INTEGRATED' : 'NOT_APPLICABLE';
    const bounds = rangeBounds(ranges);
    const reason = [
      CLASSIFICATION_LABELS[decision.classification],
      plan.conflicts.length ? `Antecedentes retenidos por inconsistencia: ${[...new Set(plan.conflicts.map((c) => c.itemCode))].join(', ')}` : null,
      plan.conflicts.length && hasChanges ? `Los demás antecedentes se integraron (${applied.inserted.length} registrados, ${applied.superseded.length} reemplazados)` : null,
      retro.length ? `Nóminas cerradas alcanzadas: ${new Set(retro.map((r) => r.processId)).size}` : null,
    ].filter(Boolean).join('. ');

    // 5) Trazabilidad origen → destino (la bitácora solo se agrega).
    await tx.integrationRun.create({
      data: {
        id: runId, aggregateType: type, aggregateId: id, processorId: this.processorId, startedAt, outcome, eventIds,
        insertedRecordIds: applied.inserted, supersededRecordIds: applied.superseded, affectedProcessIds: [...processes.keys()],
        retroactiveProcessIds: [...new Set(retro.map((r) => r.processId))],
        conflicts: plan.conflicts.length ? (plan.conflicts as unknown as Prisma.InputJsonValue) : undefined, message: reason.slice(0, 2000),
      },
    });
    // 6) Retroactividades: se conservan identificadas para nómina de corrección (B7).
    if (retro.length) {
      await tx.integrationRetroactivity.createMany({
        data: retro.map((h) => ({
          runId, processId: h.processId, employeeId: h.subject.employeeId, itemCode: h.itemCode, subjectId: subjectKey(h.subject),
          impactFrom: dateOf(h.from)!, impactTo: dateOf(h.to), eventIds,
        })),
      });
    }
    await this.syncExceptions(tx, type, id, plan.conflicts, runId);
    const resolvedIds = eventIds.filter((e) => !heldIds.has(e));
    if (resolvedIds.length) {
      await tx.integrationEvent.updateMany({
        where: { id: { in: resolvedIds } },
        data: {
          status: eventOutcome, classification: plan.conflicts.length && decision.classification === 'INVALID' ? (hasChanges ? 'INTEGRABLE' : 'NO_PAYROLL_EFFECT') : decision.classification,
          statusReason: reason.slice(0, 1000), processedAt: new Date(),
          nextAttemptAt: null, lastError: null, impactFrom: dateOf(bounds.from), impactTo: dateOf(bounds.to),
          retroactive: retro.length > 0, lastRunId: runId,
        },
      });
    }
    if (heldIds.size) {
      await tx.integrationEvent.updateMany({
        where: { id: { in: [...heldIds] } },
        data: {
          status: 'HELD', classification: 'INVALID', lastRunId: runId, lastError: null,
          statusReason: `Retenido por inconsistencia hasta su corrección en Gestión de Personas: ${[...new Set(plan.conflicts.map((c) => c.message))].join(' | ')}`.slice(0, 1000),
          nextAttemptAt: new Date(Date.now() + this.cfg.holdRecheckMs),
        },
      });
    }
    return outcome;
  }

  private mergeRetro(hits: ProcessHit[]) {
    const m = new Map<string, ProcessHit>();
    for (const h of hits) {
      const k = `${h.processId}|${h.itemCode}|${subjectKey(h.subject)}`;
      const cur = m.get(k);
      if (!cur) m.set(k, { ...h });
      else {
        if (h.from < cur.from) cur.from = h.from;
        if (h.to > cur.to) cur.to = h.to;
      }
    }
    return [...m.values()];
  }

  /** Procesos REGULARES alcanzados por los rangos cambiados. */
  private async affected(tx: Db, type: DataAggregateType, id: string, ranges: ReturnType<typeof changedRanges>, existing: Parameters<typeof widenWithIntegrated>[1] = []) {
    const processes = new Map<string, ProcessRef>();
    if (!ranges.length) return { hits: [] as ProcessHit[], processes };
    const contracts = type === 'EMPLOYEE'
      ? (await tx.contract.findMany({ where: { employeeId: id } })).map((c) => ({
        id: c.id, employeeId: c.employeeId, legalEntityId: c.legalEntityId, laborRegimeId: c.laborRegimeId,
        startDate: dayOf(c.startDate), endDate: c.endDate ? dayOf(c.endDate) : null,
      }))
      : [];
    const legalEntityIds = type === 'EMPLOYEE' ? [...new Set(contracts.map((c) => c.legalEntityId))] : [id];
    if (!legalEntityIds.length) return { hits: [] as ProcessHit[], processes };
    const [periods, rows] = await Promise.all([
      tx.payrollPeriod.findMany({ select: { id: true, year: true, month: true } }),
      tx.payrollProcess.findMany({ where: { type: 'REGULAR', legalEntityId: { in: legalEntityIds } } }),
    ]);
    const refs: ProcessRef[] = rows.map((p) => ({ id: p.id, legalEntityId: p.legalEntityId, laborRegimeId: p.laborRegimeId, payrollPeriodId: p.payrollPeriodId, status: p.status }));
    // PRORROGA-FE: los días que el contrato tenía (ya integrados) y pierde también cuentan para el alcance.
    const hits = affectedProcesses(ranges, widenWithIntegrated(contracts, existing), periods, refs);
    for (const h of hits) processes.set(h.processId, refs.find((r) => r.id === h.processId)!);
    return { hits, processes };
  }

  /**
   * Puerta de integración de cada proceso, con el proceso y sus calendarios bloqueados
   * (FOR SHARE): un cierre o un cambio de ventana concurrente espera a esta transacción.
   */
  private async integrationGates(tx: Db, processes: ProcessRef[]) {
    const out = new Map<string, { allowed: boolean; reasons: string[] }>();
    const ids = processes.map((p) => p.id);
    if (!ids.length) return out;
    await tx.$queryRaw`SELECT "id" FROM "PayrollProcess" WHERE "id" = ANY(${ids}::text[]) FOR SHARE`;
    const periodIds = [...new Set(processes.map((p) => p.payrollPeriodId))];
    await tx.$queryRaw`SELECT "id" FROM "PayrollCalendar" WHERE "payrollPeriodId" = ANY(${periodIds}::text[]) FOR SHARE`;
    const [fresh, calendars] = await Promise.all([
      tx.payrollProcess.findMany({ where: { id: { in: ids } } }),
      tx.payrollCalendar.findMany({ where: { payrollPeriodId: { in: periodIds } } }),
    ]);
    const today = todayDay();
    for (const p of fresh) {
      // El estado puede haber cambiado desde la lectura inicial: se usa el bloqueado.
      const ref = processes.find((r) => r.id === p.id);
      if (ref) ref.status = p.status;
      const calendar = resolveCalendar(calendars.filter((c) => c.payrollPeriodId === p.payrollPeriodId), p.legalEntityId, p.laborRegimeId);
      const g = evaluateGates(p, calendar, today).integration;
      out.set(p.id, { allowed: g.allowed, reasons: g.reasons });
    }
    return out;
  }

  /** Incidencias de origen: se abren / actualizan las vigentes y se resuelven las superadas. */
  /**
   * Incidencias del origen: se abren / actualizan las vigentes y se resuelven las que ya
   * no se presentan, con fecha y motivo. Refleja el ORIGEN, por lo que también se evalúa
   * cuando la integración queda retenida por una puerta (no altera datos de Nómina).
   */
  private async syncExceptions(tx: Db, type: DataAggregateType, id: string, conflicts: Array<{ itemCode: string; subject: string; message: string }>, runId: string | null, heldNote?: string) {
    const scope = type === 'EMPLOYEE' ? { employeeId: id } : { legalEntityId: id };
    const open = await tx.integrationException.findMany({ where: { ...scope, status: 'OPEN' } });
    const kindOf = (c: { itemCode: string; message: string }) =>
      /traslapad/i.test(c.message) ? (c.itemCode === 'BAN.CUENTA_PAGO' ? 'BANK_PRIMARY_OVERLAP' : 'SOURCE_OVERLAP')
        : /^(Identidad inválida|Referencia inválida|Estamento incoherente|Empleador fuera de vigencia|Fechas incoherentes|Antecedente fuera de la vigencia|Licencias médicas traslapadas|Período incoherente|Información incompleta|Experiencia incoherente|Experiencia sin acreditación)/.test(c.message) ? 'CONSISTENCY' : 'INVALID_VALUE';
    const seen = new Set<string>();
    const now = new Date();
    for (const c of conflicts) {
      const kind = kindOf(c);
      const k = `${kind}|${c.itemCode}|${c.subject}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const cur = open.find((o) => `${o.kind}|${o.itemCode}|${o.subjectId}` === k);
      if (cur) {
        // En revisiones de una retención sin cambios no se cuenta una nueva ocurrencia.
        if (heldNote && cur.message === c.message.slice(0, 1000)) continue;
        await tx.integrationException.update({ where: { id: cur.id }, data: { message: c.message.slice(0, 1000), lastSeenAt: now, lastRunId: runId ?? cur.lastRunId, occurrences: { increment: 1 } } });
      } else {
        await tx.integrationException.create({
          data: { kind, itemCode: c.itemCode, subjectId: c.subject, ...scope, message: c.message.slice(0, 1000), firstRunId: runId, lastRunId: runId },
        });
      }
    }
    const resolved = open.filter((o) => !seen.has(`${o.kind}|${o.itemCode}|${o.subjectId}`));
    if (resolved.length) {
      await tx.integrationException.updateMany({
        where: { id: { in: resolved.map((r) => r.id) } },
        data: {
          status: 'RESOLVED', resolvedAt: now, ...(runId ? { lastRunId: runId } : {}),
          resolutionReason: (heldNote
            ? `Origen regularizado: el conflicto ya no se presenta en el origen. La integración del antecedente corregido queda retenida: ${heldNote}`
            : `Origen regularizado: el conflicto ya no se presenta al conciliar (ejecución ${runId})`).slice(0, 500),
        },
      });
    }
  }

  /** Retención por puerta cerrada: los eventos quedan en cola, sin tocar las Clases de Datos. */
  private async recordHold(type: DataAggregateType, id: string, startedAt: Date, hold: HoldSignal): Promise<string> {
    const reason = `${CLASSIFICATION_LABELS.HELD_WINDOW_CLOSED}: ${hold.reasons.join('; ')}`.slice(0, 1000);
    await this.prisma.$transaction(async (tx) => {
      const events = await tx.integrationEvent.findMany({ where: { id: { in: hold.eventIds }, status: { in: [...PENDING_STATUSES] } }, select: { id: true, statusReason: true, status: true } });
      if (!events.length) return;
      // Bitácora solo cuando la retención es nueva o cambia su motivo (no en cada revisión).
      if (events.some((e) => e.status !== 'HELD' || e.statusReason !== reason)) {
        await tx.integrationRun.create({
          data: { aggregateType: type, aggregateId: id, processorId: this.processorId, startedAt, outcome: 'HELD', eventIds: events.map((e) => e.id), heldProcessIds: hold.heldProcessIds, message: reason },
        });
      }
      await tx.integrationEvent.updateMany({
        where: { id: { in: events.map((e) => e.id) } },
        data: { status: 'HELD', classification: 'HELD_WINDOW_CLOSED', statusReason: reason, nextAttemptAt: new Date(Date.now() + this.cfg.holdRecheckMs) },
      });
      await this.syncExceptions(tx, type, id, hold.conflicts, null, hold.reasons.join('; '));
    });
    return 'HELD';
  }

  /** Error técnico: reintento con espera creciente; al agotar los intentos queda FALLIDO. */
  private async recordFailure(type: DataAggregateType, id: string, startedAt: Date, err: unknown): Promise<string> {
    const cause = (err as { meta?: { driverAdapterError?: { cause?: { message?: string } } } })?.meta?.driverAdapterError?.cause?.message;
    const message = (cause ?? (err as Error)?.message ?? String(err)).slice(0, 2000);
    this.logger.warn(`Integración ${type}:${id} con error técnico: ${message}`);
    try {
      await this.prisma.$transaction(async (tx) => {
        const events = await tx.integrationEvent.findMany({
          where: { aggregateType: type, aggregateId: id, status: { in: [...PENDING_STATUSES] } },
          select: { id: true, attempts: true },
        });
        if (!events.length) return;
        await tx.integrationRun.create({
          data: { aggregateType: type, aggregateId: id, processorId: this.processorId, startedAt, outcome: 'ERROR', eventIds: events.map((e) => e.id), message },
        });
        for (const e of events) {
          const attempts = e.attempts + 1;
          const failed = attempts >= this.cfg.maxAttempts;
          await tx.integrationEvent.update({
            where: { id: e.id },
            data: {
              attempts, status: failed ? 'FAILED' : 'RETRY', classification: 'TECHNICAL_ERROR', lastError: message,
              statusReason: failed ? `Error técnico: se agotaron ${attempts} intentos; requiere revisión y reintento manual` : `${CLASSIFICATION_LABELS.TECHNICAL_ERROR} (intento ${attempts} de ${this.cfg.maxAttempts})`,
              nextAttemptAt: failed ? null : new Date(Date.now() + this.cfg.retryBaseMs * 2 ** (attempts - 1)),
            },
          });
        }
      });
    } catch (e2) {
      this.logger.error(`No se pudo registrar el error de integración de ${type}:${id}: ${(e2 as Error).message}`);
    }
    return 'ERROR';
  }

  /** Reintento manual de un evento FALLIDO (vuelve a la cola; los intentos se conservan). */
  async retry(eventId: string) {
    const ev = await this.prisma.integrationEvent.findUnique({ where: { id: eventId } });
    if (!ev || ev.status !== 'FAILED') return null;
    await this.prisma.integrationEvent.updateMany({
      where: { aggregateType: ev.aggregateType, aggregateId: ev.aggregateId, status: 'FAILED' },
      data: { status: 'RETRY', nextAttemptAt: new Date(), statusReason: 'Reintento manual solicitado' },
    });
    void this.runCycle(true);
    return this.prisma.integrationEvent.findUnique({ where: { id: eventId } });
  }
}
