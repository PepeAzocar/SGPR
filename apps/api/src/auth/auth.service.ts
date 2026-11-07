import { BadRequestException, ForbiddenException, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service.js';
import { LoginDto } from './dto/login.dto.js';
import { decryptSecret, encryptSecret, mfaAvailable, newTotpSecret, otpauthUri, verifyTotp } from '../portal/security/portal-crypto.js';

/**
 * SEG-CIERRE: acceso administrativo.
 *  - Bloqueo temporal: ADMIN_MAX_FAILED intentos fallidos (contraseña o código) bloquean ADMIN_LOCK_MINUTES.
 *  - Verificación en dos pasos (TOTP, aplicaciones autenticadoras gratuitas) obligatoria para operadores:
 *    roles legados ADMIN/RRHH, clasificación OPERADOR o cualquier rol de acceso asignado.
 *  - Reutiliza la credencial del Portal (portal_credencial): mismo usuario, mismo segundo factor.
 *  - Todo queda en SecurityAuditLog (append-only).
 */
export const ADMIN_MAX_FAILED = Number(process.env.ADMIN_MAX_FAILED ?? 5);
export const ADMIN_LOCK_MINUTES = Number(process.env.ADMIN_LOCK_MINUTES ?? 15);
const GENERIC = 'Credenciales inválidas o cuenta bloqueada temporalmente';
let dummy: string | null = null;
/** Hash de relleno: iguala el tiempo de respuesta cuando la cuenta no existe o está bloqueada. */
const DUMMY = () => (dummy ??= bcrypt.hashSync('gpr-relleno-temporal', 10));

type UserRow = { id: string; email: string; role: string; employeeId: string | null; userType: string | null; isActive: boolean };

export async function requiresMfa(prisma: PrismaService, user: { id: string; role: string; userType?: string | null }) {
  if (user.role === 'ADMIN' || user.role === 'RRHH' || user.userType === 'OPERADOR') return true;
  return (await prisma.userAccessRole.count({ where: { userId: user.id, role: { isActive: true } } })) > 0;
}

@Injectable()
export class AuthService {
  constructor(private prisma: PrismaService, private jwt: JwtService) {}

  private log(action: string, user: { id?: string; email: string } | null, email: string, detail: Record<string, unknown> = {}) {
    return this.prisma.securityAuditLog.create({ data: { action, targetUserId: user?.id ?? null, targetEmail: email, performedById: user?.id ?? null, performedBy: email || 'anónimo', detail: detail as never } });
  }

  private credential(userId: string) {
    return this.prisma.portalCredential.upsert({ where: { userId }, update: {}, create: { userId } });
  }

  private async fail(user: UserRow, kind: 'CONTRASENA' | 'CODIGO', ip: string | null) {
    const cred = await this.credential(user.id);
    const failed = cred.failedCount + 1;
    const lock = failed >= ADMIN_MAX_FAILED;
    await this.prisma.portalCredential.update({ where: { userId: user.id }, data: { failedCount: lock ? 0 : failed, lockedUntil: lock ? new Date(Date.now() + ADMIN_LOCK_MINUTES * 60_000) : cred.lockedUntil, updatedAt: new Date() } });
    await this.log(lock ? 'CUENTA_BLOQUEADA' : kind === 'CODIGO' ? 'MFA_FALLIDO' : 'LOGIN_FALLIDO', user, user.email, { ip, intentos: failed, ...(lock ? { minutos: ADMIN_LOCK_MINUTES } : {}) });
  }

  private async isLocked(userId: string) {
    const cred = await this.credential(userId);
    return !!cred.lockedUntil && cred.lockedUntil > new Date();
  }

  private async session(user: UserRow, amr: string[], ip: string | null) {
    const accessToken = await this.jwt.signAsync({ sub: user.id, email: user.email, role: user.role, amr });
    await this.prisma.portalCredential.update({ where: { userId: user.id }, data: { failedCount: 0, lockedUntil: null, lastLoginAt: new Date(), updatedAt: new Date() } });
    await this.log('LOGIN_OK', user, user.email, { ip, factores: amr });
    const accessRows = await this.prisma.$queryRaw<Array<{ roleCode: string; permissionCode: string | null }>>`
      SELECT r.code AS "roleCode", p.code AS "permissionCode"
      FROM "UserAccessRole" ur
      JOIN "AccessRole" r ON r.id = ur."roleId" AND r."isActive" = true
      LEFT JOIN "AccessRolePermission" rp ON rp."roleId" = r.id
      LEFT JOIN "AccessPermission" p ON p.id = rp."permissionId"
      WHERE ur."userId" = ${user.id}
    `;
    const accessRoles = [...new Set(accessRows.map((row) => row.roleCode))];
    const permissions = [...new Set(accessRows.map((row) => row.permissionCode).filter((code): code is string => Boolean(code)))];
    return { accessToken, user: { id: user.id, email: user.email, role: user.role, employeeId: user.employeeId, accessRoles, permissions } };
  }

  private mfaToken(user: UserRow) {
    return this.jwt.signAsync({ sub: user.id, purpose: 'mfa' }, { expiresIn: '5m' });
  }

  /** Primer factor. Si la cuenta exige segundo factor, devuelve un token de verificación (no de acceso). */
  async login(dto: LoginDto, ip: string | null = null) {
    const email = String(dto.email ?? '').trim().toLowerCase();
    const user = (await this.prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } })) as UserRow | null;
    if (!user || !user.isActive) {
      await bcrypt.compare(String(dto.password ?? ''), DUMMY());
      await this.log('LOGIN_FALLIDO', null, email, { ip, causa: 'CUENTA_INEXISTENTE_O_INACTIVA' });
      throw new UnauthorizedException(GENERIC);
    }
    if (await this.isLocked(user.id)) {
      await bcrypt.compare(String(dto.password ?? ''), DUMMY());
      await this.log('LOGIN_RECHAZADO_BLOQUEO', user, user.email, { ip });
      throw new UnauthorizedException(GENERIC);
    }
    const full = (await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } }));
    if (!(await bcrypt.compare(String(dto.password ?? ''), full.passwordHash))) {
      await this.fail(user, 'CONTRASENA', ip);
      throw new UnauthorizedException(GENERIC);
    }
    if (!(await requiresMfa(this.prisma, user))) return this.session(user, ['pwd'], ip);
    if (!mfaAvailable()) throw new ServiceUnavailableException('La verificación en dos pasos no está configurada en el servidor (PORTAL_MFA_KEY): use la recuperación administrativa local');
    const cred = await this.credential(user.id);
    await this.log('LOGIN_PRIMER_FACTOR', user, user.email, { ip, segundoFactor: cred.mfaEnabledAt ? 'VERIFICAR' : 'ENROLAR' });
    return cred.mfaEnabledAt
      ? { mfaRequired: true, mfaToken: await this.mfaToken(user) }
      : { mfaEnrollmentRequired: true, mfaToken: await this.mfaToken(user) };
  }

  private async fromMfaToken(token: string) {
    let payload: { sub?: string; purpose?: string };
    try { payload = await this.jwt.verifyAsync(String(token ?? '')); } catch { throw new UnauthorizedException('La verificación expiró: vuelva a ingresar su contraseña'); }
    if (payload.purpose !== 'mfa' || !payload.sub) throw new UnauthorizedException('Token de verificación inválido');
    const user = (await this.prisma.user.findUnique({ where: { id: payload.sub } })) as UserRow | null;
    if (!user?.isActive) throw new UnauthorizedException(GENERIC);
    if (await this.isLocked(user.id)) throw new UnauthorizedException(GENERIC);
    return user;
  }

  /** Segundo factor de una cuenta enrolada. */
  async verifyMfa(token: string, code: string, ip: string | null = null) {
    const user = await this.fromMfaToken(token);
    const cred = await this.credential(user.id);
    if (!cred.mfaSecretEnc) throw new BadRequestException('La cuenta no tiene segundo factor enrolado');
    const step = verifyTotp(decryptSecret(cred.mfaSecretEnc), String(code ?? '').trim(), cred.mfaLastStep === null ? null : Number(cred.mfaLastStep));
    if (step === null) { await this.fail(user, 'CODIGO', ip); throw new UnauthorizedException('Código incorrecto'); }
    await this.prisma.portalCredential.update({ where: { userId: user.id }, data: { mfaLastStep: BigInt(step) } });
    return this.session(user, ['pwd', 'otp'], ip);
  }

  /** Enrolamiento obligatorio (primer ingreso o tras un restablecimiento): genera la clave para la aplicación autenticadora. */
  async enrollStart(token: string) {
    const user = await this.fromMfaToken(token);
    const cred = await this.credential(user.id);
    if (cred.mfaEnabledAt) throw new ForbiddenException('La cuenta ya tiene segundo factor: ingrese su código');
    const secret = newTotpSecret();
    await this.prisma.portalCredential.update({ where: { userId: user.id }, data: { mfaPendingSecretEnc: encryptSecret(secret), updatedAt: new Date() } });
    return { secret, otpauthUri: otpauthUri(secret, user.email, 'GPR Administración') };
  }

  async enrollConfirm(token: string, code: string, ip: string | null = null) {
    const user = await this.fromMfaToken(token);
    const cred = await this.credential(user.id);
    if (cred.mfaEnabledAt) throw new ForbiddenException('La cuenta ya tiene segundo factor');
    if (!cred.mfaPendingSecretEnc) throw new BadRequestException('Primero genere la clave de configuración');
    const step = verifyTotp(decryptSecret(cred.mfaPendingSecretEnc), String(code ?? '').trim(), null);
    if (step === null) { await this.fail(user, 'CODIGO', ip); throw new UnauthorizedException('Código incorrecto: revise la hora del teléfono y la clave ingresada'); }
    await this.prisma.portalCredential.update({ where: { userId: user.id }, data: { mfaSecretEnc: cred.mfaPendingSecretEnc, mfaPendingSecretEnc: null, mfaEnabledAt: new Date(), mfaLastStep: BigInt(step), updatedAt: new Date() } });
    await this.log('MFA_ACTIVADO', user, user.email, { ip });
    return this.session(user, ['pwd', 'otp'], ip);
  }
}
