import { randomUUID } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';

export interface MaintainerAuditEntry {
  entity: string;
  entityId: string;
  employeeId?: string | null;
  action: string;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  performedBy: string;
}

type AuditDb = Pick<Prisma.TransactionClient, 'maintainerAudit'>;

/** Asiento de la bitácora común (inmutable), dentro de la transacción del cambio cuando la hay. */
export function recordMaintainerAudit(db: AuditDb, e: MaintainerAuditEntry) {
  return db.maintainerAudit.create({
    data: {
      id: randomUUID(), entity: e.entity, entityId: e.entityId, employeeId: e.employeeId ?? null, action: e.action,
      before: (e.before ?? undefined) as Prisma.InputJsonValue, after: (e.after ?? undefined) as Prisma.InputJsonValue,
      reason: e.reason ?? null, performedBy: e.performedBy,
    },
  });
}
