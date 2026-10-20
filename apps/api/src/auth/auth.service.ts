import { Injectable, UnauthorizedException, ConflictException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service.js';
import { LoginDto } from './dto/login.dto.js';
import { RegisterDto } from './dto/register.dto.js';

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwt: JwtService,
  ) {}

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (!user || !user.isActive) {
      throw new UnauthorizedException('Credenciales inválidas');
    }

    const passwordMatches = await bcrypt.compare(dto.password, user.passwordHash);
    if (!passwordMatches) {
      throw new UnauthorizedException('Credenciales inválidas');
    }

    const accessToken = await this.jwt.signAsync({
      sub: user.id,
      email: user.email,
      role: user.role,
    });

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
    return {
      accessToken,
      user: { id: user.id, email: user.email, role: user.role, employeeId: user.employeeId, accessRoles, permissions },
    };
  }

  async register(dto: RegisterDto) {
    const existing = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (existing) {
      throw new ConflictException('Ya existe un usuario con ese correo');
    }

    const passwordHash = await bcrypt.hash(dto.password, 10);
    const user = await this.prisma.user.create({
      data: {
        email: dto.email,
        passwordHash,
        role: dto.role ?? 'EMPLOYEE',
        employeeId: dto.employeeId,
      },
    });

    return { id: user.id, email: user.email, role: user.role, employeeId: user.employeeId };
  }
}
