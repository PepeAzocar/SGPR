import { Body, Controller, Get, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { OrgUnitsService } from './org-units.service.js';
import { CreateOrgUnitDto, OrgLevelsDto, OrgUnitQuery, OrgUnitStatusDto, UpdateOrgUnitDto } from './dto/org-unit.dto.js';

/** ORG-01 — Estructura organizacional (mismo modelo para el mantenedor y el diseñador gráfico). */
@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller()
export class OrgUnitsController {
  constructor(private readonly service: OrgUnitsService) {}

  @Get('org-levels')
  levels(@Query('legalEntityId') legalEntityId: string, @CurrentUser() user: AuthenticatedUser) { return this.service.levels(legalEntityId, user); }

  @Put('org-levels')
  saveLevels(@Body() dto: OrgLevelsDto, @CurrentUser() user: AuthenticatedUser) { return this.service.saveLevels(dto, user); }

  @Get('org-units')
  list(@Query() q: OrgUnitQuery, @CurrentUser() user: AuthenticatedUser) { return this.service.list(q, user); }

  @Get('org-units/tree')
  tree(@Query() q: OrgUnitQuery, @CurrentUser() user: AuthenticatedUser) { return this.service.tree(q, user); }

  @Get('org-units/:id')
  get(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.service.get(id, user); }

  @Post('org-units')
  create(@Body() dto: CreateOrgUnitDto, @CurrentUser() user: AuthenticatedUser) { return this.service.create(dto, user); }

  @Patch('org-units/:id')
  update(@Param('id') id: string, @Body() dto: UpdateOrgUnitDto, @CurrentUser() user: AuthenticatedUser) { return this.service.update(id, dto, user); }

  @Post('org-units/:id/deactivate')
  deactivate(@Param('id') id: string, @Body() dto: OrgUnitStatusDto, @CurrentUser() user: AuthenticatedUser) { return this.service.setStatus(id, false, dto, user); }

  @Post('org-units/:id/reactivate')
  reactivate(@Param('id') id: string, @Body() dto: OrgUnitStatusDto, @CurrentUser() user: AuthenticatedUser) { return this.service.setStatus(id, true, dto, user); }
}
