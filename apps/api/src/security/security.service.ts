import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import type { CreateUserDto, UpdateUserDto, UserStatusDto } from './dto.js';
import { passwordPolicyViolations } from './password-policy.js';

type Tx = Prisma.TransactionClient;

/** Acciones de la auditoría de seguridad (tabla append-only "SecurityAuditLog"). */
export const SECURITY_AUDIT = {
  CREATED: 'USUARIO_CREADO',
  UPDATED: 'USUARIO_MODIFICADO',
  ACTIVATED: 'USUARIO_ACTIVADO',
  DEACTIVATED: 'USUARIO_DESACTIVADO',
  ROLES: 'ROLES_ASIGNADOS',
  PASSWORD_RESET: 'CONTRASENA_RESTABLECIDA',
  ROLE_PERMISSIONS: 'PERMISOS_DE_ROL_MODIFICADOS',
} as const;

const SECURITY_MANAGE = 'security.manage';
const BCRYPT_ROUNDS = 12;

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; meta?: { driverAdapterError?: { cause?: { code?: string } } } };
  return e?.code === 'P2002' || e?.meta?.driverAdapterError?.cause?.code === '23505';
}

@Injectable()
export class SecurityService {
  constructor(private prisma: PrismaService) {}

  async roles() {
    return this.prisma.$queryRaw<Array<{ id:string; code:string; name:string; description:string|null; isActive:boolean; permissions:string[] }>>`
      SELECT r.id,r.code,r.name,r.description,r."isActive",
             COALESCE(array_agg(p.code ORDER BY p.code) FILTER (WHERE p.code IS NOT NULL), ARRAY[]::varchar[]) AS permissions
      FROM "AccessRole" r
      LEFT JOIN "AccessRolePermission" rp ON rp."roleId"=r.id
      LEFT JOIN "AccessPermission" p ON p.id=rp."permissionId"
      GROUP BY r.id ORDER BY r.name`;
  }

  async permissions() {
    return this.prisma.$queryRaw<Array<{ id:string; code:string; name:string; module:string; description:string|null }>>`
      SELECT id,code,name,module,description FROM "AccessPermission" ORDER BY module,name`;
  }

  async users() {
    return this.prisma.$queryRaw<Array<{ id:string; email:string; fullName:string|null; userType:string|null; legacyRole:string; isActive:boolean; employeeId:string|null; roles:string[]; legalEntityIds:string[]; createdAt:Date; createdBy:string|null; updatedBy:string|null; deactivatedAt:Date|null; deactivatedBy:string|null }>>`
      SELECT u.id,u.email,u."fullName",u."userType"::text AS "userType",u.role::text AS "legacyRole",u."isActive",u."employeeId",
             u."createdAt",u."createdBy",u."updatedBy",u."deactivatedAt",u."deactivatedBy",
             COALESCE((SELECT array_agg(r.code ORDER BY r.code) FROM "UserAccessRole" ur JOIN "AccessRole" r ON r.id=ur."roleId" WHERE ur."userId"=u.id), ARRAY[]::varchar[]) AS roles,
             COALESCE((SELECT array_agg(s."legalEntityId" ORDER BY s."legalEntityId") FROM "UserLegalEntityScope" s WHERE s."userId"=u.id), ARRAY[]::text[]) AS "legalEntityIds"
      FROM "User" u ORDER BY u.email`;
  }

  /** Empresas disponibles para acotar usuarios (consulta propia de Seguridad, sin exigir people.view). */
  async legalEntities() {
    return this.prisma.legalEntity.findMany({ select: { id: true, code: true, name: true, status: true }, orderBy: { name: 'asc' } });
  }

  /** Colaboradores que pueden vincularse a una cuenta (Portal del Colaborador), con su vínculo actual. */
  async linkableEmployees() {
    const rows = await this.prisma.employee.findMany({ select: { id: true, rut: true, firstName: true, lastName: true, secondLastName: true, email: true, user: { select: { id: true, email: true } }, contracts: { select: { legalEntityId: true }, distinct: ['legalEntityId'] } }, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }] });
    return rows.map((e) => ({ id: e.id, rut: e.rut, name: [e.firstName, e.lastName, e.secondLastName].filter(Boolean).join(' '), email: e.email, linkedUserId: e.user?.id ?? null, linkedUserEmail: e.user?.email ?? null, legalEntityIds: e.contracts.map((c) => c.legalEntityId) }));
  }

  /** Vinculación inequívoca: el colaborador existe, no está vinculado a otra cuenta y tiene contrato en una empresa del alcance. */
  private async validEmployeeLink(employeeId: string, legalEntityIds: string[], userId?: string) {
    const emp = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { id: true, user: { select: { id: true, email: true } }, contracts: { select: { legalEntityId: true } } } });
    if (!emp) throw new BadRequestException('Colaborador no encontrado');
    if (emp.user && emp.user.id !== userId) throw new ConflictException(`El colaborador ya está vinculado a la cuenta ${emp.user.email}`);
    if (!emp.contracts.length) throw new BadRequestException('El colaborador no tiene contratos registrados');
    if (legalEntityIds.length && !emp.contracts.some((c) => legalEntityIds.includes(c.legalEntityId))) throw new BadRequestException('El colaborador no tiene contratos en las empresas asignadas a la cuenta');
  }

  async userAudit(userId: string) {
    return this.prisma.securityAuditLog.findMany({ where: { targetUserId: userId }, orderBy: { createdAt: 'desc' }, take: 200 });
  }

  // ── Creación ──────────────────────────────────────────────────────────────────────────────
  async createUser(dto: CreateUserDto, actor: AuthenticatedUser) {
    const email = dto.email.trim().toLowerCase();
    this.assertPassword(dto.password, email);
    const legalEntityIds = await this.validLegalEntities(dto.legalEntityIds, true);
    const roles = await this.validRoles(dto.roles ?? []);
    const existing = await this.prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } }, select: { id: true, isActive: true } });
    if (existing) throw new ConflictException(existing.isActive
      ? 'Ya existe un usuario con ese identificador de acceso'
      : 'Ya existe un usuario inactivo con ese identificador de acceso: reactívelo en lugar de crear uno nuevo');
    if (dto.employeeId) await this.validEmployeeLink(dto.employeeId, legalEntityIds);
    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);
    const isActive = dto.isActive ?? true;
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Rol legado EMPLOYEE: los permisos administrativos provienen SOLO de los roles RBAC asignados
        // (un RRHH/ADMIN legado concedería accesos implícitos, contrario al principio de mínimo privilegio).
        const user = await tx.user.create({ data: {
          email, passwordHash, role: 'EMPLOYEE', isActive, fullName: dto.fullName.trim(), userType: dto.userType, employeeId: dto.employeeId ?? null,
          createdBy: actor.email, updatedBy: actor.email,
          ...(isActive ? {} : { deactivatedAt: new Date(), deactivatedBy: actor.email }),
        } });
        for (const legalEntityId of legalEntityIds) await tx.userLegalEntityScope.create({ data: { userId: user.id, legalEntityId } });
        for (const role of roles) await tx.userAccessRole.create({ data: { userId: user.id, roleId: role.id } });
        await this.audit(tx, SECURITY_AUDIT.CREATED, user, actor, {
          fullName: user.fullName, userType: user.userType, isActive, legalEntityIds, legacyRole: 'EMPLOYEE', employeeId: user.employeeId,
        });
        if (roles.length) await this.audit(tx, SECURITY_AUDIT.ROLES, user, actor, { antes: [], despues: roles.map((r) => r.code).sort() });
        return this.userView(tx, user.id);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('Ya existe un usuario con ese identificador de acceso');
      throw err;
    }
  }

  // ── Modificación ──────────────────────────────────────────────────────────────────────────
  async updateUser(userId: string, dto: UpdateUserDto & { email?: unknown }, actor: AuthenticatedUser) {
    if (dto.email !== undefined) throw new BadRequestException('El identificador de acceso no se modifica (preserva el historial de solicitudes, aprobaciones y auditoría)');
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    if (dto.newPassword !== undefined) this.assertPassword(dto.newPassword, user.email);
    const legalEntityIds = dto.legalEntityIds !== undefined ? await this.validLegalEntities(dto.legalEntityIds, false) : undefined;
    const roles = dto.roles !== undefined ? await this.validRoles(dto.roles) : undefined;
    if (roles && userId === actor.userId) await this.assertKeepsOwnManage(roles.map((r) => r.id), actor);
    const passwordHash = dto.newPassword !== undefined ? await bcrypt.hash(dto.newPassword, BCRYPT_ROUNDS) : undefined;
    if (dto.employeeId) await this.validEmployeeLink(dto.employeeId, legalEntityIds ?? (await this.prisma.userLegalEntityScope.findMany({ where: { userId }, select: { legalEntityId: true } })).map((s) => s.legalEntityId), userId);

    return this.prisma.$transaction(async (tx) => {
      const changes: Record<string, { antes: unknown; despues: unknown }> = {};
      const data: Prisma.UserUpdateInput = {};
      if (dto.fullName !== undefined && dto.fullName.trim() !== user.fullName) { data.fullName = dto.fullName.trim(); changes.fullName = { antes: user.fullName, despues: data.fullName }; }
      if (dto.userType !== undefined && dto.userType !== user.userType) { data.userType = dto.userType; changes.userType = { antes: user.userType, despues: dto.userType }; }
      if (dto.employeeId !== undefined && dto.employeeId !== user.employeeId) {
        data.employee = dto.employeeId ? { connect: { id: dto.employeeId } } : { disconnect: true };
        changes.employeeId = { antes: user.employeeId, despues: dto.employeeId };
        // Al retirar o cambiar el vínculo se cierran las sesiones del portal de la cuenta.
        await tx.portalSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'VINCULO_COLABORADOR_MODIFICADO' } });
      }
      if (legalEntityIds) {
        const before = (await tx.userLegalEntityScope.findMany({ where: { userId }, select: { legalEntityId: true } })).map((s) => s.legalEntityId).sort();
        if (before.join() !== legalEntityIds.join()) {
          await tx.userLegalEntityScope.deleteMany({ where: { userId, legalEntityId: { notIn: legalEntityIds } } });
          for (const legalEntityId of legalEntityIds.filter((id) => !before.includes(id))) await tx.userLegalEntityScope.create({ data: { userId, legalEntityId } });
          changes.legalEntityIds = { antes: before, despues: legalEntityIds };
        }
      }
      if (passwordHash) data.passwordHash = passwordHash;
      if (Object.keys(changes).length || passwordHash) {
        data.updatedBy = actor.email;
        await tx.user.update({ where: { id: userId }, data });
      }
      if (Object.keys(changes).length) await this.audit(tx, SECURITY_AUDIT.UPDATED, user, actor, changes);
      if (passwordHash) await this.audit(tx, SECURITY_AUDIT.PASSWORD_RESET, user, actor, { nota: 'Contraseña restablecida por un administrador (el valor no se registra)' });
      if (roles) await this.replaceRoles(tx, user, roles, actor);
      return this.userView(tx, userId);
    });
  }

  // ── Activación / desactivación (nunca se elimina: se preserva el historial) ──────────────
  async setStatus(userId: string, dto: UserStatusDto, actor: AuthenticatedUser) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    if (user.isActive === dto.isActive) throw new BadRequestException(dto.isActive ? 'El usuario ya está activo' : 'El usuario ya está inactivo');
    if (!dto.isActive && userId === actor.userId) throw new ForbiddenException('No puede desactivar su propia cuenta');
    return this.prisma.$transaction(async (tx) => {
      if (!dto.isActive) await this.assertAnotherSecurityAdmin(tx, userId);
      await tx.user.update({ where: { id: userId }, data: dto.isActive
        ? { isActive: true, deactivatedAt: null, deactivatedBy: null, updatedBy: actor.email }
        : { isActive: false, deactivatedAt: new Date(), deactivatedBy: actor.email, updatedBy: actor.email } });
      await this.audit(tx, dto.isActive ? SECURITY_AUDIT.ACTIVATED : SECURITY_AUDIT.DEACTIVATED, user, actor, { motivo: dto.reason });
      return this.userView(tx, userId);
    });
  }

  // ── Roles y permisos ──────────────────────────────────────────────────────────────────────
  async setRolePermissions(roleId: string, permissionCodes: string[], actor?: AuthenticatedUser) {
    if (!Array.isArray(permissionCodes)) throw new BadRequestException('permissions debe ser un arreglo');
    const role = await this.prisma.$queryRaw<Array<{ id: string; code: string; isActive: boolean }>>`
      SELECT id,code,"isActive" FROM "AccessRole" WHERE id=${roleId}`;
    if (!role.length) throw new NotFoundException('Rol no encontrado');
    if (!role[0].isActive) throw new BadRequestException('No se puede modificar un rol inactivo');
    const uniqueCodes = [...new Set(permissionCodes)];
    const permissions = uniqueCodes.length ? await this.prisma.$queryRaw<Array<{id:string;code:string}>>`
      SELECT id,code FROM "AccessPermission" WHERE code = ANY(${uniqueCodes}::text[])` : [];
    if (permissions.length !== uniqueCodes.length) throw new BadRequestException('Uno o más permisos no existen');
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.$queryRaw<Array<{ code: string }>>`
        SELECT p.code FROM "AccessRolePermission" rp JOIN "AccessPermission" p ON p.id=rp."permissionId" WHERE rp."roleId"=${roleId}`;
      await tx.$executeRaw`DELETE FROM "AccessRolePermission" WHERE "roleId"=${roleId}`;
      for (const permission of permissions) {
        await tx.$executeRaw`INSERT INTO "AccessRolePermission" ("roleId","permissionId") VALUES (${roleId},${permission.id})`;
      }
      if (actor) await tx.securityAuditLog.create({ data: {
        action: SECURITY_AUDIT.ROLE_PERMISSIONS, performedById: actor.userId, performedBy: actor.email,
        detail: { rol: role[0].code, antes: before.map((b) => b.code).sort(), despues: permissions.map((p) => p.code).sort() },
      } });
    });
    return { roleId, permissions: permissions.map((p) => p.code).sort() };
  }

  async setUserRoles(userId: string, roleCodes: string[], actor: AuthenticatedUser) {
    if (!Array.isArray(roleCodes)) throw new BadRequestException('roles debe ser un arreglo');
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    const roles = await this.validRoles(roleCodes);
    if (userId === actor.userId) await this.assertKeepsOwnManage(roles.map((r) => r.id), actor);
    await this.prisma.$transaction((tx) => this.replaceRoles(tx, user, roles, actor));
    return { userId, roles: roles.map(r => r.code) };
  }

  // ── Auxiliares ────────────────────────────────────────────────────────────────────────────
  private assertPassword(password: string, email: string) {
    const issues = passwordPolicyViolations(password, email);
    if (issues.length) throw new BadRequestException(`Contraseña insegura: ${issues.join('; ')}`);
  }

  private async validRoles(roleCodes: string[]) {
    const codes = [...new Set(roleCodes.map((c) => String(c).trim()).filter(Boolean))];
    const roles = codes.length ? await this.prisma.$queryRaw<Array<{id:string;code:string}>>`
      SELECT id,code FROM "AccessRole" WHERE code = ANY(${codes}::text[]) AND "isActive"=true` : [];
    if (roles.length !== codes.length) throw new BadRequestException('Uno o más roles no existen o están inactivos');
    return roles;
  }

  private async validLegalEntities(ids: string[], required: boolean) {
    const unique = [...new Set(ids)].sort();
    if (required && !unique.length) throw new BadRequestException('Seleccione al menos una empresa');
    if (!unique.length) return unique;
    const found = await this.prisma.legalEntity.count({ where: { id: { in: unique } } });
    if (found !== unique.length) throw new BadRequestException('Una o más empresas no existen');
    return unique;
  }

  private async replaceRoles(tx: Tx, user: { id: string; email: string }, roles: Array<{ id: string; code: string }>, actor: AuthenticatedUser) {
    const before = (await tx.userAccessRole.findMany({ where: { userId: user.id }, include: { role: { select: { code: true } } } })).map((r) => r.role.code).sort();
    const after = roles.map((r) => r.code).sort();
    if (before.join() === after.join()) return;
    await tx.userAccessRole.deleteMany({ where: { userId: user.id, roleId: { notIn: roles.map((r) => r.id) } } });
    const kept = new Set(before);
    for (const role of roles.filter((r) => !kept.has(r.code))) await tx.userAccessRole.create({ data: { userId: user.id, roleId: role.id } });
    await this.audit(tx, SECURITY_AUDIT.ROLES, user, actor, { antes: before, despues: after });
  }

  /** Un operador no puede quitarse a sí mismo security.manage (evita perder la administración). */
  private async assertKeepsOwnManage(roleIds: string[], actor: AuthenticatedUser) {
    if (actor.role === 'ADMIN') return;
    const keeps = roleIds.length ? await this.prisma.accessRolePermission.count({ where: { roleId: { in: roleIds }, role: { isActive: true }, permission: { code: SECURITY_MANAGE } } }) : 0;
    if (!keeps) throw new ForbiddenException(`No puede quitarse a sí mismo el permiso ${SECURITY_MANAGE}`);
  }

  /** Debe quedar al menos otro usuario activo capaz de administrar la seguridad. */
  private async assertAnotherSecurityAdmin(tx: Tx, excludingUserId: string) {
    const rows = await tx.$queryRaw<Array<{ n: bigint }>>`
      SELECT COUNT(DISTINCT u.id) AS n FROM "User" u
      LEFT JOIN "UserAccessRole" ur ON ur."userId"=u.id
      LEFT JOIN "AccessRole" r ON r.id=ur."roleId" AND r."isActive"=true
      LEFT JOIN "AccessRolePermission" rp ON rp."roleId"=r.id
      LEFT JOIN "AccessPermission" p ON p.id=rp."permissionId"
      WHERE u."isActive"=true AND u.id<>${excludingUserId} AND (u.role='ADMIN' OR p.code=${SECURITY_MANAGE})`;
    if (!Number(rows[0]?.n ?? 0)) throw new ConflictException('Debe quedar al menos otro usuario activo que administre la seguridad');
  }

  private audit(tx: Tx, action: string, target: { id: string; email: string }, actor: AuthenticatedUser, detail: Record<string, unknown>) {
    return tx.securityAuditLog.create({ data: {
      action, targetUserId: target.id, targetEmail: target.email, performedById: actor.userId, performedBy: actor.email,
      detail: detail as Prisma.InputJsonValue,
    } });
  }

  private async userView(tx: Tx, userId: string) {
    const u = await tx.user.findUniqueOrThrow({ where: { id: userId }, include: { accessRoles: { include: { role: { select: { code: true } } } }, legalEntityScopes: { select: { legalEntityId: true } } } });
    return {
      id: u.id, email: u.email, fullName: u.fullName, userType: u.userType, legacyRole: u.role, isActive: u.isActive, employeeId: u.employeeId,
      createdAt: u.createdAt, createdBy: u.createdBy, updatedBy: u.updatedBy, deactivatedAt: u.deactivatedAt, deactivatedBy: u.deactivatedBy,
      roles: u.accessRoles.map((r) => r.role.code).sort(), legalEntityIds: u.legalEntityScopes.map((s) => s.legalEntityId).sort(),
    };
  }
}
