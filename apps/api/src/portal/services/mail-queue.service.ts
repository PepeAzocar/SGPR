import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { PortalMailService } from './mail.service.js';
import { maxAttempts, nextState } from './mail-queue-rules.js';

type Db = Prisma.TransactionClient | PrismaService;
interface Claimed { id: string; notificationId: string | null; toAddress: string; subject: string; body: string; purpose: string; attempts: number; maxAttempts: number }

/**
 * ARQ-PORTAL-02 · E-5: cola persistente de correo con reintentos seguros.
 *
 * - Se encola en la MISMA transacción que la notificación: si la operación de negocio se confirma, el
 *   correo queda pendiente aunque el proceso se caiga a continuación.
 * - `dedupeKey` único: una notificación produce a lo sumo un correo, aunque el encolado se repita.
 * - Toma de trabajo con `FOR UPDATE SKIP LOCKED` y *lease*: varios procesos (portal y administración)
 *   trabajan la cola sin enviar dos veces la misma fila; una fila tomada por un proceso caído se recupera
 *   al vencer su lease (entrega «al menos una vez»: el único duplicado posible es un corte entre la
 *   aceptación del servidor SMTP y el registro del resultado, y queda trazado por intento).
 * - Intentos limitados con espera creciente; cada intento queda en el registro inmutable col_correo.
 * - El texto es genérico (sin montos, documentos ni enlaces de un solo uso). La recuperación de contraseña
 *   NO se encola: su enlace es secreto y de vigencia corta; si falla, el colaborador solicita otro.
 */
@Injectable()
export class PortalMailQueueService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('PortalMailQueue');
  private readonly worker = `${hostname().slice(0, 40)}:${process.pid}:${randomUUID().slice(0, 8)}`;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly prisma: PrismaService, private readonly mail: PortalMailService) {}

  private enabled() { return (process.env.PORTAL_MAIL_WORKER ?? 'on').toLowerCase() !== 'off'; }

  onApplicationBootstrap() {
    if (!this.enabled()) { this.log.warn('Envío de la cola de correo DESACTIVADO en este proceso (PORTAL_MAIL_WORKER=off)'); return; }
    const every = Math.max(Number(process.env.PORTAL_MAIL_QUEUE_INTERVAL_MS ?? 30_000) || 30_000, 200);
    this.timer = setInterval(() => void this.tick(), every);
    setTimeout(() => void this.tick(), 1_000); // tras un reinicio, procesa lo pendiente
  }

  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  /** Encola (idempotente por dedupeKey). Debe llamarse dentro de la transacción de la notificación. */
  async enqueue(db: Db, m: { dedupeKey: string; notificationId: string | null; userId: string; toAddress: string; subject: string; body: string; purpose: string }) {
    const id = randomUUID();
    const rows = await db.$executeRaw`
      INSERT INTO "col_correo_cola" ("id","dedupeKey","notificationId","userId","toAddress","subject","body","purpose","maxAttempts")
      VALUES (${id}, ${m.dedupeKey}, ${m.notificationId}, ${m.userId}, ${m.toAddress}, ${m.subject.slice(0, 200)}, ${m.body.slice(0, 2000)}, ${m.purpose.slice(0, 40)}, ${maxAttempts()})
      ON CONFLICT ("dedupeKey") DO NOTHING`;
    return rows === 1;
  }

  /** Pide un ciclo pronto (después del commit de quien encoló). */
  kick() { if (this.enabled()) setTimeout(() => void this.tick(), 150); }

  /** Un ciclo: toma hasta `batch` filas vencidas y las intenta enviar. Devuelve cuántas procesó. */
  async tick(batch = 20): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const leaseSeconds = Math.max(Number(process.env.PORTAL_MAIL_LEASE_SECONDS ?? 120) || 120, 5);
      const claimed = await this.prisma.$queryRaw<Claimed[]>`
        UPDATE "col_correo_cola" q SET "status" = 'ENVIANDO', "attempts" = q."attempts" + 1,
               "lockedUntil" = (now() AT TIME ZONE 'UTC') + make_interval(secs => ${leaseSeconds}), "lockedBy" = ${this.worker}, "updatedAt" = (now() AT TIME ZONE 'UTC')
        WHERE q."id" IN (
          SELECT "id" FROM "col_correo_cola"
          WHERE (("status" = 'PENDIENTE' AND "nextAttemptAt" <= (now() AT TIME ZONE 'UTC')) OR ("status" = 'ENVIANDO' AND "lockedUntil" < (now() AT TIME ZONE 'UTC')))
            AND "attempts" < "maxAttempts"
          ORDER BY "nextAttemptAt" LIMIT ${batch} FOR UPDATE SKIP LOCKED)
        RETURNING q."id", q."notificationId", q."toAddress", q."subject", q."body", q."purpose", q."attempts", q."maxAttempts"`;
      // Filas tomadas por un proceso caído que ya agotaron sus intentos: se cierran como FALLIDO.
      await this.prisma.$executeRaw`
        UPDATE "col_correo_cola" SET "status" = 'FALLIDO', "lockedUntil" = NULL, "lockedBy" = NULL, "lastError" = 'Intentos agotados (proceso interrumpido)', "updatedAt" = (now() AT TIME ZONE 'UTC')
        WHERE "status" = 'ENVIANDO' AND "lockedUntil" < (now() AT TIME ZONE 'UTC') AND "attempts" >= "maxAttempts"`;
      for (const row of claimed) await this.deliver(row);
      return claimed.length;
    } catch (e) {
      this.log.error(`Ciclo de la cola de correo: ${(e as Error).message.slice(0, 200)}`);
      return 0;
    } finally {
      this.running = false;
    }
  }

  private async deliver(row: Claimed) {
    const result = await this.mail.send({ to: row.toAddress, subject: row.subject, text: row.body, purpose: row.purpose, queueId: row.id, attempt: row.attempts });
    if (result === 'SIN_CANAL') {
      // Sin canal configurado: no se reintenta en bucle; queda trazado y la notificación sigue en el portal.
      await this.prisma.$executeRaw`UPDATE "col_correo_cola" SET "status" = 'DESCARTADO', "lockedUntil" = NULL, "lockedBy" = NULL, "lastError" = 'Sin canal de correo configurado', "updatedAt" = (now() AT TIME ZONE 'UTC') WHERE "id" = ${row.id} AND "lockedBy" = ${this.worker}`;
      if (row.notificationId) await this.prisma.portalNotification.updateMany({ where: { id: row.notificationId }, data: { emailStatus: 'SIN_CANAL' } });
      return;
    }
    const st = nextState(row.attempts, row.maxAttempts, result === 'ENVIADO' ? 'ENVIADO' : 'ERROR', new Date());
    const error = result === 'ENVIADO' ? null : 'Falla del canal de correo (detalle en col_correo)';
    // Solo el proceso que tiene el lease registra el resultado (si lo perdió, otro ya lo retomó).
    await this.prisma.$executeRaw`
      UPDATE "col_correo_cola" SET "status" = ${st.status}, "lockedUntil" = NULL, "lockedBy" = NULL,
             "sentAt" = CASE WHEN ${st.status} = 'ENVIADO' THEN (now() AT TIME ZONE 'UTC') ELSE NULL END,
             "nextAttemptAt" = COALESCE(${st.nextAttemptAt?.toISOString() ?? null}::timestamp(3), "nextAttemptAt"),
             "lastError" = ${error}, "updatedAt" = (now() AT TIME ZONE 'UTC')
      WHERE "id" = ${row.id} AND "status" = 'ENVIANDO' AND "lockedBy" = ${this.worker}`;
    if (row.notificationId) await this.prisma.portalNotification.updateMany({ where: { id: row.notificationId }, data: { emailStatus: st.notification } });
  }
}
