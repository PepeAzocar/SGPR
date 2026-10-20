import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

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
    return this.prisma.$queryRaw<Array<{ id:string; email:string; legacyRole:string; isActive:boolean; employeeId:string|null; roles:string[] }>>`
      SELECT u.id,u.email,u.role::text AS "legacyRole",u."isActive",u."employeeId",
             COALESCE(array_agg(r.code ORDER BY r.code) FILTER (WHERE r.code IS NOT NULL), ARRAY[]::varchar[]) AS roles
      FROM "User" u LEFT JOIN "UserAccessRole" ur ON ur."userId"=u.id LEFT JOIN "AccessRole" r ON r.id=ur."roleId"
      GROUP BY u.id ORDER BY u.email`;
  }

  async setRolePermissions(roleId: string, permissionCodes: string[]) {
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
      await tx.$executeRaw`DELETE FROM "AccessRolePermission" WHERE "roleId"=${roleId}`;
      for (const permission of permissions) {
        await tx.$executeRaw`INSERT INTO "AccessRolePermission" ("roleId","permissionId") VALUES (${roleId},${permission.id})`;
      }
    });
    return { roleId, permissions: permissions.map((p) => p.code).sort() };
  }

  async setUserRoles(userId: string, roleCodes: string[]) {
    if (!Array.isArray(roleCodes)) throw new BadRequestException('roles debe ser un arreglo');
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    const roles = roleCodes.length ? await this.prisma.$queryRaw<Array<{id:string;code:string}>>`
      SELECT id,code FROM "AccessRole" WHERE code = ANY(${roleCodes}::text[]) AND "isActive"=true` : [];
    if (roles.length !== new Set(roleCodes).size) throw new BadRequestException('Uno o más roles no existen o están inactivos');
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`DELETE FROM "UserAccessRole" WHERE "userId"=${userId}`;
      for (const role of roles) await tx.$executeRaw`INSERT INTO "UserAccessRole" ("userId","roleId") VALUES (${userId},${role.id})`;
    });
    return { userId, roles: roles.map(r => r.code) };
  }
}
