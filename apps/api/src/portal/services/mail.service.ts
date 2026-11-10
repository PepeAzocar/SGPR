import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaService } from '../../prisma/prisma.service.js';
import { storageRoot } from '../../medical-leaves/private-storage.js';
import { portalConfig } from '../portal-config.js';
import { smtpConfigFromEnv, smtpSend } from './smtp.js';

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

  async send(m: { to: string; subject: string; text: string; purpose: string; queueId?: string; attempt?: number }) {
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
    await this.prisma.portalMail.create({ data: { id, toAddress: m.to, subject: m.subject, purpose: m.purpose, status, channel, error, queueId: m.queueId ?? null, attempt: m.attempt ?? null } });
    return status;
  }
}
