import { Body, Controller, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { CreateRoleDto, CreateUserDto, UpdateRoleDto, UpdateUserDto, UserStatusDto } from './dto.js';
import { SecurityService } from './security.service.js';
import { RoleIncompatibilityService } from './role-incompatibility.service.js';
import { IdentityVerificationService, type VerificationInput } from './identity-verification.service.js';
import { ExceptionalAuthorizationService } from './exceptional-authorization.service.js';

/**
 * Seguridad → Roles y perfiles / Definición y control de usuarios. Consultar exige security.view;
 * crear, modificar, activar/desactivar y asignar roles exige security.manage. Todo cambio queda
 * en "SecurityAuditLog" (append-only). Los usuarios no se eliminan: se desactivan.
 */
@Controller('security')
export class SecurityController {
  constructor(private readonly service: SecurityService, private readonly incompat: RoleIncompatibilityService, private readonly idv: IdentityVerificationService, private readonly exc: ExceptionalAuthorizationService) {}

  // SEG-CIERRE: matriz de roles incompatibles (por persona) y operaciones de acceso.
  // IDN-01: identidad de la propia cuenta (regularización única del RUN; no otorga privilegios).
  @Get('me/identity') @Permissions('security.view') myIdentity(@CurrentUser() user: AuthenticatedUser) { return this.service.myIdentity(user); }
  @Post('me/identity') @Permissions('security.manage')
  registerIdentity(@Body() body: { personRut?: string; declaracion?: boolean }, @CurrentUser() user: AuthenticatedUser) { return this.service.registerOwnIdentity(user, body); }

  // IDN-01 (cierre): verificación administrativa, corrección de RUN y solicitudes de identidad.
  @Post('users/:id/identity/verify') @Permissions('security.manage')
  verifyIdentity(@Param('id') id: string, @Body() body: VerificationInput, @CurrentUser() user: AuthenticatedUser) { return this.idv.verify(user, id, body ?? {}); }
  @Post('users/:id/identity/correction') @Permissions('security.manage')
  requestCorrection(@Param('id') id: string, @Body() body: { rutNuevo?: string; motivo?: string; evidencia?: string }, @CurrentUser() user: AuthenticatedUser) { return this.idv.requestCorrection(user, id, body ?? {}); }
  @Get('identity-requests') @Permissions('security.view')
  identityRequests(@Query('estado') estado?: string) { return this.idv.listRequests(estado); }
  @Post('identity-requests/:id/approve') @Permissions('security.manage')
  approveIdentity(@Param('id') id: string, @Body() body: VerificationInput, @CurrentUser() user: AuthenticatedUser) { return this.idv.approve(user, id, body ?? {}); }
  @Post('identity-requests/:id/reject') @Permissions('security.manage')
  rejectIdentity(@Param('id') id: string, @Body() body: { motivo?: string }, @CurrentUser() user: AuthenticatedUser) { return this.idv.reject(user, id, body?.motivo); }

  // IDN-02: autorización excepcional doble cuando la cadena de verificación bloquea en forma permanente.
  @Post('users/:id/exceptional-roles') @Permissions('security.manage')
  exceptionalRoles(@Param('id') id: string, @Body() body: { roles?: string[]; motivo?: string }, @CurrentUser() user: AuthenticatedUser) { return this.exc.requestRoles(user, id, body ?? {}); }
  @Post('roles/:id/exceptional-permissions') @Permissions('security.manage')
  exceptionalPermissions(@Param('id') id: string, @Body() body: { permisos?: string[]; motivo?: string }, @CurrentUser() user: AuthenticatedUser) { return this.exc.requestPermissions(user, id, body ?? {}); }
  @Get('exceptional-requests') @Permissions('security.view')
  exceptionalList(@Query('estado') estado?: string) { return this.exc.list(estado); }
  @Post('exceptional-requests/:id/approve') @Permissions('security.manage')
  exceptionalApprove(@Param('id') id: string, @Body() body: { comentario?: string }, @CurrentUser() user: AuthenticatedUser) { return this.exc.approve(user, id, body ?? {}); }
  @Post('exceptional-requests/:id/reject') @Permissions('security.manage')
  exceptionalReject(@Param('id') id: string, @Body() body: { motivo?: string }, @CurrentUser() user: AuthenticatedUser) { return this.exc.reject(user, id, body ?? {}); }

  @Get('role-incompatibilities') @Permissions('security.view') incompatibilities() { return this.incompat.rules(false); }
  @Get('role-conflicts') @Permissions('security.view') conflicts() { return this.incompat.conflicts(); }
  @Post('role-incompatibilities') @Permissions('security.manage')
  async createIncompatibility(@Body() body: { roleA?: string; roleB?: string; reason?: string }, @CurrentUser() user: AuthenticatedUser) {
    await this.service.assertActorIdentified(user);
    return this.incompat.create({ roleA: String(body.roleA ?? ''), roleB: String(body.roleB ?? ''), reason: String(body.reason ?? '') }, user);
  }
  @Put('role-incompatibilities/:id/status') @Permissions('security.manage')
  async setIncompatibility(@Param('id') id: string, @Body() body: { active?: boolean; reason?: string }, @CurrentUser() user: AuthenticatedUser) {
    await this.service.assertActorIdentified(user);
    return this.incompat.setActive(id, body.active === true, String(body.reason ?? ''), user);
  }
  @Post('users/:id/unlock') @Permissions('security.manage')
  unlock(@Param('id') id: string, @Body() body: { reason?: string }, @CurrentUser() user: AuthenticatedUser) { return this.service.unlock(id, String(body.reason ?? ''), user); }
  @Post('users/:id/mfa-reset') @Permissions('security.manage')
  resetMfa(@Param('id') id: string, @Body() body: { reason?: string }, @CurrentUser() user: AuthenticatedUser) { return this.service.resetMfa(id, String(body.reason ?? ''), user); }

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

  @Post('roles')
  @Permissions('security.manage')
  createRole(@Body() dto: CreateRoleDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.createRole(dto, user);
  }

  @Patch('roles/:id')
  @Permissions('security.manage')
  updateRole(@Param('id') id: string, @Body() dto: UpdateRoleDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.updateRole(id, dto, user);
  }

  @Get('roles/:id/audit') @Permissions('security.view') roleAudit(@Param('id') id: string) { return this.service.roleAudit(id); }

  @Put('roles/:id/permissions')
  @Permissions('security.manage')
  setRolePermissions(@Param('id') id: string, @Body() body: { permissions?: string[] }, @CurrentUser() user: AuthenticatedUser) {
    return this.service.setRolePermissions(id, body.permissions ?? [], user);
  }
}
