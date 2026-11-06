import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { storageRoot } from '../../medical-leaves/private-storage.js';
import { portalConfig } from '../portal-config.js';
import { smtpConfigFromEnv, smtpSend } from './smtp.js';

type Db = Prisma.TransactionClient | PrismaService;

/**
 * Correo saliente. Canal 'ARCHIVO': escribe el mensaje como .eml en un directorio privado (pruebas
 * locales, sin servicios externos). Sin canal configurado, el correo queda registrado como SIN_CANAL.
 * Solo se registran destinatario, asunto y propósito: nunca el cuerpo (puede contener un enlace de un
 * solo uso) ni información salarial.
 */
@Injectable()
export class PortalMailService {
  private readonly log = new Logger('PortalMail');
  constructor(private readonly prisma: PrismaService) {}

  /** ARCHIVO (pruebas locales) o SMTP con proveedor externo configurado por variables de entorno. */
  available() { const ch = portalConfig().mailChannel; return ch === 'ARCHIVO' || (ch === 'SMTP' && !!smtpConfigFromEnv()); }

  async send(m: { to: string; subject: string; text: string; purpose: string }) {
    const cfg = portalConfig();
    const id = randomUUID();
    let status: 'ENVIADO' | 'SIN_CANAL' | 'ERROR' = 'SIN_CANAL';
    let error: string | null = null;
    let channel: string | null = null;
    if (cfg.mailChannel === 'SMTP') {
      const smtp = smtpConfigFromEnv();
      if (smtp) {
        channel = 'SMTP';
        try { await smtpSend(smtp, m.to, m.subject, m.text); status = 'ENVIADO'; }
        catch (e) { status = 'ERROR'; error = (e as Error).message.slice(0, 300); this.log.error(`SMTP ${m.purpose}: ${error}`); }
      }
    } else if (cfg.mailChannel === 'ARCHIVO') {
      channel = 'ARCHIVO';
      try {
        const dir = cfg.mailDir || join(storageRoot(), 'correo-saliente');
        mkdirSync(dir, { recursive: true });
        const eml = [`To: ${m.to}`, `From: GPR Portal del Colaborador <no-responder@gpr.local>`, `Subject: ${m.subject}`, `Date: ${new Date().toUTCString()}`, 'Content-Type: text/plain; charset=utf-8', '', m.text, ''].join('\r\n');
        writeFileSync(join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}_${m.purpose}_${id.slice(0, 8)}.eml`), eml, { mode: 0o600 });
        status = 'ENVIADO';
      } catch (e) {
        status = 'ERROR';
        error = (e as Error).message.slice(0, 300);
        this.log.error(`No fue posible dejar el correo ${m.purpose}: ${error}`);
      }
    }
    await this.prisma.portalMail.create({ data: { id, toAddress: m.to, subject: m.subject, purpose: m.purpose, status, channel, error } });
    return status;
  }
}

@Injectable()
export class PortalNotificationsService {
  constructor(private readonly prisma: PrismaService, private readonly mail: PortalMailService) {}

  /**
   * Notificación interna y, si hay canal, aviso por correo con texto genérico: el correo solo invita a
   * ingresar al portal (sin montos, sin documentos y sin datos sensibles).
   */
  async notify(db: Db, n: { userId: string; employeeId?: string | null; kind: string; title: string; body: string; link?: string | null; email?: boolean }) {
    const id = randomUUID();
    await db.portalNotification.create({ data: { id, userId: n.userId, employeeId: n.employeeId ?? null, kind: n.kind, title: n.title.slice(0, 150), body: n.body.slice(0, 500), link: n.link ?? null, emailStatus: 'NO_APLICA' } });
    if (n.email) {
      const user = await db.user.findUnique({ where: { id: n.userId }, select: { email: true } });
      if (user) {
        // Se envía fuera de la transacción: un fallo del canal no revierte la operación de negocio.
        setImmediate(() => {
          void this.mail.send({ to: user.email, subject: `GPR: ${n.title}`, purpose: n.kind, text: genericMail(n.title) })
            .then((status) => this.prisma.portalNotification.update({ where: { id }, data: { emailStatus: status } }))
            .catch(() => undefined);
        });
      }
    }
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
