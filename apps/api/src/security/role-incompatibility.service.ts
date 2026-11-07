import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { IdentityService } from '../common/identity/identity.service.js';

/** El rol ADMIN legado equivale, para la segregación de funciones, a administrar la seguridad. */
export const LEGACY_ADMIN_AS = 'SYSTEM_ADMIN';

export interface IncompatibilityRule { id: string; roleA: string; roleB: string; reason: string }

/** Pares incumplidos por un conjunto de roles (función pura). */
export function violations(roleCodes: Iterable<string>, rules: IncompatibilityRule[]) {
  const held = new Set(roleCodes);
  return rules.filter((r) => held.has(r.roleA) && held.has(r.roleB));
}

/**
 * SEG-CIERRE: matriz configurable de roles incompatibles. Se evalúa por PERSONA (RUN): la unión
 * de los roles de todas sus cuentas activas (más la cuenta que se está creando o modificando).
 */
@Injectable()
export class RoleIncompatibilityService {
  constructor(private readonly prisma: PrismaService, private readonly identity: IdentityService) {}

  async rules(activeOnly = true): Promise<Array<IncompatibilityRule & { active: boolean; createdBy: string; createdAt: Date; updatedBy: string | null; updatedAt: Date }>> {
    const rows = await this.prisma.roleIncompatibility.findMany({ where: activeOnly ? { active: true } : {}, orderBy: { createdAt: 'asc' } });
    const roles = await this.prisma.accessRole.findMany({ where: { id: { in: rows.flatMap((r) => [r.roleAId, r.roleBId]) } }, select: { id: true, code: true } });
    const code = (id: string) => roles.find((r) => r.id === id)?.code ?? id;
    return rows.map((r) => ({ id: r.id, roleA: code(r.roleAId), roleB: code(r.roleBId), reason: r.reason, active: r.active, createdBy: r.createdBy, createdAt: r.createdAt, updatedBy: r.updatedBy, updatedAt: r.updatedAt }));
  }

  /** Roles efectivos de la persona, reemplazando los de `override.userId` por `override.roleCodes`. */
  async personRoles(person: { userId?: string; email?: string; employeeId?: string | null; rut?: string | null }, override?: { userId?: string; roleCodes: string[]; legacyAdmin?: boolean }) {
    const me = await this.identity.resolve(person);
    const ids = [...me.userIds].filter((id) => id !== override?.userId);
    const users = await this.prisma.user.findMany({ where: { id: { in: ids }, isActive: true }, select: { role: true, accessRoles: { select: { role: { select: { code: true, isActive: true } } } } } });
    const codes = new Set<string>();
    for (const u of users) {
      if (u.role === 'ADMIN') codes.add(LEGACY_ADMIN_AS);
      for (const r of u.accessRoles) if (r.role.isActive) codes.add(r.role.code);
    }
    for (const c of override?.roleCodes ?? []) codes.add(c);
    if (override?.legacyAdmin) codes.add(LEGACY_ADMIN_AS);
    return codes;
  }

  async assertCompatible(person: Parameters<RoleIncompatibilityService['personRoles']>[0], override?: Parameters<RoleIncompatibilityService['personRoles']>[1]) {
    const found = violations(await this.personRoles(person, override), await this.rules());
    if (found.length) {
      throw new ConflictException(`Roles incompatibles para la misma persona (considerando todas sus cuentas): ${found.map((v) => `${v.roleA} + ${v.roleB} (${v.reason})`).join('; ')}`);
    }
  }

  /** Personas que hoy incumplen la matriz (p. ej., tras crear una regla nueva). */
  async conflicts() {
    const rules = await this.rules();
    const users = await this.prisma.user.findMany({ where: { isActive: true }, select: { id: true, email: true, personRut: true, employeeId: true } });
    const seen = new Set<string>();
    const out: Array<{ person: string; accounts: string[]; pairs: Array<{ roleA: string; roleB: string; reason: string }> }> = [];
    for (const u of users) {
      if (seen.has(u.id)) continue;
      const me = await this.identity.resolve({ userId: u.id });
      me.userIds.forEach((id) => seen.add(id));
      const found = violations(await this.personRoles({ userId: u.id }), rules);
      if (found.length) out.push({ person: u.personRut ?? u.email, accounts: users.filter((x) => me.userIds.has(x.id)).map((x) => x.email), pairs: found.map(({ roleA, roleB, reason }) => ({ roleA, roleB, reason })) });
    }
    return out;
  }

  async create(dto: { roleA: string; roleB: string; reason: string }, actor: AuthenticatedUser) {
    if (dto.roleA === dto.roleB) throw new BadRequestException('Un rol no es incompatible consigo mismo');
    if ((dto.reason ?? '').trim().length < 10) throw new BadRequestException('Indique el fundamento de la incompatibilidad (mínimo 10 caracteres)');
    const roles = await this.prisma.accessRole.findMany({ where: { code: { in: [dto.roleA, dto.roleB] } } });
    if (roles.length !== 2) throw new BadRequestException('Uno o ambos roles no existen');
    const [a, b] = [roles.find((r) => r.code === dto.roleA)!, roles.find((r) => r.code === dto.roleB)!];
    const existing = await this.prisma.roleIncompatibility.findFirst({ where: { OR: [{ roleAId: a.id, roleBId: b.id }, { roleAId: b.id, roleBId: a.id }] } });
    if (existing) throw new ConflictException(existing.active ? 'La incompatibilidad ya existe' : 'La incompatibilidad existe desactivada: reactívela');
    const rule = await this.prisma.$transaction(async (tx) => {
      const r = await tx.roleIncompatibility.create({ data: { roleAId: a.id, roleBId: b.id, reason: dto.reason.trim(), createdBy: actor.email } });
      await tx.securityAuditLog.create({ data: { action: 'INCOMPATIBILIDAD_CREADA', performedById: actor.userId, performedBy: actor.email, detail: { roleA: a.code, roleB: b.code, motivo: dto.reason.trim() } } });
      return r;
    });
    return { id: rule.id, conflicts: await this.conflicts() };
  }

  async setActive(id: string, active: boolean, reason: string, actor: AuthenticatedUser) {
    if ((reason ?? '').trim().length < 10) throw new BadRequestException('Indique el motivo (mínimo 10 caracteres)');
    const r = await this.prisma.roleIncompatibility.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('Incompatibilidad no encontrada');
    if (r.active === active) throw new BadRequestException(active ? 'Ya está activa' : 'Ya está desactivada');
    await this.prisma.$transaction(async (tx) => {
      await tx.roleIncompatibility.update({ where: { id }, data: { active, updatedBy: actor.email, updatedAt: new Date() } });
      await tx.securityAuditLog.create({ data: { action: active ? 'INCOMPATIBILIDAD_ACTIVADA' : 'INCOMPATIBILIDAD_DESACTIVADA', performedById: actor.userId, performedBy: actor.email, detail: { regla: id, motivo: reason.trim() } } });
    });
    return { id, active, conflicts: await this.conflicts() };
  }
}
