import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { IdentityService, sameIdentity, type Identity } from '../common/identity/identity.service.js';
import { GLOBAL_SCOPE } from '../common/security/employer-scope.js';
import { IdentityVerificationService } from './identity-verification.service.js';
import { RoleIncompatibilityService } from './role-incompatibility.service.js';

type Tx = Prisma.TransactionClient;
const GLOBAL_ROLE = 'PAYROLL_GLOBAL_SCOPE';
/** Nunca por esta vía: permisos de Seguridad (administrar cuentas, roles, identidades) ni el alcance global. */
const excludedPermission = (code: string, module: string) => module === 'SECURITY' || code.startsWith('security.') || code === GLOBAL_SCOPE;

/**
 * IDN-02 — Autorización excepcional DOBLE.
 *
 * La cadena de verificación de IDN-01 impide que una persona sea elevada por quienes ella verificó (directa o
 * indirectamente). Como toda la organización desciende del administrador inicial, ese bloqueo era permanente para él
 * y para los roles que posee. Esta vía, y solo cuando la vía normal está bloqueada por esa cadena, permite:
 *   - ROLES_USUARIO: asignar roles (sin Seguridad ni alcance global) a la persona bloqueada.
 *   - PERMISOS_ROL : ampliar un rol que posee la persona bloqueada (sin permisos de Seguridad ni alcance global).
 * Requiere DOS personas verificadas e independientes entre sí: una solicita (con motivo) y otra aprueba. Ninguna puede
 * ser beneficiaria, y quien aprueba no puede haber verificado al solicitante ni haber sido verificado por él (directa o
 * indirectamente), de modo que una cuenta alternativa del beneficiario o del solicitante no basta. Todo queda en la
 * bitácora inalterable y en la tabla seg_autorizacion_excepcional (inalterable una vez resuelta).
 */
@Injectable()
export class ExceptionalAuthorizationService {
  constructor(private readonly prisma: PrismaService, private readonly identity: IdentityService, private readonly idv: IdentityVerificationService, private readonly incompat: RoleIncompatibilityService) {}

  private me(actor: AuthenticatedUser) { return this.identity.resolve({ userId: actor.userId, email: actor.email, employeeId: actor.employeeId }); }
  private async inChain(ancestors: Identity[], who: Identity) { return ancestors.some((a) => sameIdentity(a, who)); }
  private async holders(roleId: string) {
    const rows = await this.prisma.userAccessRole.findMany({ where: { roleId, user: { isActive: true } }, select: { userId: true } });
    return Promise.all(rows.map((r) => this.identity.resolve({ userId: r.userId })));
  }

  // ── Solicitudes ───────────────────────────────────────────────────────────────────────────
  async requestRoles(actor: AuthenticatedUser, userId: string, input: { roles?: string[]; motivo?: string }) {
    await this.idv.assertActorVerified(actor);
    const target = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!target || !target.isActive) throw new NotFoundException('Usuario no encontrado o inactivo');
    await this.identity.assertNotSelf({ userId: actor.userId, email: actor.email, employeeId: actor.employeeId }, { userId: target.id, email: target.email, employeeId: target.employeeId }, 'nadie solicita privilegios para su propia persona');
    const motivo = this.reason(input.motivo, 'motivo');
    const codes = [...new Set((input.roles ?? []).map(String))];
    if (!codes.length) throw new BadRequestException('Indique los roles');
    const roles = await this.prisma.accessRole.findMany({ where: { code: { in: codes }, isActive: true }, include: { permissions: { include: { permission: { select: { code: true, module: true } } } } } });
    if (roles.length !== codes.length) throw new BadRequestException('Uno o más roles no existen o están inactivos');
    const bad = roles.filter((r) => r.code === GLOBAL_ROLE || r.permissions.some((p) => excludedPermission(p.permission.code, p.permission.module)));
    if (bad.length) throw new BadRequestException(`La autorización excepcional no otorga roles de Seguridad ni de alcance global (${bad.map((r) => r.code).join(', ')})`);
    const held = (await this.prisma.userAccessRole.findMany({ where: { userId }, select: { roleId: true } })).map((r) => r.roleId);
    const added = roles.filter((r) => !held.includes(r.id));
    if (!added.length) throw new BadRequestException('La persona ya tiene esos roles');
    const ancestors = await this.idv.ancestry(actor.userId);
    if (!(await this.inChain(ancestors, await this.identity.resolve({ userId: target.id })))) {
      throw new BadRequestException('No corresponde: la asignación normal no está bloqueada por la cadena de verificación. Use «Modificar» en Usuarios.');
    }
    await this.idv.assertPrivilegedTarget({ userId: target.id }, added.map((r) => r.id), held);
    return this.create(actor, { tipo: 'ROLES_USUARIO', userId: target.id, codigos: added.map((r) => r.code), motivo }, target);
  }

  async requestPermissions(actor: AuthenticatedUser, roleId: string, input: { permisos?: string[]; motivo?: string }) {
    await this.idv.assertActorVerified(actor);
    const role = await this.prisma.accessRole.findUnique({ where: { id: roleId }, include: { permissions: { include: { permission: { select: { code: true } } } } } });
    if (!role || !role.isActive) throw new NotFoundException('Rol no encontrado o inactivo');
    const motivo = this.reason(input.motivo, 'motivo');
    const codes = [...new Set((input.permisos ?? []).map(String))];
    if (!codes.length) throw new BadRequestException('Indique los permisos');
    const perms = await this.prisma.accessPermission.findMany({ where: { code: { in: codes } }, select: { code: true, module: true } });
    if (perms.length !== codes.length) throw new BadRequestException('Uno o más permisos no existen');
    const bad = perms.filter((p) => excludedPermission(p.code, p.module));
    if (bad.length) throw new BadRequestException(`La autorización excepcional no otorga permisos de Seguridad ni de alcance global (${bad.map((p) => p.code).join(', ')})`);
    const current = role.permissions.map((p) => p.permission.code);
    const added = codes.filter((c) => !current.includes(c));
    if (!added.length) throw new BadRequestException('El rol ya tiene esos permisos');
    const me = await this.me(actor);
    const holders = await this.holders(roleId);
    if (holders.some((h) => sameIdentity(h, me))) throw new ForbiddenException('Segregación de funciones: no puede ampliar un rol que usted posee');
    const ancestors = await this.idv.ancestry(actor.userId);
    if (!holders.some((h) => ancestors.some((a) => sameIdentity(a, h)))) {
      throw new BadRequestException('No corresponde: la ampliación normal no está bloqueada por la cadena de verificación. Use «Administrar» en Roles y perfiles.');
    }
    return this.create(actor, { tipo: 'PERMISOS_ROL', roleId, codigos: added, motivo }, null, role.code);
  }

  private async create(actor: AuthenticatedUser, data: { tipo: string; userId?: string; roleId?: string; codigos: string[]; motivo: string }, target: { id: string; email: string } | null, roleCode?: string) {
    const pending = await this.prisma.segAutorizacionExcepcional.count({ where: { estado: 'PENDIENTE', ...(data.userId ? { userId: data.userId } : { roleId: data.roleId }) } });
    if (pending) throw new ConflictException('Ya existe una autorización excepcional pendiente para este destino: resuélvala primero');
    return this.prisma.$transaction(async (tx) => {
      const s = await tx.segAutorizacionExcepcional.create({ data: { ...data, solicitadoPor: actor.email, solicitadoPorId: actor.userId } });
      await this.audit(tx, 'AUTORIZACION_EXCEPCIONAL_SOLICITADA', target, actor, { solicitud: s.id, tipo: s.tipo, rol: roleCode ?? null, codigos: s.codigos, motivo: s.motivo });
      return s;
    });
  }

  // ── Resolución ────────────────────────────────────────────────────────────────────────────
  async approve(actor: AuthenticatedUser, id: string, input: { comentario?: string }) {
    await this.idv.assertActorVerified(actor);
    const s = await this.prisma.segAutorizacionExcepcional.findUnique({ where: { id } });
    if (!s) throw new NotFoundException('Autorización no encontrada');
    if (s.estado !== 'PENDIENTE') throw new ConflictException('La autorización ya fue resuelta');
    const me = await this.me(actor);
    const requester = await this.identity.resolve({ userId: s.solicitadoPorId, email: s.solicitadoPor });
    if (sameIdentity(me, requester)) throw new ForbiddenException('Segregación de funciones: quien solicita no aprueba; debe hacerlo otro administrador');
    // Independencia: ni el aprobador verificó (directa o indirectamente) al solicitante, ni al revés.
    const [myChain, reqChain] = await Promise.all([this.idv.ancestry(actor.userId), this.idv.ancestry(s.solicitadoPorId)]);
    if (myChain.some((a) => sameIdentity(a, requester)) || reqChain.some((a) => sameIdentity(a, me))) {
      throw new ForbiddenException('Independencia insuficiente: el aprobador no puede haber verificado al solicitante ni haber sido verificado por él (directa o indirectamente)');
    }
    if (s.tipo === 'ROLES_USUARIO') {
      const target = await this.prisma.user.findUniqueOrThrow({ where: { id: s.userId! } });
      if (sameIdentity(me, await this.identity.resolve({ userId: target.id }))) throw new ForbiddenException('Segregación de funciones: la persona beneficiaria no aprueba');
    } else {
      if ((await this.holders(s.roleId!)).some((h) => sameIdentity(h, me))) throw new ForbiddenException('Segregación de funciones: quien posee el rol no aprueba su ampliación');
    }
    const comentario = this.reason(input.comentario, 'comentario de la aprobación', 10);
    return s.tipo === 'ROLES_USUARIO' ? this.applyRoles(actor, s, comentario) : this.applyPermissions(actor, s, comentario);
  }

  private async applyRoles(actor: AuthenticatedUser, s: { id: string; userId: string | null; codigos: string[]; solicitadoPor: string }, comentario: string) {
    const target = await this.prisma.user.findUniqueOrThrow({ where: { id: s.userId! } });
    const roles = await this.prisma.accessRole.findMany({ where: { code: { in: s.codigos }, isActive: true }, include: { permissions: { include: { permission: { select: { code: true, module: true } } } } } });
    if (roles.length !== s.codigos.length) throw new ConflictException('Algún rol solicitado ya no existe o está inactivo: rechace la solicitud');
    if (roles.some((r) => r.code === GLOBAL_ROLE || r.permissions.some((p) => excludedPermission(p.permission.code, p.permission.module)))) {
      throw new ConflictException('Algún rol solicitado administra hoy Seguridad o el alcance global: rechace la solicitud');
    }
    const before = (await this.prisma.userAccessRole.findMany({ where: { userId: target.id }, select: { role: { select: { code: true } } } })).map((r) => r.role.code);
    const after = [...new Set([...before, ...s.codigos])].sort();
    await this.idv.assertPrivilegedTarget({ userId: target.id }, roles.map((r) => r.id));
    if (target.isActive) await this.incompat.assertCompatible({ userId: target.id, email: target.email, employeeId: target.employeeId }, { userId: target.id, roleCodes: after, legacyAdmin: target.role === 'ADMIN' });
    return this.prisma.$transaction(async (tx) => {
      const r = await this.resolve(tx, actor, s.id, 'APROBADA', comentario);
      for (const role of roles) await tx.userAccessRole.upsert({ where: { userId_roleId: { userId: target.id, roleId: role.id } }, update: {}, create: { userId: target.id, roleId: role.id } });
      await this.audit(tx, 'ROLES_ASIGNADOS', target, actor, { antes: before.sort(), despues: after, autorizacionExcepcional: s.id, solicitadoPor: s.solicitadoPor });
      await this.audit(tx, 'AUTORIZACION_EXCEPCIONAL_APROBADA', target, actor, { solicitud: s.id, tipo: 'ROLES_USUARIO', codigos: s.codigos, solicitadoPor: s.solicitadoPor, comentario });
      return r;
    });
  }

  private async applyPermissions(actor: AuthenticatedUser, s: { id: string; roleId: string | null; codigos: string[]; solicitadoPor: string }, comentario: string) {
    const role = await this.prisma.accessRole.findUniqueOrThrow({ where: { id: s.roleId! }, include: { permissions: { include: { permission: { select: { code: true } } } } } });
    const perms = await this.prisma.accessPermission.findMany({ where: { code: { in: s.codigos } }, select: { id: true, code: true, module: true } });
    if (perms.length !== s.codigos.length || perms.some((p) => excludedPermission(p.code, p.module))) throw new ConflictException('Algún permiso solicitado ya no es admisible: rechace la solicitud');
    const before = role.permissions.map((p) => p.permission.code).sort();
    return this.prisma.$transaction(async (tx) => {
      const r = await this.resolve(tx, actor, s.id, 'APROBADA', comentario);
      for (const p of perms) await tx.accessRolePermission.upsert({ where: { roleId_permissionId: { roleId: role.id, permissionId: p.id } }, update: {}, create: { roleId: role.id, permissionId: p.id } });
      await tx.securityAuditLog.create({ data: { action: 'PERMISOS_DE_ROL_MODIFICADOS', performedById: actor.userId, performedBy: actor.email, detail: { rol: role.code, antes: before, despues: [...new Set([...before, ...s.codigos])].sort(), autorizacionExcepcional: s.id, solicitadoPor: s.solicitadoPor } } });
      await this.audit(tx, 'AUTORIZACION_EXCEPCIONAL_APROBADA', null, actor, { solicitud: s.id, tipo: 'PERMISOS_ROL', rol: role.code, codigos: s.codigos, solicitadoPor: s.solicitadoPor, comentario });
      return r;
    });
  }

  async reject(actor: AuthenticatedUser, id: string, input: { motivo?: string }) {
    await this.idv.assertActorVerified(actor);
    const s = await this.prisma.segAutorizacionExcepcional.findUnique({ where: { id } });
    if (!s) throw new NotFoundException('Autorización no encontrada');
    if (s.estado !== 'PENDIENTE') throw new ConflictException('La autorización ya fue resuelta');
    const me = await this.me(actor);
    if (s.userId && sameIdentity(me, await this.identity.resolve({ userId: s.userId }))) throw new ForbiddenException('Segregación de funciones: la persona beneficiaria no resuelve la solicitud');
    const motivo = this.reason(input.motivo, 'motivo del rechazo', 10);
    return this.prisma.$transaction(async (tx) => {
      const r = await this.resolve(tx, actor, s.id, 'RECHAZADA', motivo);
      const target = s.userId ? await tx.user.findUnique({ where: { id: s.userId }, select: { id: true, email: true } }) : null;
      await this.audit(tx, 'AUTORIZACION_EXCEPCIONAL_RECHAZADA', target, actor, { solicitud: s.id, tipo: s.tipo, codigos: s.codigos, motivo });
      return r;
    });
  }

  async list(estado?: string) {
    const rows = await this.prisma.segAutorizacionExcepcional.findMany({ where: estado ? { estado } : {}, orderBy: { solicitadoEn: 'desc' }, take: 200 });
    const users = await this.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId).filter((x): x is string => !!x) } }, select: { id: true, email: true } });
    const roles = await this.prisma.accessRole.findMany({ where: { id: { in: rows.map((r) => r.roleId).filter((x): x is string => !!x) } }, select: { id: true, code: true } });
    return rows.map((r) => ({ ...r, destino: r.userId ? users.find((u) => u.id === r.userId)?.email ?? r.userId : roles.find((x) => x.id === r.roleId)?.code ?? r.roleId }));
  }

  // ── Auxiliares ───────────────────────────────────────────────────────────────────────────
  private reason(v: string | undefined, what: string, min = 15) {
    const t = (v ?? '').trim();
    if (t.length < min) throw new BadRequestException(`Indique el ${what} (mínimo ${min} caracteres)`);
    return t.slice(0, 1000);
  }
  private resolve(tx: Tx, actor: AuthenticatedUser, id: string, estado: 'APROBADA' | 'RECHAZADA', resolucion: string) {
    return tx.segAutorizacionExcepcional.update({ where: { id }, data: { estado, resueltoPor: actor.email, resueltoPorId: actor.userId, resueltoEn: new Date(), resolucion } });
  }
  private audit(tx: Tx, action: string, target: { id: string; email: string } | null, actor: AuthenticatedUser, detail: Record<string, unknown>) {
    return tx.securityAuditLog.create({ data: { action, targetUserId: target?.id ?? null, targetEmail: target?.email ?? null, performedById: actor.userId, performedBy: actor.email, detail: detail as Prisma.InputJsonValue } });
  }
}
