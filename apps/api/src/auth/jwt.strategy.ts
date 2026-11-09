import { requiresMfa } from './auth.service.js';
import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { adminCookieToken, csrfProblem } from './admin-session.js';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { UserRole } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';

export interface JwtPayload { sub: string; email: string; role: UserRole; amr?: string[]; purpose?: string }
export interface AuthenticatedUser {
  userId: string;
  email: string;
  role: UserRole;
  employeeId: string | null;
  accessRoles: string[];
  permissions: string[];
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(config: ConfigService, private prisma: PrismaService) {
    // DP-02: además del Bearer, la cookie HttpOnly de sesión cuando ADMIN_COOKIE_AUTH=on (ver admin-session.ts).
    super({ jwtFromRequest: ExtractJwt.fromExtractors([ExtractJwt.fromAuthHeaderAsBearerToken(), adminCookieToken]), ignoreExpiration: false, secretOrKey: config.get<string>('JWT_SECRET', 'change-me-in-production'), passReqToCallback: true });
  }

  async validate(req: Parameters<typeof csrfProblem>[0], payload: JwtPayload): Promise<AuthenticatedUser> {
    const csrf = csrfProblem(req);
    if (csrf) throw new ForbiddenException(csrf);
    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user?.isActive) throw new UnauthorizedException('Usuario inactivo o inexistente');
    // SEG-CIERRE: un token de verificación (segundo factor) nunca es un token de acceso.
    if (payload.purpose) throw new UnauthorizedException('Token no válido para acceder');
    // Operadores: el acceso exige haber completado el segundo factor (sesiones anteriores quedan sin efecto).
    if (!(payload.amr ?? []).includes('otp') && (await requiresMfa(this.prisma, user))) throw new UnauthorizedException('Se requiere verificación en dos pasos: vuelva a iniciar sesión');
    const rows = await this.prisma.$queryRaw<Array<{ roleCode: string; permissionCode: string | null }>>`
      SELECT r.code AS "roleCode", p.code AS "permissionCode"
      FROM "UserAccessRole" ur
      JOIN "AccessRole" r ON r.id = ur."roleId" AND r."isActive" = true
      LEFT JOIN "AccessRolePermission" rp ON rp."roleId" = r.id
      LEFT JOIN "AccessPermission" p ON p.id = rp."permissionId"
      WHERE ur."userId" = ${user.id}
    `;
    return {
      userId: user.id, email: user.email, role: user.role, employeeId: user.employeeId,
      accessRoles: [...new Set(rows.map((row) => row.roleCode))],
      permissions: [...new Set(rows.map((row) => row.permissionCode).filter((code): code is string => Boolean(code)))],
    };
  }
}
