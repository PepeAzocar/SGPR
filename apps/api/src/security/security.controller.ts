import { Body, Controller, Get, Param, Patch, Post, Put } from '@nestjs/common';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { CreateUserDto, UpdateUserDto, UserStatusDto } from './dto.js';
import { SecurityService } from './security.service.js';

/**
 * Seguridad → Roles y perfiles / Definición y control de usuarios. Consultar exige security.view;
 * crear, modificar, activar/desactivar y asignar roles exige security.manage. Todo cambio queda
 * en "SecurityAuditLog" (append-only). Los usuarios no se eliminan: se desactivan.
 */
@Controller('security')
export class SecurityController {
  constructor(private readonly service: SecurityService) {}

  @Get('roles') @Permissions('security.view') roles() { return this.service.roles(); }
  @Get('permissions') @Permissions('security.view') permissions() { return this.service.permissions(); }
  @Get('users') @Permissions('security.view') users() { return this.service.users(); }
  @Get('legal-entities') @Permissions('security.view') legalEntities() { return this.service.legalEntities(); }
  @Get('employees') @Permissions('security.manage') employees() { return this.service.linkableEmployees(); }
  @Get('users/:id/audit') @Permissions('security.view') userAudit(@Param('id') id: string) { return this.service.userAudit(id); }

  @Post('users')
  @Permissions('security.manage')
  createUser(@Body() dto: CreateUserDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.createUser(dto, user);
  }

  @Patch('users/:id')
  @Permissions('security.manage')
  updateUser(@Param('id') id: string, @Body() dto: UpdateUserDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.updateUser(id, dto, user);
  }

  @Put('users/:id/status')
  @Permissions('security.manage')
  setStatus(@Param('id') id: string, @Body() dto: UserStatusDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.setStatus(id, dto, user);
  }

  @Put('users/:id/roles')
  @Permissions('security.manage')
  setRoles(@Param('id') id: string, @Body() body: { roles?: string[] }, @CurrentUser() user: AuthenticatedUser) {
    return this.service.setUserRoles(id, body.roles ?? [], user);
  }

  @Put('roles/:id/permissions')
  @Permissions('security.manage')
  setRolePermissions(@Param('id') id: string, @Body() body: { permissions?: string[] }, @CurrentUser() user: AuthenticatedUser) {
    return this.service.setRolePermissions(id, body.permissions ?? [], user);
  }
}
