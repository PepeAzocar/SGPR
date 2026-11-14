import { GLOBAL_SCOPE } from '../common/security/employer-scope.js';
const GLOBAL_ROLE = 'PAYROLL_GLOBAL_SCOPE';
import { RoleIncompatibilityService } from './role-incompatibility.service.js';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import type { CreateRoleDto, CreateUserDto, UpdateRoleDto, UserStatusDto, UpdateUserDto } from './dto.js';
import { passwordPolicyViolations } from './password-policy.js';
import { IdentityService } from '../common/identity/identity.service.js';
import { checkRut } from '../common/validators/rut.util.js';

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
  ROLE_CREATED: 'ROL_CREADO',
  ROLE_UPDATED: 'ROL_MODIFICADO',
  IDENTITY_REGISTERED: 'IDENTIDAD_REGULARIZADA',
} as const;

const SECURITY_MANAGE = 'security.manage';
const BCRYPT_ROUNDS = 12;

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; meta?: { driverAdapterError?: { cause?: { code?: string } } } };
  return e?.code === 'P2002' || e?.meta?.driverAdapterError?.cause?.code === '23505';
}

@Injectable()
export class SecurityService {
  constructor(private prisma: PrismaService, private identity: IdentityService, private incompat: RoleIncompatibilityService) {}

  /**
   * SEG-ID: RUN de la persona dueña de la cuenta. Obligatorio para operadores; si la cuenta se vincula a un
   * colaborador debe coincidir con el de su ficha (y se toma de ella si no se informa).
   */
  private async personRutFor(input: string | null | undefined, employeeId: string | null | undefined, userType: string | null | undefined, required: boolean) {
    let rut: string | null = null;
    if (input) {
      const c = checkRut(input);
      if (!c.valid) throw new BadRequestException(c.reason === 'DV' ? 'RUN de la persona con dígito verificador incorrecto' : 'RUN de la persona con formato inválido');
      rut = c.normalized;
    }
    if (employeeId) {
      const emp = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { rut: true } });
      const empRut = emp?.rut ? emp.rut.replace(/[.\s]/g, '').toUpperCase() : null;
      if (rut && empRut && rut !== empRut) throw new BadRequestException('El RUN de la persona no coincide con el del colaborador vinculado');
      rut = rut ?? empRut;
    }
    if (required && userType === 'OPERADOR' && !rut) throw new BadRequestException('Las cuentas de operador requieren el RUN de la persona (identidad para la segregación de funciones)');
    return rut;
  }

  /** SEG-ID: nadie modifica los privilegios de su propia persona (ninguna de sus cuentas): lo hace otro administrador. */
  private async assertNotOwnPrivileges(actor: AuthenticatedUser, target: { userId?: string; email?: string; employeeId?: string | null; rut?: string | null }, what: string) {
    await this.identity.assertNotSelf({ userId: actor.userId, email: actor.email, employeeId: actor.employeeId }, target, `${what} de su propia persona (cualquiera de sus cuentas) los realiza otro administrador`);
  }

  /**
   * IDN-01: quien administra Seguridad (crea cuentas, asigna roles o permisos, desbloquea, restablece MFA…) debe tener
   * una identidad individual verificable (RUN propio o de su ficha). Sin ella la segregación de funciones no puede
   * reconocer sus otras cuentas. El ingreso y las demás funciones no se bloquean: solo estas operaciones, hasta
   * regularizar la identidad (Seguridad → «Mi identidad» o la recuperación local).
   */
  async assertActorIdentified(actor: AuthenticatedUser) {
    if (!actor?.userId) throw new ForbiddenException('Identidad requerida');
    if (await this.identity.rutOf(actor.userId)) return;
    throw new ForbiddenException('Identidad requerida: su cuenta no tiene RUN registrado. Antes de administrar usuarios, roles o permisos regularice su identidad en Seguridad → «Mi identidad» (una sola vez, queda auditado) o pida a otro administrador que la registre.');
  }

  /** IDN-01: toda cuenta que recibe roles (privilegios administrativos) debe estar asociada a una persona identificada. */
  private async assertPrivilegedIdentified(target: { userId?: string; rut?: string | null; employeeId?: string | null }, roleIds: string[], heldRoleIds: string[] = []) {
    if (!roleIds.some((r) => !heldRoleIds.includes(r))) return;
    if (target.rut) return;
    const ids = await this.identity.resolve({ userId: target.userId ?? null, employeeId: target.employeeId ?? null });
    if (ids.ruts.size) return;
    throw new BadRequestException('Las cuentas con roles administrativos deben tener una identidad individual verificable: registre el RUN de la persona (o vincule su ficha de colaborador) antes de asignar roles');
  }

  /** IDN-01: estado de identidad de la propia cuenta (para la pantalla «Mi identidad»). */
  async myIdentity(actor: AuthenticatedUser) {
    const user = await this.prisma.user.findUnique({ where: { id: actor.userId }, select: { email: true, personRut: true, employeeId: true, role: true, userType: true } });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    const rut = await this.identity.rutOf(actor.userId);
    return { email: user.email, registrada: !!rut, rut, origen: user.personRut ? 'CUENTA' : rut ? 'FICHA' : null, requerida: true };
  }

  /**
   * IDN-01: regularización ÚNICA de la identidad de la propia cuenta (p. ej. el administrador inicial sin RUN).
   * No otorga ningún privilegio: solo agrega la restricción de identidad y el RUN queda inmutable. Si el RUN ya
   * figura en otras cuentas SIN privilegios (p. ej. la cuenta personal de colaborador de la misma persona), quedan
   * vinculadas como una sola persona (solo agrega restricciones de segregación). Si alguna de esas cuentas tiene
   * privilegios administrativos, la vinculación la debe registrar otro administrador.
   */
  async registerOwnIdentity(actor: AuthenticatedUser, input: { personRut?: string; declaracion?: boolean }) {
    if (!input?.declaracion) throw new BadRequestException('Debe declarar que el RUN corresponde a su persona (declaración jurada simple)');
    const user = await this.prisma.user.findUnique({ where: { id: actor.userId } });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    if (await this.identity.rutOf(user.id)) throw new ConflictException('Su cuenta ya tiene una identidad registrada; el RUN no se modifica');
    const c = checkRut(input.personRut ?? '');
    if (!c.valid) throw new BadRequestException(c.reason === 'DV' ? 'RUN con dígito verificador incorrecto' : 'RUN con formato inválido');
    const linked = await this.assertRutLinkable(c.normalized, user.id);
    return this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { personRut: c.normalized, updatedBy: actor.email } });
      await this.audit(tx, SECURITY_AUDIT.IDENTITY_REGISTERED, user, actor, { personRut: { antes: null, despues: c.normalized }, via: 'autodeclaracion', cuentasVinculadas: linked, nota: 'Regularización única; no otorga privilegios' });
      return { registrada: true, rut: c.normalized, cuentasVinculadas: linked };
    });
  }

  /**
   * Autodeclaración: el RUN puede coincidir con otras cuentas de la misma persona solo si NINGUNA tiene privilegios
   * administrativos (roles o rol legado ADMIN/RRHH). Devuelve las cuentas que quedan vinculadas.
   */
  async assertRutLinkable(rut: string, userId: string) {
    const owners = await this.prisma.user.findMany({ where: { id: { not: userId }, OR: [{ personRut: rut }, { employee: { rut } }] }, select: { email: true, role: true, _count: { select: { accessRoles: true } } } });
    const privileged = owners.filter((o) => o._count.accessRoles > 0 || o.role === 'ADMIN' || o.role === 'RRHH');
    if (privileged.length) throw new ConflictException(`El RUN ya está asociado a otra cuenta con privilegios administrativos (${privileged.map((o) => o.email).join(', ')}). La vinculación la registra otro administrador tras verificar la identidad.`);
    return owners.map((o) => o.email);
  }

  /**
   * SEG-CRIT: el alcance global de nómina (payroll.scope.global) es restringido: solo cuentas OPERADOR con
   * RUN registrado, y solo mediante el rol PAYROLL_GLOBAL_SCOPE (no se incrusta en otros roles).
   */
  private async assertGlobalScopeEligible(target: { personRut: string | null; userType: string | null }, roleIds: string[]) {
    if (!roleIds.length) return;
    const global = await this.prisma.accessRolePermission.count({ where: { roleId: { in: roleIds }, permission: { code: GLOBAL_SCOPE } } });
    if (global && (target.userType !== 'OPERADOR' || !target.personRut)) {
      throw new BadRequestException('El alcance global de nómina solo se otorga a cuentas de operador con RUN registrado');
    }
  }

  private async auditGlobal(tx: Tx, user: { id: string; email: string }, before: string[], after: string[], actor: AuthenticatedUser) {
    const had = before.includes(GLOBAL_ROLE), has = after.includes(GLOBAL_ROLE);
    if (had !== has) await this.audit(tx, has ? 'ALCANCE_GLOBAL_OTORGADO' : 'ALCANCE_GLOBAL_REVOCADO', user, actor, { rol: GLOBAL_ROLE, permiso: GLOBAL_SCOPE });
  }

  /** Asignar roles a la propia persona solo puede quitar (nunca agregar) privilegios. */
  private async assertNoSelfElevation(actor: AuthenticatedUser, user: { id: string; email: string; employeeId: string | null }, roleIds: string[]) {
    const held = (await this.prisma.userAccessRole.findMany({ where: { userId: user.id }, select: { roleId: true } })).map((r) => r.roleId);
    if (roleIds.every((r) => held.includes(r))) return;
    await this.assertNotOwnPrivileges(actor, { userId: user.id, email: user.email, employeeId: user.employeeId }, 'La asignación de roles');
  }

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
    return this.prisma.$queryRaw<Array<{ id:string; email:string; fullName:string|null; userType:string|null; legacyRole:string; isActive:boolean; employeeId:string|null; personRut:string|null; lockedUntil:Date|null; mfaEnabledAt:Date|null; failedCount:number|null; roles:string[]; legalEntityIds:string[]; createdAt:Date; createdBy:string|null; updatedBy:string|null; deactivatedAt:Date|null; deactivatedBy:string|null }>>`
      SELECT u.id,u.email,u."fullName",u."userType"::text AS "userType",u.role::text AS "legacyRole",u."isActive",u."employeeId",u."personRut",
             c."lockedUntil" AS "lockedUntil", c."mfaEnabledAt" AS "mfaEnabledAt", c."failedCount" AS "failedCount",
             u."createdAt",u."createdBy",u."updatedBy",u."deactivatedAt",u."deactivatedBy",
             COALESCE((SELECT array_agg(r.code ORDER BY r.code) FROM "UserAccessRole" ur JOIN "AccessRole" r ON r.id=ur."roleId" WHERE ur."userId"=u.id), ARRAY[]::varchar[]) AS roles,
             COALESCE((SELECT array_agg(s."legalEntityId" ORDER BY s."legalEntityId") FROM "UserLegalEntityScope" s WHERE s."userId"=u.id), ARRAY[]::text[]) AS "legalEntityIds"
      FROM "User" u LEFT JOIN "portal_credencial" c ON c."userId"=u.id ORDER BY u.email`;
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
    await this.assertActorIdentified(actor);
    const email = dto.email.trim().toLowerCase();
    this.assertPassword(dto.password, email);
    const legalEntityIds = await this.validLegalEntities(dto.legalEntityIds, true);
    const roles = await this.validRoles(dto.roles ?? []);
    const existing = await this.prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } }, select: { id: true, isActive: true } });
    if (existing) throw new ConflictException(existing.isActive
      ? 'Ya existe un usuario con ese identificador de acceso'
      : 'Ya existe un usuario inactivo con ese identificador de acceso: reactívelo en lugar de crear uno nuevo');
    if (dto.employeeId) await this.validEmployeeLink(dto.employeeId, legalEntityIds);
    const personRut = await this.personRutFor(dto.personRut, dto.employeeId, dto.userType, true);
    await this.assertNotOwnPrivileges(actor, { employeeId: dto.employeeId ?? null, rut: personRut }, 'La creación de cuentas');
    await this.assertPrivilegedIdentified({ rut: personRut, employeeId: dto.employeeId ?? null }, roles.map((r) => r.id));
    await this.assertGlobalScopeEligible({ personRut, userType: dto.userType }, roles.map((r) => r.id));
    if (dto.isActive ?? true) await this.incompat.assertCompatible({ employeeId: dto.employeeId ?? null, rut: personRut }, { roleCodes: roles.map((r) => r.code) });
    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);
    const isActive = dto.isActive ?? true;
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Rol legado EMPLOYEE: los permisos administrativos provienen SOLO de los roles RBAC asignados
        // (un RRHH/ADMIN legado concedería accesos implícitos, contrario al principio de mínimo privilegio).
        const user = await tx.user.create({ data: {
          email, passwordHash, role: 'EMPLOYEE', isActive, fullName: dto.fullName.trim(), userType: dto.userType, employeeId: dto.employeeId ?? null, personRut,
          createdBy: actor.email, updatedBy: actor.email,
          ...(isActive ? {} : { deactivatedAt: new Date(), deactivatedBy: actor.email }),
        } });
        for (const legalEntityId of legalEntityIds) await tx.userLegalEntityScope.create({ data: { userId: user.id, legalEntityId } });
        for (const role of roles) await tx.userAccessRole.create({ data: { userId: user.id, roleId: role.id } });
        await this.audit(tx, SECURITY_AUDIT.CREATED, user, actor, {
          fullName: user.fullName, userType: user.userType, isActive, legalEntityIds, legacyRole: 'EMPLOYEE', employeeId: user.employeeId, personRut,
        });
        if (roles.length) await this.audit(tx, SECURITY_AUDIT.ROLES, user, actor, { antes: [], despues: roles.map((r) => r.code).sort() });
        await this.auditGlobal(tx, user, [], roles.map((r) => r.code), actor);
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
    await this.assertActorIdentified(actor);
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    if (dto.newPassword !== undefined) this.assertPassword(dto.newPassword, user.email);
    const legalEntityIds = dto.legalEntityIds !== undefined ? await this.validLegalEntities(dto.legalEntityIds, false) : undefined;
    const roles = dto.roles !== undefined ? await this.validRoles(dto.roles) : undefined;
    if (roles && userId === actor.userId) await this.assertKeepsOwnManage(roles.map((r) => r.id), actor);
    const passwordHash = dto.newPassword !== undefined ? await bcrypt.hash(dto.newPassword, BCRYPT_ROUNDS) : undefined;
    if (dto.employeeId) await this.validEmployeeLink(dto.employeeId, legalEntityIds ?? (await this.prisma.userLegalEntityScope.findMany({ where: { userId }, select: { legalEntityId: true } })).map((s) => s.legalEntityId), userId);
    const scopeOrLink = legalEntityIds !== undefined || (dto.employeeId !== undefined && dto.employeeId !== user.employeeId) || (dto.userType !== undefined && dto.userType !== user.userType) || (dto.personRut !== undefined && dto.personRut !== user.personRut);
    if (scopeOrLink) await this.assertNotOwnPrivileges(actor, { userId, email: user.email, employeeId: user.employeeId }, 'Los cambios de empresas, vínculo o identidad');
    if (roles) await this.assertNoSelfElevation(actor, user, roles.map((r) => r.id));
    if (roles) await this.assertGlobalScopeEligible({ personRut: user.personRut, userType: dto.userType ?? user.userType }, roles.map((r) => r.id));
    if (dto.personRut && user.personRut && dto.personRut !== user.personRut) throw new BadRequestException('La identidad (RUN) de una cuenta no se modifica; cree otra cuenta');
    const nextEmployee = dto.employeeId !== undefined ? dto.employeeId : user.employeeId;
    if (user.isActive && (roles || dto.employeeId !== undefined || dto.personRut !== undefined)) {
      const currentCodes = roles ? roles.map((r) => r.code) : (await this.prisma.userAccessRole.findMany({ where: { userId }, select: { role: { select: { code: true } } } })).map((r) => r.role.code);
      await this.incompat.assertCompatible({ userId, email: user.email, employeeId: nextEmployee, rut: dto.personRut ?? user.personRut }, { userId, roleCodes: currentCodes, legacyAdmin: user.role === 'ADMIN' });
    }
    const nextType = dto.userType ?? user.userType;
    const personRut = user.personRut ?? await this.personRutFor(dto.personRut, nextEmployee, nextType, nextType === 'OPERADOR' && (dto.personRut !== undefined || dto.userType !== undefined));
    if (roles) await this.assertPrivilegedIdentified({ userId, rut: personRut, employeeId: nextEmployee }, roles.map((r) => r.id), (await this.prisma.userAccessRole.findMany({ where: { userId }, select: { roleId: true } })).map((r) => r.roleId));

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
      if (personRut && personRut !== user.personRut) { data.personRut = personRut; changes.personRut = { antes: user.personRut, despues: personRut }; }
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
    await this.assertActorIdentified(actor);
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    if (user.isActive === dto.isActive) throw new BadRequestException(dto.isActive ? 'El usuario ya está activo' : 'El usuario ya está inactivo');
    if (!dto.isActive && userId === actor.userId) throw new ForbiddenException('No puede desactivar su propia cuenta');
    if (dto.isActive) {
      await this.assertNotOwnPrivileges(actor, { userId, email: user.email, employeeId: user.employeeId }, 'La reactivación de cuentas');
      const codes = (await this.prisma.userAccessRole.findMany({ where: { userId }, select: { role: { select: { code: true } } } })).map((r) => r.role.code);
      await this.incompat.assertCompatible({ userId, email: user.email, employeeId: user.employeeId }, { userId, roleCodes: codes, legacyAdmin: user.role === 'ADMIN' });
    }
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
  /**
   * AUT-01: alta de roles desde Seguridad → Roles y perfiles (sin intervención técnica). El rol nace SIN permisos
   * (no se concede nada automáticamente); sus permisos se asignan después con la regla de segregación de funciones.
   */
  async createRole(dto: CreateRoleDto, actor: AuthenticatedUser) {
    await this.assertActorIdentified(actor);
    const code = dto.code.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{2,79}$/.test(code)) throw new BadRequestException('Código de rol inválido: use mayúsculas, números y guion bajo (p. ej. MAESTROS_OPERADOR), comenzando con una letra');
    const exists = await this.prisma.accessRole.findUnique({ where: { code }, select: { id: true } });
    if (exists) throw new ConflictException(`Ya existe un rol con el código ${code}`);
    return this.prisma.$transaction(async (tx) => {
      const role = await tx.accessRole.create({ data: { code, name: dto.name.trim(), description: dto.description?.trim() || null } });
      await tx.securityAuditLog.create({ data: { action: SECURITY_AUDIT.ROLE_CREATED, performedById: actor.userId, performedBy: actor.email, detail: { rol: code, nombre: role.name, descripcion: role.description, permisos: [] } } });
      return { ...role, permissions: [] as string[] };
    });
  }

  /** AUT-01: cambio de denominación o descripción de un rol (el código es inmutable). */
  async updateRole(roleId: string, dto: UpdateRoleDto, actor: AuthenticatedUser) {
    await this.assertActorIdentified(actor);
    const role = await this.prisma.accessRole.findUnique({ where: { id: roleId } });
    if (!role) throw new NotFoundException('Rol no encontrado');
    const data: { name?: string; description?: string | null } = {};
    if (dto.name !== undefined && dto.name.trim() !== role.name) data.name = dto.name.trim();
    if (dto.description !== undefined && (dto.description?.trim() || null) !== role.description) data.description = dto.description?.trim() || null;
    if (!Object.keys(data).length) return role;
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.accessRole.update({ where: { id: roleId }, data });
      await tx.securityAuditLog.create({ data: { action: SECURITY_AUDIT.ROLE_UPDATED, performedById: actor.userId, performedBy: actor.email, detail: { rol: role.code, antes: { nombre: role.name, descripcion: role.description }, despues: { nombre: updated.name, descripcion: updated.description } } } });
      return updated;
    });
  }

  /** AUT-01: bitácora de cambios de un rol (alta, denominación y permisos), para Roles y perfiles. */
  async roleAudit(roleId: string) {
    const role = await this.prisma.accessRole.findUnique({ where: { id: roleId }, select: { code: true } });
    if (!role) throw new NotFoundException('Rol no encontrado');
    return this.prisma.$queryRaw<Array<{ id: string; action: string; performedBy: string | null; createdAt: Date; detail: unknown }>>`
      SELECT id, action, "performedBy", "createdAt", detail FROM "SecurityAuditLog"
      WHERE action IN ('ROL_CREADO','ROL_MODIFICADO','PERMISOS_DE_ROL_MODIFICADOS') AND detail->>'rol' = ${role.code}
      ORDER BY "createdAt" DESC LIMIT 200`;
  }

  async setRolePermissions(roleId: string, permissionCodes: string[], actor?: AuthenticatedUser) {
    if (!Array.isArray(permissionCodes)) throw new BadRequestException('permissions debe ser un arreglo');
    if (actor) await this.assertActorIdentified(actor);
    const role = await this.prisma.$queryRaw<Array<{ id: string; code: string; isActive: boolean }>>`
      SELECT id,code,"isActive" FROM "AccessRole" WHERE id=${roleId}`;
    if (!role.length) throw new NotFoundException('Rol no encontrado');
    if (!role[0].isActive) throw new BadRequestException('No se puede modificar un rol inactivo');
    const uniqueCodes = [...new Set(permissionCodes)];
    const permissions = uniqueCodes.length ? await this.prisma.$queryRaw<Array<{id:string;code:string}>>`
      SELECT id,code FROM "AccessPermission" WHERE code = ANY(${uniqueCodes}::text[])` : [];
    if (permissions.length !== uniqueCodes.length) throw new BadRequestException('Uno o más permisos no existen');
    if (uniqueCodes.includes(GLOBAL_SCOPE) && role[0].code !== GLOBAL_ROLE) throw new BadRequestException(`El permiso ${GLOBAL_SCOPE} solo se otorga mediante el rol ${GLOBAL_ROLE}`);
    if (actor) {
      const current = await this.prisma.$queryRaw<Array<{ code: string }>>`SELECT p.code FROM "AccessRolePermission" rp JOIN "AccessPermission" p ON p.id=rp."permissionId" WHERE rp."roleId"=${roleId}`;
      if (permissions.some((p) => !current.some((c) => c.code === p.code))) {
        const me = await this.identity.resolve({ userId: actor.userId, email: actor.email, employeeId: actor.employeeId });
        const holders = await this.prisma.userAccessRole.count({ where: { roleId, userId: { in: [...me.userIds] } } });
        if (holders) throw new ForbiddenException('Segregación de funciones: no puede ampliar los permisos de un rol que usted posee; debe hacerlo otro administrador');
      }
    }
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
    await this.assertActorIdentified(actor);
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    const roles = await this.validRoles(roleCodes);
    await this.assertPrivilegedIdentified({ userId, rut: user.personRut, employeeId: user.employeeId }, roles.map((r) => r.id), (await this.prisma.userAccessRole.findMany({ where: { userId }, select: { roleId: true } })).map((r) => r.roleId));
    if (userId === actor.userId) await this.assertKeepsOwnManage(roles.map((r) => r.id), actor);
    await this.assertNoSelfElevation(actor, user, roles.map((r) => r.id));
    await this.assertGlobalScopeEligible(user, roles.map((r) => r.id));
    if (user.isActive) await this.incompat.assertCompatible({ userId, email: user.email, employeeId: user.employeeId }, { userId, roleCodes: roles.map((r) => r.code), legacyAdmin: user.role === 'ADMIN' });
    await this.prisma.$transaction((tx) => this.replaceRoles(tx, user, roles, actor));
    return { userId, roles: roles.map(r => r.code) };
  }

  // ── Acceso: desbloqueo y restablecimiento del segundo factor (por OTRO administrador) ─────
  async unlock(userId: string, reason: string, actor: AuthenticatedUser) {
    await this.assertActorIdentified(actor);
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    if ((reason ?? '').trim().length < 5) throw new BadRequestException('Indique un motivo (mínimo 5 caracteres)');
    await this.assertNotOwnPrivileges(actor, { userId, email: user.email, employeeId: user.employeeId }, 'El desbloqueo de cuentas');
    return this.prisma.$transaction(async (tx) => {
      await tx.portalCredential.upsert({ where: { userId }, update: { failedCount: 0, lockedUntil: null, updatedAt: new Date() }, create: { userId } });
      await this.audit(tx, 'CUENTA_DESBLOQUEADA', user, actor, { motivo: reason.trim() });
      return this.userView(tx, userId);
    });
  }

  /** Retira el segundo factor: en su próximo ingreso la persona debe enrolarlo de nuevo (verificando su identidad). */
  async resetMfa(userId: string, reason: string, actor: AuthenticatedUser) {
    await this.assertActorIdentified(actor);
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    if ((reason ?? '').trim().length < 10) throw new BadRequestException('Indique el motivo y cómo verificó la identidad (mínimo 10 caracteres)');
    await this.assertNotOwnPrivileges(actor, { userId, email: user.email, employeeId: user.employeeId }, 'El restablecimiento del segundo factor');
    return this.prisma.$transaction(async (tx) => {
      await tx.portalCredential.upsert({ where: { userId }, update: { mfaSecretEnc: null, mfaPendingSecretEnc: null, mfaEnabledAt: null, mfaLastStep: null, failedCount: 0, lockedUntil: null, updatedAt: new Date() }, create: { userId } });
      await tx.portalSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'MFA_RESTABLECIDO' } });
      await tx.mfaRecoveryCode.updateMany({ where: { userId, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit(tx, 'MFA_RESTABLECIDO', user, actor, { motivo: reason.trim() });
      return this.userView(tx, userId);
    });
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
    await this.auditGlobal(tx, user, before, after, actor);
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
      id: u.id, email: u.email, fullName: u.fullName, userType: u.userType, legacyRole: u.role, isActive: u.isActive, employeeId: u.employeeId, personRut: u.personRut,
      createdAt: u.createdAt, createdBy: u.createdBy, updatedBy: u.updatedBy, deactivatedAt: u.deactivatedAt, deactivatedBy: u.deactivatedBy,
      roles: u.accessRoles.map((r) => r.role.code).sort(), legalEntityIds: u.legalEntityScopes.map((s) => s.legalEntityId).sort(),
    };
  }
}
