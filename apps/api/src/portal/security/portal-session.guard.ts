import { CanActivate, createParamDecorator, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { PrismaService } from '../../prisma/prisma.service.js';
import { parseCookies, portalConfig } from '../portal-config.js';
import { limiters } from './rate-limit.js';
import { sameHash, sha256Hex } from './portal-crypto.js';

export interface PortalUser {
  sessionId: string;
  userId: string;
  email: string;
  employeeId: string;
  /** Empresas del colaborador según sus contratos registrados (alcance de sus datos en el portal). */
  legalEntityIds: string[];
  mfaEnabled: boolean;
  /**
   * Modo asistencia (solo lectura): un operador autorizado consulta el portal del colaborador.
   * userId/email siguen siendo los del colaborador atendido; la trazabilidad usa al operador.
   */
  assist?: { id: string; operatorUserId: string; operatorEmail: string; reason: string };
}

/** Actor de auditoría: el colaborador en su portal, o el operador en modo asistencia (canal ADMIN). */
export const auditActor = (p: PortalUser) =>
  p.assist
    ? { channel: 'ADMIN' as const, actorUserId: p.assist.operatorUserId, actorEmail: p.assist.operatorEmail, assistDetail: { modo: 'ASISTENCIA', asistenciaId: p.assist.id } }
    : { channel: 'PORTAL' as const, actorUserId: p.userId, actorEmail: p.email, assistDetail: null };

export const PORTAL_ALLOW_MFA_PENDING = 'portal:allowMfaPending';
/** Ruta disponible durante el segundo factor (solo la verificación del código y el cierre de sesión). */
export const AllowMfaPending = () => SetMetadata(PORTAL_ALLOW_MFA_PENDING, true);

export const CurrentPortalUser = createParamDecorator((_d: unknown, ctx: ExecutionContext): PortalUser => ctx.switchToHttp().getRequest().portal);

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Sesión del Portal del Colaborador: cookie HttpOnly + SameSite=Strict con un token opaco (solo su
 * SHA-256 está en la base), vida absoluta e inactividad limitadas, revocable, y protección CSRF por
 * encabezado (x-gpr-csrf) en toda operación que modifica datos. Ignora por completo el encabezado
 * Authorization: un token administrativo no abre el portal y la cookie del portal no abre la API
 * administrativa (la estrategia JWT solo lee Authorization: Bearer).
 */
@Injectable()
export class PortalSessionGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService, private readonly reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request & { portal?: PortalUser }>();
    const cfg = portalConfig();
    const token = parseCookies(req.headers.cookie)[cfg.cookieName];
    if (!token) throw new UnauthorizedException('Debes iniciar sesión en el Portal del Colaborador');
    const session = await this.prisma.portalSession.findUnique({ where: { tokenHash: sha256Hex(token) } });
    const now = new Date();
    if (!session || session.revokedAt) throw new UnauthorizedException('Tu sesión terminó. Inicia sesión nuevamente');
    if (session.expiresAt <= now || now.getTime() - session.lastSeenAt.getTime() > cfg.idleMinutes * 60_000) {
      await this.prisma.portalSession.updateMany({ where: { id: session.id, revokedAt: null }, data: { revokedAt: now, revokedReason: session.expiresAt <= now ? 'EXPIRADA' : 'INACTIVIDAD' } });
      throw new UnauthorizedException('Tu sesión expiró. Inicia sesión nuevamente');
    }
    const allowPending = this.reflector.getAllAndOverride<boolean>(PORTAL_ALLOW_MFA_PENDING, [ctx.getHandler(), ctx.getClass()]);
    if (session.mfaPending && !allowPending) throw new UnauthorizedException('Falta ingresar el código de verificación');
    if (UNSAFE.has(req.method)) {
      const csrf = String(req.headers['x-gpr-csrf'] ?? '');
      if (!csrf || !sameHash(sha256Hex(csrf), session.csrfHash)) throw new ForbiddenException('Solicitud rechazada por protección CSRF. Recarga la página');
    }
    const user = await this.prisma.user.findUnique({ where: { id: session.userId }, select: { id: true, email: true, isActive: true, employeeId: true } });
    if (!user?.isActive || !user.employeeId) {
      await this.prisma.portalSession.update({ where: { id: session.id }, data: { revokedAt: now, revokedReason: 'CUENTA_NO_HABILITADA' } });
      throw new UnauthorizedException('Tu cuenta no está habilitada para el portal');
    }
    limiters.portalByUser.hit(user.id);
    const [contracts, cred] = await Promise.all([
      this.prisma.contract.findMany({ where: { employeeId: user.employeeId }, select: { legalEntityId: true }, distinct: ['legalEntityId'] }),
      this.prisma.portalCredential.findUnique({ where: { userId: user.id }, select: { mfaEnabledAt: true } }),
    ]);
    if (now.getTime() - session.lastSeenAt.getTime() > 60_000) {
      await this.prisma.portalSession.update({ where: { id: session.id }, data: { lastSeenAt: now } });
    }
    req.portal = { sessionId: session.id, userId: user.id, email: user.email, employeeId: user.employeeId, legalEntityIds: contracts.map((c) => c.legalEntityId), mfaEnabled: !!cred?.mfaEnabledAt };
    return true;
  }
}
