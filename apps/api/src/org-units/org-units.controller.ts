import { Body, Controller, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { OrgUnitsService } from './org-units.service.js';
import { CreateOrgUnitDto, OrgLevelsDto, OrgUnitQuery, OrgUnitStatusDto, PublishReorganizationDto, ReorganizationDto, UpdateOrgUnitDto } from './dto/org-unit.dto.js';

/**
 * ORG-01/ORG-02 — Estructura organizacional (mismo modelo para el mantenedor y el diseñador gráfico).
 * Permisos: consulta people.view; diseño people.manage; publicación de reorganizaciones org.publish.
 */
@Controller()
export class OrgUnitsController {
  constructor(private readonly service: OrgUnitsService) {}

  @Get('org-levels') @Permissions('people.view')
  levels(@Query('legalEntityId') legalEntityId: string, @CurrentUser() user: AuthenticatedUser) { return this.service.levels(legalEntityId, user); }

  @Put('org-levels') @Permissions('people.manage')
  saveLevels(@Body() dto: OrgLevelsDto, @CurrentUser() user: AuthenticatedUser) { return this.service.saveLevels(dto, user); }

  @Get('org-units') @Permissions('people.view')
  list(@Query() q: OrgUnitQuery, @CurrentUser() user: AuthenticatedUser) { return this.service.list(q, user); }

  @Get('org-units/tree') @Permissions('people.view')
  tree(@Query() q: OrgUnitQuery, @CurrentUser() user: AuthenticatedUser) { return this.service.tree(q, user); }

  @Get('org-units/:id') @Permissions('people.view')
  get(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.service.get(id, user); }

  @Post('org-units') @Permissions('people.manage')
  create(@Body() dto: CreateOrgUnitDto, @CurrentUser() user: AuthenticatedUser) { return this.service.create(dto, user); }

  @Patch('org-units/:id') @Permissions('people.manage')
  update(@Param('id') id: string, @Body() dto: UpdateOrgUnitDto, @CurrentUser() user: AuthenticatedUser) { return this.service.update(id, dto, user); }

  @Post('org-units/:id/deactivate') @Permissions('people.manage')
  deactivate(@Param('id') id: string, @Body() dto: OrgUnitStatusDto, @CurrentUser() user: AuthenticatedUser) { return this.service.setStatus(id, false, dto, user); }

  @Post('org-units/:id/reactivate') @Permissions('people.manage')
  reactivate(@Param('id') id: string, @Body() dto: OrgUnitStatusDto, @CurrentUser() user: AuthenticatedUser) { return this.service.setStatus(id, true, dto, user); }

  // ── ORG-02: reorganizaciones ──────────────────────────────────────────
  @Get('org-reorganizations') @Permissions('people.view')
  reorganizations(@Query('legalEntityId') legalEntityId: string, @CurrentUser() user: AuthenticatedUser) { return this.service.reorganizations(legalEntityId, user); }

  @Post('org-reorganizations') @Permissions('people.manage')
  createReorganization(@Body() dto: ReorganizationDto, @CurrentUser() user: AuthenticatedUser) { return this.service.saveReorganization(dto, user); }

  @Patch('org-reorganizations/:id') @Permissions('people.manage')
  updateReorganization(@Param('id') id: string, @Body() dto: ReorganizationDto, @CurrentUser() user: AuthenticatedUser) { return this.service.saveReorganization(dto, user, id); }

  @Post('org-reorganizations/:id/validate') @Permissions('people.manage')
  validateReorganization(@Param('id') id: string, @Body() dto: { effectiveDate?: string }, @CurrentUser() user: AuthenticatedUser) { return this.service.validateReorganization(id, user, dto?.effectiveDate); }

  @Post('org-reorganizations/:id/publish') @Permissions('org.publish')
  publishReorganization(@Param('id') id: string, @Body() dto: PublishReorganizationDto, @CurrentUser() user: AuthenticatedUser) { return this.service.publishReorganization(id, dto.effectiveDate, user); }

  @Post('org-reorganizations/:id/discard') @Permissions('people.manage')
  discardReorganization(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.service.discardReorganization(id, user); }
}
