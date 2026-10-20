import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { SecurityService } from './security.service.js';

@Controller('security')
export class SecurityController {
  constructor(private readonly service: SecurityService) {}

  @Get('roles') @Permissions('security.view') roles() { return this.service.roles(); }
  @Get('permissions') @Permissions('security.view') permissions() { return this.service.permissions(); }
  @Get('users') @Permissions('security.view') users() { return this.service.users(); }

  @Put('users/:id/roles')
  @Permissions('security.manage')
  setRoles(@Param('id') id: string, @Body() body: { roles?: string[] }) {
    return this.service.setUserRoles(id, body.roles ?? []);
  }

  @Put('roles/:id/permissions')
  @Permissions('security.manage')
  setRolePermissions(@Param('id') id: string, @Body() body: { permissions?: string[] }) {
    return this.service.setRolePermissions(id, body.permissions ?? []);
  }
}
