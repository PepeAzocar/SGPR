import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post } from '@nestjs/common';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { OrgDeleteService, type OrgKind, type OrgMode } from './org-delete.service.js';

/**
 * ORG-DEL — Eliminar, reasignar, desactivar y trasladar objetos de la estructura organizacional.
 * Consulta de impacto: people.view. Operaciones: administrador (ADMIN) con people.manage, igual que los mantenedores.
 * Tipos: unit | costCenter | workplace | cargo | position.
 */
@Controller('org-objects')
export class OrgDeleteController {
  constructor(private readonly service: OrgDeleteService) {}

  @Get(':kind/:id/impact') @Permissions('people.view')
  impact(@Param('kind') kind: string, @Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.impact(kind as OrgKind, id, user);
  }

  @Post(':kind/:id/execute') @Roles('ADMIN') @Permissions('people.manage')
  execute(@Param('kind') kind: string, @Param('id') id: string, @Body() body: { mode: OrgMode; targetId?: string | null; date?: string | null; reason?: string | null }, @CurrentUser() user: AuthenticatedUser) {
    return this.service.execute(kind as OrgKind, id, body ?? ({} as { mode: OrgMode }), user);
  }

  @Post('unit/:id/move') @Roles('ADMIN') @Permissions('people.manage')
  move(@Param('id') id: string, @Body() body: { parentId: string | null; date?: string | null; reason?: string | null }, @CurrentUser() user: AuthenticatedUser) {
    return this.service.move(id, body ?? { parentId: null }, user);
  }

  @Delete('levels/:legalEntityId/:level') @Roles('ADMIN') @Permissions('people.manage')
  deleteLevel(@Param('legalEntityId') legalEntityId: string, @Param('level', ParseIntPipe) level: number, @CurrentUser() user: AuthenticatedUser) {
    return this.service.deleteLevelLabel(legalEntityId, level, user);
  }
}
