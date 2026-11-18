import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import { lockAggregate, type DataAggregateType } from '../payroll-data/payroll-data-loader.service.js';

type Db = Prisma.TransactionClient;

export type IntegrationSourceType =
  | 'CONTRACT'
  | 'CONTRACT_ANNEX'
  | 'EMPLOYEE_EVENT'
  | 'EMPLOYEE_AFP'
  | 'HEALTH_AFFILIATION'
  | 'PENSION_SAVING'
  | 'BANK_ACCOUNT'
  | 'EMPLOYEE'
  | 'LEGAL_ENTITY'
  | 'POSITION'
  | 'MANUAL_RECONCILE'
  | 'EXCEPTION_RECHECK'
  | 'LEAVE'
  | 'SUPPLEMENTAL'
  | 'EXPERIENCE'
  | 'BIENNIUM_POLICY'
  | 'MEDICAL_LEAVE'
  | 'UNION_AFFILIATION'
  | 'FAMILY_ALLOWANCE'
  | 'JUDICIAL_RETENTION'
  /** MREG-05: perfil del régimen del contrato (APS: categoría y nivel; docente: horas de aula). */
  | 'CONTRACT_PROFILE';

export interface OutboxEntry {
  aggregateType?: DataAggregateType;
  aggregateId: string;
  sourceType: IntegrationSourceType;
  sourceTable: string;
  sourceId: string;
  operation: 'CREATE' | 'UPDATE' | 'DELETE' | 'CANCEL' | 'RECONCILE';
  effectiveFrom?: Date | null;
  effectiveTo?: Date | null;
  /** Versión del registro de origen (p. ej. updatedAt): un mismo cambio emitido dos veces se deduplica. */
  version?: Date | string | null;
  idempotencyKey?: string;
  /** Solo nombres de campos y referencias: nunca valores personales. */
  payload?: Prisma.InputJsonValue;
  recordedBy?: string | null;
}

const day = (d: Date | null | undefined) => (d ? new Date(`${d.toISOString().slice(0, 10)}T00:00:00.000Z`) : null);

/**
 * Transactional Outbox (D7). Registra el evento de integración en la MISMA
 * transacción que el cambio de Gestión de Personas: si la transacción se revierte,
 * no queda evento; si el evento no se puede registrar, el cambio no se confirma.
 * Toma el bloqueo del agregado, de modo que el procesador nunca integra un estado
 * intermedio de un cambio en curso.
 */
@Injectable()
export class IntegrationOutboxService {
  async record(tx: Db, entries: OutboxEntry | OutboxEntry[]) {
    const list = (Array.isArray(entries) ? entries : [entries]).filter((e) => e.aggregateId);
    if (!list.length) return 0;
    const aggregates = [...new Set(list.map((e) => `${e.aggregateType ?? 'EMPLOYEE'}|${e.aggregateId}`))].sort();
    for (const a of aggregates) {
      const [type, id] = a.split('|') as [DataAggregateType, string];
      await lockAggregate(tx, type, id);
    }
    const result = await tx.integrationEvent.createMany({
      skipDuplicates: true,
      data: list.map((e) => {
        const version = e.version instanceof Date ? e.version.toISOString() : e.version;
        return {
          aggregateType: e.aggregateType ?? 'EMPLOYEE',
          aggregateId: e.aggregateId,
          sourceType: e.sourceType,
          sourceTable: e.sourceTable,
          sourceId: e.sourceId,
          operation: e.operation,
          effectiveFrom: day(e.effectiveFrom),
          effectiveTo: day(e.effectiveTo),
          idempotencyKey: e.idempotencyKey
            ?? `${e.sourceTable}:${e.sourceId}:${e.operation}:${e.aggregateId}:${version ?? randomUUID()}`,
          payload: e.payload,
          recordedBy: e.recordedBy ?? null,
        };
      }),
    });
    return result.count;
  }
}
