import { BadRequestException, Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { IntegrationOutboxService } from './integration-outbox.service.js';
import { IntegrationProcessorService } from './integration-processor.service.js';
import type { DataAggregateType } from '../payroll-data/payroll-data-loader.service.js';

export interface ManualSelection {
  employeeIds?: string[];
  legalEntityId?: string;
  laborRegimeId?: string;
  staffCategoryId?: string;
  departmentId?: string;
  costCenterId?: string;
  /** Incluye los antecedentes colectivos (indicadores) de los empleadores alcanzados. */
  includeCollective?: boolean;
  /** Reevalúa también lo retenido o en reintento de los agregados seleccionados. */
  reevaluatePending?: boolean;
}

const PENDING = ['PENDING', 'HELD', 'RETRY'] as const;
const MAX_PASSES = 20;

/**
 * INT-003 — Integración manual: el operador selecciona uno o varios colaboradores o un
 * grupo (empleador, régimen, estamento, área o centro de costo) y se integra AHORA con el
 * MISMO motor que la integración automática: se encola una conciliación por agregado en el
 * outbox y se procesa con IntegrationProcessorService (mismas puertas, mismo test de
 * consistencia, mismas incidencias). Devuelve el informe de lo procesado.
 */
@Injectable()
export class IntegrationManualService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: IntegrationOutboxService,
    private readonly processor: IntegrationProcessorService,
  ) {}

  /** Colaboradores alcanzados por la selección (contratos del grupo) y sus empleadores. */
  async resolve(sel: ManualSelection) {
    const byGroup = sel.legalEntityId || sel.laborRegimeId || sel.staffCategoryId || sel.departmentId || sel.costCenterId;
    if (!sel.employeeIds?.length && !byGroup) throw new BadRequestException('Seleccione uno o varios colaboradores, o un grupo (empleador, régimen, estamento, área o centro de costo)');
    const where: Prisma.ContractWhereInput = {
      ...(sel.employeeIds?.length ? { employeeId: { in: sel.employeeIds } } : {}),
      ...(sel.legalEntityId ? { legalEntityId: sel.legalEntityId } : {}),
      ...(sel.laborRegimeId ? { laborRegimeId: sel.laborRegimeId } : {}),
      ...(sel.staffCategoryId ? { staffCategoryId: sel.staffCategoryId } : {}),
      ...(sel.costCenterId ? { costCenterId: sel.costCenterId } : {}),
      ...(sel.departmentId ? { position: { departmentId: sel.departmentId } } : {}),
    };
    const contracts = await this.prisma.contract.findMany({ where, select: { employeeId: true, legalEntityId: true } });
    const employeeIds = [...new Set([...(byGroup ? [] : sel.employeeIds ?? []), ...contracts.map((c) => c.employeeId)])].sort();
    const legalEntityIds = sel.includeCollective ? [...new Set([...(sel.legalEntityId ? [sel.legalEntityId] : []), ...contracts.map((c) => c.legalEntityId)])].sort() : [];
    return [
      ...employeeIds.map((id) => ({ type: 'EMPLOYEE' as DataAggregateType, id })),
      ...legalEntityIds.map((id) => ({ type: 'LEGAL_ENTITY' as DataAggregateType, id })),
    ];
  }

  async run(sel: ManualSelection, user: string | null) {
    const targets = await this.resolve(sel);
    if (!targets.length) throw new BadRequestException('La selección no alcanza colaboradores');
    const batch = `MANUAL-${new Date().toISOString().replace(/[-:.Z]/g, '')}`;
    const started = new Date();
    const lastSeq = (await this.prisma.integrationEvent.aggregate({ _max: { sequence: true } }))._max.sequence ?? BigInt(0);
    await this.prisma.$transaction((tx) => this.outbox.record(tx, targets.map((t) => ({
      aggregateType: t.type, aggregateId: t.id, sourceType: 'MANUAL_RECONCILE' as const, sourceTable: 'IntegrationManual', sourceId: batch,
      operation: 'RECONCILE' as const, idempotencyKey: `MANUAL:${t.type}:${t.id}:${batch}`, recordedBy: user,
    }))));
    if (sel.reevaluatePending) {
      await this.prisma.integrationEvent.updateMany({
        where: { status: { in: ['HELD', 'RETRY'] }, OR: targets.map((t) => ({ aggregateType: t.type, aggregateId: t.id })) },
        data: { nextAttemptAt: new Date() },
      });
    }
    // Mismo motor que la integración automática, agregado por agregado y en orden de secuencia.
    for (const t of targets) {
      for (let pass = 0; pass < MAX_PASSES; pass++) {
        const due = await this.prisma.integrationEvent.count({ where: { aggregateType: t.type, aggregateId: t.id, status: { in: ['PENDING', 'RETRY'] }, OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date() } }] } });
        if (!due && pass > 0) break;
        const outcome = await this.processor.processAggregate(t.type, t.id, true);
        if (!outcome || outcome === 'HELD' || outcome === 'ERROR') break;
      }
    }
    return this.report(batch, targets, lastSeq, started);
  }

  /** Informe: por agregado, los eventos del lote y los pendientes reevaluados, con su resultado. */
  private async report(batch: string, targets: Array<{ type: DataAggregateType; id: string }>, lastSeq: bigint, started: Date) {
    const events = await this.prisma.integrationEvent.findMany({
      where: {
        OR: targets.map((t) => ({ aggregateType: t.type, aggregateId: t.id })),
        AND: [{ OR: [{ sequence: { gt: lastSeq } }, { processedAt: { gte: started } }, { status: { in: [...PENDING] } }] }],
      },
      select: { aggregateType: true, aggregateId: true, sourceType: true, status: true, classification: true, statusReason: true, sequence: true },
      orderBy: { sequence: 'asc' },
    });
    const [employees, entities] = await Promise.all([
      this.prisma.employee.findMany({ where: { id: { in: targets.filter((t) => t.type === 'EMPLOYEE').map((t) => t.id) } }, select: { id: true, firstName: true, lastName: true } }),
      this.prisma.legalEntity.findMany({ where: { id: { in: targets.filter((t) => t.type === 'LEGAL_ENTITY').map((t) => t.id) } }, select: { id: true, name: true } }),
    ]);
    const result = (e: { status: string; classification: string | null }) =>
      e.status === 'INTEGRATED' || e.status === 'NOT_APPLICABLE' ? 'INTEGRADO'
        : e.status === 'HELD' && e.classification === 'INVALID' ? 'RETENIDO_INCONSISTENCIA'
          : e.status === 'HELD' ? 'EN_ESPERA_VENTANA'
            : e.status === 'FAILED' || e.status === 'RETRY' ? 'FALLIDO'
              : e.status === 'OBSERVED' ? 'OBSERVADO' : 'PENDIENTE';
    const detail = targets.map((t) => {
      const evs = events.filter((e) => e.aggregateType === t.type && e.aggregateId === t.id);
      const name = t.type === 'EMPLOYEE' ? employees.find((e) => e.id === t.id) : entities.find((e) => e.id === t.id);
      return {
        type: t.type, id: t.id, name: name ? ('name' in name ? name.name : `${name.firstName} ${name.lastName}`) : t.id,
        events: evs.map((e) => ({ sequence: Number(e.sequence), sourceType: e.sourceType, result: result(e), reason: e.statusReason })),
      };
    });
    const all = detail.flatMap((d) => d.events);
    const count = (r: string) => all.filter((e) => e.result === r).length;
    return {
      batch, aggregates: targets.length,
      totals: { processed: all.filter((e) => e.result !== 'PENDIENTE').length, integrated: count('INTEGRADO'), heldInconsistent: count('RETENIDO_INCONSISTENCIA'), heldWindow: count('EN_ESPERA_VENTANA'), failed: count('FALLIDO'), observed: count('OBSERVADO'), pending: count('PENDIENTE') },
      detail,
    };
  }
}
