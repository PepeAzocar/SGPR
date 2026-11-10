import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { portalConfig } from '../portal-config.js';
import { PortalMailService } from './mail.service.js';

export { PortalMailService };
import { PortalMailQueueService } from './mail-queue.service.js';
import { safeTitle } from './mail-queue-rules.js';

type Db = Prisma.TransactionClient | PrismaService;

@Injectable()
export class PortalNotificationsService {
  constructor(private readonly prisma: PrismaService, private readonly mail: PortalMailService, private readonly queue: PortalMailQueueService) {}

  /**
   * Notificación interna y, si hay canal, aviso por correo con texto genérico: el correo solo invita a
   * ingresar al portal (sin montos, sin documentos y sin datos sensibles).
   * E-5: el correo se ENCOLA junto con la notificación (misma transacción) y lo envía la cola persistente
   * con reintentos; un fallo del canal no revierte la operación de negocio ni se pierde tras un reinicio.
   */
  async notify(db: Db, n: { userId: string; employeeId?: string | null; kind: string; title: string; body: string; link?: string | null; email?: boolean }) {
    const id = randomUUID();
    const user = n.email ? await db.user.findUnique({ where: { id: n.userId }, select: { email: true } }) : null;
    const queued = !!user && this.mail.available();
    const write = async (tx: Db) => {
      await tx.portalNotification.create({ data: { id, userId: n.userId, employeeId: n.employeeId ?? null, kind: n.kind, title: n.title.slice(0, 150), body: n.body.slice(0, 500), link: n.link ?? null, emailStatus: !n.email || !user ? 'NO_APLICA' : queued ? 'PENDIENTE' : 'SIN_CANAL' } });
      if (queued) {
        const title = safeTitle(n.title);
        await this.queue.enqueue(tx, { dedupeKey: `notif:${id}`, notificationId: id, userId: n.userId, toAddress: user!.email, subject: `GPR: ${title}`, body: genericMail(title), purpose: n.kind });
      }
    };
    // Dentro de una transacción ajena se usa esa misma; si no, se abre una para notificación + cola.
    if ('$transaction' in db) await (db as PrismaService).$transaction(async (tx) => write(tx));
    else await write(db);
    if (queued) this.queue.kick();
    return id;
  }

  /** Usuarios que pueden actuar en un paso (permiso RBAC o ADMIN) dentro del alcance de la empresa. */
  async holders(permission: string, legalEntityId: string) {
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT DISTINCT u.id FROM "User" u
      WHERE u."isActive" = true AND (
        u.role = 'ADMIN' OR EXISTS (
          SELECT 1 FROM "UserAccessRole" ur JOIN "AccessRole" r ON r.id = ur."roleId" AND r."isActive"
          JOIN "AccessRolePermission" rp ON rp."roleId" = r.id JOIN "AccessPermission" p ON p.id = rp."permissionId"
          WHERE ur."userId" = u.id AND p.code = ${permission}))
      AND (u.role = 'ADMIN' OR NOT EXISTS (SELECT 1 FROM "UserLegalEntityScope" s WHERE s."userId" = u.id)
           OR EXISTS (SELECT 1 FROM "UserLegalEntityScope" s WHERE s."userId" = u.id AND s."legalEntityId" = ${legalEntityId}))`;
    return rows.map((r) => r.id);
  }

  list(userId: string) {
    return this.prisma.portalNotification.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 100 });
  }

  markRead(userId: string, id: string) {
    return this.prisma.portalNotification.updateMany({ where: { id, userId, readAt: null }, data: { readAt: new Date() } });
  }
}

export function genericMail(title: string) {
  const url = `${portalConfig().publicUrl}/colaborador`;
  return [
    'Hola:',
    '',
    `Tienes una novedad en el Portal del Colaborador: ${title}.`,
    `Para revisarla, ingresa a ${url} con tu correo y contraseña.`,
    '',
    'Por tu seguridad, este correo no incluye montos, documentos ni datos personales.',
    'Si no reconoces esta actividad, comunícate con Recursos Humanos.',
  ].join('\n');
}
