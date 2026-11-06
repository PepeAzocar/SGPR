import { BadRequestException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../../prisma/prisma.service.js';
import { passwordPolicyViolations } from '../../security/password-policy.js';
import { portalConfig } from '../portal-config.js';
import { limiters } from '../security/rate-limit.js';
import { decryptSecret, emailHash, encryptSecret, mfaAvailable, newToken, newTotpSecret, otpauthUri, sha256Hex, verifyTotp } from '../security/portal-crypto.js';
import type { PortalUser } from '../security/portal-session.guard.js';
import { PortalAuditService } from './portal-audit.service.js';
import { PortalMailService, PortalNotificationsService } from './notifications.service.js';

const GENERIC_LOGIN_ERROR = 'No fue posible iniciar sesión. Revisa tu correo y contraseña; si realizaste varios intentos, espera unos minutos.';
const GENERIC_RECOVERY = 'Si el correo corresponde a una cuenta habilitada, recibirás un enlace para crear una nueva contraseña. El enlace vence en pocos minutos y sirve una sola vez.';
// Hash bcrypt de referencia: igualar el tiempo de respuesta cuando el correo no existe.
let dummyHash: string | null = null;
const DUMMY = () => (dummyHash ??= bcrypt.hashSync(newToken(), 12));

export interface ClientInfo { ip: string | null; userAgent: string | null }
export interface NewSession { token: string; csrfToken: string; maxAgeMs: number; mfaRequired: boolean }

@Injectable()
export class PortalAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: PortalAuditService,
    private readonly mail: PortalMailService,
    private readonly notifications: PortalNotificationsService,
  ) {}

  async mfaPending(sessionId: string) {
    return !!(await this.prisma.portalSession.findUnique({ where: { id: sessionId }, select: { mfaPending: true } }))?.mfaPending;
  }

  capabilities() {
    return { passwordRecovery: this.mail.available(), mfa: mfaAvailable(), emailNotifications: this.mail.available() };
  }

  /** Cuenta habilitada para el portal: usuario activo vinculado inequívocamente a un colaborador con contrato. */
  private async eligibleUser(email: string) {
    const user = await this.prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
    if (!user || !user.isActive || !user.employeeId) return null;
    const contracts = await this.prisma.contract.count({ where: { employeeId: user.employeeId } });
    return contracts > 0 ? user : null;
  }

  private credential(userId: string) {
    return this.prisma.portalCredential.upsert({ where: { userId }, update: {}, create: { userId } });
  }

  private attempt(kind: 'LOGIN' | 'MFA' | 'RECUPERACION' | 'RESTABLECER', email: string, userId: string | null, ip: string | null, result: string) {
    return this.prisma.portalAttempt.create({ data: { id: randomUUID(), kind, emailHash: emailHash(email), userId, ip, result } });
  }

  private async createSession(userId: string, mfaPending: boolean, client: ClientInfo): Promise<NewSession> {
    const cfg = portalConfig();
    const token = newToken();
    const csrfToken = newToken();
    const maxAgeMs = cfg.absoluteHours * 3_600_000;
    await this.prisma.portalSession.create({
      data: { id: randomUUID(), userId, tokenHash: sha256Hex(token), csrfHash: sha256Hex(csrfToken), mfaPending, expiresAt: new Date(Date.now() + maxAgeMs), ip: client.ip, userAgent: client.userAgent?.slice(0, 300) ?? null },
    });
    return { token, csrfToken, maxAgeMs, mfaRequired: mfaPending };
  }

  async login(emailRaw: string, password: string, client: ClientInfo): Promise<NewSession> {
    const email = String(emailRaw ?? '').trim().toLowerCase();
    limiters.loginByIp.hit(`ip:${client.ip}`);
    limiters.loginByEmail.hit(emailHash(email));
    const cfg = portalConfig();
    const user = email ? await this.eligibleUser(email) : null;
    if (!user) {
      await bcrypt.compare(String(password ?? ''), DUMMY());
      await this.attempt('LOGIN', email, null, client.ip, 'CUENTA_NO_HABILITADA');
      throw new UnauthorizedException(GENERIC_LOGIN_ERROR);
    }
    const cred = await this.credential(user.id);
    if (cred.lockedUntil && cred.lockedUntil > new Date()) {
      await bcrypt.compare(String(password ?? ''), DUMMY());
      await this.attempt('LOGIN', email, user.id, client.ip, 'BLOQUEADA');
      throw new UnauthorizedException(GENERIC_LOGIN_ERROR);
    }
    const ok = await bcrypt.compare(String(password ?? ''), user.passwordHash);
    if (!ok) {
      const failed = cred.failedCount + 1;
      const lock = failed >= cfg.maxFailedLogins;
      await this.prisma.portalCredential.update({ where: { userId: user.id }, data: { failedCount: lock ? 0 : failed, lockedUntil: lock ? new Date(Date.now() + cfg.lockMinutes * 60_000) : cred.lockedUntil, updatedAt: new Date() } });
      await this.attempt('LOGIN', email, user.id, client.ip, lock ? 'CONTRASENA_INCORRECTA_BLOQUEO' : 'CONTRASENA_INCORRECTA');
      if (lock) {
        await this.audit.record({ channel: 'PORTAL', actorUserId: user.id, actorEmail: user.email, employeeId: user.employeeId, eventType: 'PORTAL_CUENTA_BLOQUEADA', entity: 'User', entityId: user.id, result: 'RECHAZADO', detail: { minutos: cfg.lockMinutes, ip: client.ip } });
        await this.notifications.notify(this.prisma, { userId: user.id, employeeId: user.employeeId, kind: 'SEGURIDAD', title: 'Bloqueo temporal por intentos fallidos', body: `Detectamos varios intentos fallidos de ingreso a tu cuenta. El acceso quedó bloqueado por ${cfg.lockMinutes} minutos. Si no fuiste tú, cambia tu contraseña.`, email: true });
      }
      throw new UnauthorizedException(GENERIC_LOGIN_ERROR);
    }
    const mfaPending = !!cred.mfaEnabledAt;
    await this.prisma.portalCredential.update({ where: { userId: user.id }, data: { failedCount: 0, lockedUntil: null, lastLoginAt: mfaPending ? cred.lastLoginAt : new Date(), updatedAt: new Date() } });
    await this.attempt('LOGIN', email, user.id, client.ip, mfaPending ? 'OK_MFA_PENDIENTE' : 'OK');
    const session = await this.createSession(user.id, mfaPending, client);
    await this.audit.record({ channel: 'PORTAL', actorUserId: user.id, actorEmail: user.email, employeeId: user.employeeId, eventType: mfaPending ? 'PORTAL_LOGIN_PRIMER_FACTOR' : 'PORTAL_LOGIN', entity: 'User', entityId: user.id, detail: { ip: client.ip } });
    return session;
  }

  async verifyMfa(p: PortalUser & { mfaPending?: boolean }, code: string, client: ClientInfo) {
    const session = await this.prisma.portalSession.findUniqueOrThrow({ where: { id: p.sessionId } });
    if (!session.mfaPending) return { ok: true };
    const cred = await this.credential(p.userId);
    if (!cred.mfaSecretEnc) throw new BadRequestException('La verificación en dos pasos no está activa');
    const step = verifyTotp(decryptSecret(cred.mfaSecretEnc), String(code ?? '').trim(), cred.mfaLastStep === null ? null : Number(cred.mfaLastStep));
    if (step === null) {
      const attempts = session.mfaAttempts + 1;
      const revoke = attempts >= portalConfig().maxMfaAttempts;
      await this.prisma.portalSession.update({ where: { id: session.id }, data: { mfaAttempts: attempts, ...(revoke ? { revokedAt: new Date(), revokedReason: 'MFA_INTENTOS' } : {}) } });
      await this.attempt('MFA', p.email, p.userId, client.ip, revoke ? 'CODIGO_INCORRECTO_SESION_REVOCADA' : 'CODIGO_INCORRECTO');
      throw new UnauthorizedException(revoke ? 'Demasiados códigos incorrectos. Inicia sesión nuevamente.' : 'Código incorrecto o vencido');
    }
    await this.prisma.$transaction([
      this.prisma.portalSession.update({ where: { id: session.id }, data: { mfaPending: false, lastSeenAt: new Date() } }),
      this.prisma.portalCredential.update({ where: { userId: p.userId }, data: { mfaLastStep: BigInt(step), lastLoginAt: new Date(), updatedAt: new Date() } }),
    ]);
    await this.attempt('MFA', p.email, p.userId, client.ip, 'OK');
    await this.audit.record({ channel: 'PORTAL', actorUserId: p.userId, actorEmail: p.email, employeeId: p.employeeId, eventType: 'PORTAL_LOGIN', entity: 'User', entityId: p.userId, detail: { segundoFactor: true, ip: client.ip } });
    return { ok: true };
  }

  async logout(p: PortalUser) {
    await this.prisma.portalSession.updateMany({ where: { id: p.sessionId, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'CIERRE_USUARIO' } });
    await this.audit.record({ channel: 'PORTAL', actorUserId: p.userId, actorEmail: p.email, employeeId: p.employeeId, eventType: 'PORTAL_LOGOUT', entity: 'PortalSession', entityId: p.sessionId });
  }

  /** Recuperación de acceso: misma respuesta exista o no la cuenta (no revela correos registrados). */
  async recover(emailRaw: string, client: ClientInfo) {
    const email = String(emailRaw ?? '').trim().toLowerCase();
    limiters.recoverByIp.hit(`ip:${client.ip}`);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return { message: GENERIC_RECOVERY };
    try { limiters.recoverByEmail.hit(emailHash(email)); } catch { await this.attempt('RECUPERACION', email, null, client.ip, 'LIMITE'); return { message: GENERIC_RECOVERY }; }
    const user = await this.eligibleUser(email);
    if (!user || !this.mail.available()) {
      await this.attempt('RECUPERACION', email, user?.id ?? null, client.ip, user ? 'SIN_CANAL_CORREO' : 'CUENTA_NO_HABILITADA');
      return { message: GENERIC_RECOVERY };
    }
    const cfg = portalConfig();
    const token = newToken();
    await this.prisma.$transaction(async (tx) => {
      await tx.portalToken.updateMany({ where: { userId: user.id, purpose: 'RECUPERACION', usedAt: null, invalidatedAt: null }, data: { invalidatedAt: new Date() } });
      await tx.portalToken.create({ data: { id: randomUUID(), userId: user.id, purpose: 'RECUPERACION', tokenHash: sha256Hex(token), expiresAt: new Date(Date.now() + cfg.resetMinutes * 60_000), ip: client.ip } });
    });
    // El token va en el fragmento (#): el navegador no lo envía al servidor ni en el encabezado Referer.
    const link = `${cfg.publicUrl}/colaborador/restablecer#token=${token}`;
    await this.mail.send({
      to: user.email, subject: 'GPR: crea una nueva contraseña', purpose: 'RECUPERACION',
      text: ['Hola:', '', 'Recibimos una solicitud para crear una nueva contraseña del Portal del Colaborador.', `Usa este enlace dentro de los próximos ${cfg.resetMinutes} minutos (sirve una sola vez):`, link, '', 'Si no lo solicitaste, ignora este mensaje: tu contraseña actual sigue vigente.'].join('\n'),
    });
    await this.attempt('RECUPERACION', email, user.id, client.ip, 'ENLACE_EMITIDO');
    await this.audit.record({ channel: 'PUBLICO', actorUserId: null, actorEmail: null, employeeId: user.employeeId, eventType: 'PORTAL_RECUPERACION_SOLICITADA', entity: 'User', entityId: user.id, detail: { ip: client.ip, vigenciaMinutos: cfg.resetMinutes } });
    return { message: GENERIC_RECOVERY };
  }

  async reset(token: string, newPassword: string, client: ClientInfo) {
    limiters.resetByIp.hit(`ip:${client.ip}`);
    const invalid = new BadRequestException('El enlace no es válido, ya fue usado o venció. Solicita uno nuevo.');
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) throw invalid;
    const row = await this.prisma.portalToken.findUnique({ where: { tokenHash: sha256Hex(token) } });
    if (!row || row.purpose !== 'RECUPERACION' || row.usedAt || row.invalidatedAt || row.expiresAt <= new Date()) {
      await this.attempt('RESTABLECER', 'token', row?.userId ?? null, client.ip, !row ? 'TOKEN_INEXISTENTE' : row.usedAt ? 'TOKEN_REUTILIZADO' : 'TOKEN_VENCIDO_O_INVALIDADO');
      throw invalid;
    }
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: row.userId } });
    if (!user.isActive || !user.employeeId) throw invalid;
    const issues = passwordPolicyViolations(newPassword, user.email);
    if (issues.length) throw new BadRequestException(issues);
    if (await bcrypt.compare(newPassword, user.passwordHash)) throw new BadRequestException(['La nueva contraseña debe ser distinta de la anterior']);
    const hash = await bcrypt.hash(newPassword, 12);
    await this.prisma.$transaction(async (tx) => {
      // Consumo atómico: si dos solicitudes usan el mismo enlace a la vez, solo una lo consume.
      const used = await tx.portalToken.updateMany({ where: { id: row.id, usedAt: null, invalidatedAt: null }, data: { usedAt: new Date() } });
      if (used.count !== 1) throw invalid;
      await tx.user.update({ where: { id: user.id }, data: { passwordHash: hash } });
      await tx.portalCredential.upsert({ where: { userId: user.id }, update: { passwordChangedAt: new Date(), failedCount: 0, lockedUntil: null, updatedAt: new Date() }, create: { userId: user.id, passwordChangedAt: new Date() } });
      await tx.portalSession.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'CONTRASENA_RESTABLECIDA' } });
    });
    await this.attempt('RESTABLECER', user.email, user.id, client.ip, 'OK');
    await this.audit.record({ channel: 'PUBLICO', actorUserId: user.id, actorEmail: user.email, employeeId: user.employeeId, eventType: 'PORTAL_CONTRASENA_RESTABLECIDA', entity: 'User', entityId: user.id, detail: { ip: client.ip, sesionesRevocadas: true } });
    await this.notifications.notify(this.prisma, { userId: user.id, employeeId: user.employeeId, kind: 'SEGURIDAD', title: 'Tu contraseña fue cambiada', body: 'Se creó una nueva contraseña mediante el enlace de recuperación y se cerraron todas tus sesiones. Si no fuiste tú, comunícate con Recursos Humanos.', email: true });
    return { message: 'Contraseña actualizada. Ya puedes iniciar sesión.' };
  }

  async changePassword(p: PortalUser, current: string, next: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: p.userId } });
    if (!(await bcrypt.compare(String(current ?? ''), user.passwordHash))) {
      await this.audit.record({ channel: 'PORTAL', actorUserId: p.userId, actorEmail: p.email, employeeId: p.employeeId, eventType: 'PORTAL_CAMBIO_CONTRASENA', result: 'RECHAZADO', detail: { motivo: 'contraseña actual incorrecta' } });
      throw new BadRequestException(['La contraseña actual no es correcta']);
    }
    const issues = passwordPolicyViolations(next, user.email);
    if (issues.length) throw new BadRequestException(issues);
    if (await bcrypt.compare(next, user.passwordHash)) throw new BadRequestException(['La nueva contraseña debe ser distinta de la actual']);
    const hash = await bcrypt.hash(next, 12);
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: p.userId }, data: { passwordHash: hash } }),
      this.prisma.portalCredential.upsert({ where: { userId: p.userId }, update: { passwordChangedAt: new Date(), updatedAt: new Date() }, create: { userId: p.userId, passwordChangedAt: new Date() } }),
      this.prisma.portalSession.updateMany({ where: { userId: p.userId, revokedAt: null, id: { not: p.sessionId } }, data: { revokedAt: new Date(), revokedReason: 'CAMBIO_CONTRASENA' } }),
    ]);
    await this.audit.record({ channel: 'PORTAL', actorUserId: p.userId, actorEmail: p.email, employeeId: p.employeeId, eventType: 'PORTAL_CAMBIO_CONTRASENA', entity: 'User', entityId: p.userId, detail: { otrasSesionesRevocadas: true } });
    await this.notifications.notify(this.prisma, { userId: p.userId, employeeId: p.employeeId, kind: 'SEGURIDAD', title: 'Cambiaste tu contraseña', body: 'Tu contraseña fue cambiada desde el portal y se cerraron tus otras sesiones. Si no fuiste tú, comunícate con Recursos Humanos.', email: true });
    return { message: 'Contraseña actualizada. Tus otras sesiones fueron cerradas.' };
  }

  // ── Verificación en dos pasos (TOTP) ──────────────────────────────────────────────────────────────
  async mfaSetup(p: PortalUser) {
    if (!mfaAvailable()) throw new BadRequestException('La verificación en dos pasos no está disponible en este servidor');
    const cred = await this.credential(p.userId);
    if (cred.mfaEnabledAt) throw new BadRequestException('La verificación en dos pasos ya está activa');
    const secret = newTotpSecret();
    await this.prisma.portalCredential.update({ where: { userId: p.userId }, data: { mfaPendingSecretEnc: encryptSecret(secret), updatedAt: new Date() } });
    return { secret, otpauthUri: otpauthUri(secret, p.email) };
  }

  async mfaEnable(p: PortalUser, code: string) {
    const cred = await this.credential(p.userId);
    if (!cred.mfaPendingSecretEnc) throw new BadRequestException('Primero genera la clave de configuración');
    const secret = decryptSecret(cred.mfaPendingSecretEnc);
    const step = verifyTotp(secret, String(code ?? '').trim(), null);
    if (step === null) throw new BadRequestException('Código incorrecto. Revisa la hora de tu teléfono e inténtalo nuevamente');
    await this.prisma.portalCredential.update({ where: { userId: p.userId }, data: { mfaSecretEnc: cred.mfaPendingSecretEnc, mfaPendingSecretEnc: null, mfaEnabledAt: new Date(), mfaLastStep: BigInt(step), updatedAt: new Date() } });
    await this.audit.record({ channel: 'PORTAL', actorUserId: p.userId, actorEmail: p.email, employeeId: p.employeeId, eventType: 'PORTAL_MFA_ACTIVADA', entity: 'User', entityId: p.userId });
    await this.notifications.notify(this.prisma, { userId: p.userId, employeeId: p.employeeId, kind: 'SEGURIDAD', title: 'Activaste la verificación en dos pasos', body: 'Desde ahora, al ingresar se te pedirá el código de tu aplicación autenticadora.', email: true });
    return { enabled: true };
  }

  async mfaDisable(p: PortalUser, password: string, code: string) {
    const [user, cred] = await Promise.all([this.prisma.user.findUniqueOrThrow({ where: { id: p.userId } }), this.credential(p.userId)]);
    if (!cred.mfaSecretEnc) throw new BadRequestException('La verificación en dos pasos no está activa');
    if (!(await bcrypt.compare(String(password ?? ''), user.passwordHash))) throw new BadRequestException(['La contraseña no es correcta']);
    const step = verifyTotp(decryptSecret(cred.mfaSecretEnc), String(code ?? '').trim(), cred.mfaLastStep === null ? null : Number(cred.mfaLastStep));
    if (step === null) throw new BadRequestException('Código incorrecto o ya utilizado');
    await this.prisma.portalCredential.update({ where: { userId: p.userId }, data: { mfaSecretEnc: null, mfaEnabledAt: null, mfaLastStep: null, updatedAt: new Date() } });
    await this.audit.record({ channel: 'PORTAL', actorUserId: p.userId, actorEmail: p.email, employeeId: p.employeeId, eventType: 'PORTAL_MFA_DESACTIVADA', entity: 'User', entityId: p.userId });
    await this.notifications.notify(this.prisma, { userId: p.userId, employeeId: p.employeeId, kind: 'SEGURIDAD', title: 'Desactivaste la verificación en dos pasos', body: 'Tu cuenta vuelve a ingresar solo con contraseña. Si no fuiste tú, comunícate con Recursos Humanos.', email: true });
    return { enabled: false };
  }

  async sessions(p: PortalUser) {
    const rows = await this.prisma.portalSession.findMany({ where: { userId: p.userId, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { lastSeenAt: 'desc' }, select: { id: true, createdAt: true, lastSeenAt: true, ip: true, userAgent: true } });
    return rows.map((r) => ({ ...r, current: r.id === p.sessionId }));
  }

  async revokeSession(p: PortalUser, id: string) {
    const r = await this.prisma.portalSession.updateMany({ where: { id, userId: p.userId, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'REVOCADA_USUARIO' } });
    if (!r.count) throw new NotFoundException('Sesión no encontrada');
    await this.audit.record({ channel: 'PORTAL', actorUserId: p.userId, actorEmail: p.email, employeeId: p.employeeId, eventType: 'PORTAL_SESION_REVOCADA', entity: 'PortalSession', entityId: id });
    return { revoked: true };
  }
}
