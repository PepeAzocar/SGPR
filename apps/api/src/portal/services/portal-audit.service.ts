import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { sha256Hex } from '../security/portal-crypto.js';

type Tx = Prisma.TransactionClient;

export interface AuditEvent {
  channel: 'PORTAL' | 'ADMIN' | 'SISTEMA' | 'PUBLICO';
  actorUserId?: string | null;
  actorEmail?: string | null;
  employeeId?: string | null;
  legalEntityId?: string | null;
  eventType: string;
  entity?: string | null;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  documentId?: string | null;
  result?: 'OK' | 'RECHAZADO' | 'ERROR';
  detail?: unknown;
}

/** JSON canónico (claves ordenadas): el hash no depende del orden en que jsonb devuelve las claves. */
export function canonical(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (typeof v === 'object') return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
const plain = (v: unknown) => (v === undefined || v === null ? null : JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x))));

export function eventHash(prevHash: string | null, row: Record<string, unknown>) {
  return sha256Hex(`${prevHash ?? 'GENESIS'}|${canonical(row)}`);
}

/**
 * Trazabilidad del portal y de los módulos de ausencias y certificados: cada evento queda encadenado
 * al anterior por SHA-256 (cualquier alteración posterior rompe la cadena y es detectable), y la tabla
 * es append-only por trigger.
 */
@Injectable()
export class PortalAuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(e: AuditEvent, tx?: Tx) {
    if (tx) return this.insert(tx, e);
    return this.prisma.$transaction((t) => this.insert(t, e));
  }

  private async insert(tx: Tx, e: AuditEvent) {
    await tx.$executeRaw`select pg_advisory_xact_lock(hashtext('col_auditoria'))`;
    const last = await tx.portalAudit.findFirst({ orderBy: { id: 'desc' }, select: { hash: true } });
    const row = {
      occurredAt: new Date().toISOString(), actorUserId: e.actorUserId ?? null, actorEmail: e.actorEmail ?? null, channel: e.channel,
      employeeId: e.employeeId ?? null, legalEntityId: e.legalEntityId ?? null, eventType: e.eventType, entity: e.entity ?? null,
      entityId: e.entityId ?? null, before: plain(e.before), after: plain(e.after), documentId: e.documentId ?? null, result: e.result ?? 'OK', detail: plain(e.detail),
    };
    const prevHash = last?.hash ?? null;
    const hash = eventHash(prevHash, row);
    return tx.portalAudit.create({
      data: { ...row, occurredAt: new Date(row.occurredAt), before: row.before ?? undefined, after: row.after ?? undefined, detail: row.detail ?? undefined, prevHash, hash } as Prisma.PortalAuditUncheckedCreateInput,
    });
  }

  /** Recalcula la cadena completa y devuelve el primer eslabón alterado, si lo hay. */
  async verifyChain() {
    const rows = await this.prisma.portalAudit.findMany({ orderBy: { id: 'asc' } });
    let prev: string | null = null;
    for (const r of rows) {
      const row = {
        occurredAt: r.occurredAt.toISOString(), actorUserId: r.actorUserId, actorEmail: r.actorEmail, channel: r.channel, employeeId: r.employeeId,
        legalEntityId: r.legalEntityId, eventType: r.eventType, entity: r.entity, entityId: r.entityId, before: r.before ?? null, after: r.after ?? null,
        documentId: r.documentId, result: r.result, detail: r.detail ?? null,
      };
      if (r.prevHash !== prev || eventHash(prev, row) !== r.hash) return { ok: false, events: rows.length, brokenAt: r.id.toString() };
      prev = r.hash;
    }
    return { ok: true, events: rows.length, brokenAt: null };
  }
}
