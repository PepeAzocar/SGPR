import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PositionCatalogsService } from './position-catalogs.service.js';
import { CatalogItemDto, SalaryBandDto, SectorProfileDto } from './dto/position-catalog.dto.js';
import { ProfessionSpecialtiesService } from './profession-specialties.service.js';
import { ProfessionSpecialtyDto, UpdateProfessionSpecialtyDto } from './dto/profession-specialty.dto.js';

/** POS-01 — Catálogos estructurales de posiciones (consulta people.view; mantención people.manage). */
@Controller()
export class PositionCatalogsController {
  constructor(private readonly service: PositionCatalogsService, private readonly links: ProfessionSpecialtiesService) {}

  // PROF-ESP-01: asociaciones profesión ↔ especialidad (mismos permisos que los catálogos de profesiones).
  @Get('profession-specialties') @Permissions('people.view')
  listLinks(@Query() q: { professionId?: string; specialtyId?: string; status?: string; on?: string }) { return this.links.list(q); }

  @Post('profession-specialties') @Permissions('people.manage')
  createLink(@Body() dto: ProfessionSpecialtyDto, @CurrentUser() user: AuthenticatedUser) { return this.links.create(dto, user.email); }

  @Patch('profession-specialties/:id') @Permissions('people.manage')
  updateLink(@Param('id') id: string, @Body() dto: UpdateProfessionSpecialtyDto, @CurrentUser() user: AuthenticatedUser) { return this.links.update(id, dto, user.email); }

  @Delete('profession-specialties/:id') @Permissions('people.manage')
  deactivateLink(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.links.deactivate(id, user.email); }

  @Get('position-catalogs') @Permissions('people.view')
  types() { return this.service.types(); }

  @Get('salary-bands') @Permissions('people.view')
  bands(@Query() q: { legalEntityId?: string; status?: string }) { return this.service.bands(q); }

  @Post('salary-bands') @Permissions('people.manage')
  createBand(@Body() dto: SalaryBandDto, @CurrentUser() user: AuthenticatedUser) { return this.service.createBand(dto, user.email); }

  @Patch('salary-bands/:id') @Permissions('people.manage')
  updateBand(@Param('id') id: string, @Body() dto: Partial<SalaryBandDto>, @CurrentUser() user: AuthenticatedUser) { return this.service.updateBand(id, dto, user.email); }

  @Delete('salary-bands/:id') @Permissions('people.manage')
  deactivateBand(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.service.deactivateBand(id, user.email); }

  @Get('sector-profiles') @Permissions('people.view')
  profiles(@Query('all') all?: string) { return this.service.profiles(all === 'true'); }

  @Post('sector-profiles') @Permissions('people.manage')
  createProfile(@Body() dto: SectorProfileDto, @CurrentUser() user: AuthenticatedUser) { return this.service.createProfileVersion(dto, user.email); }

  @Get('master-data-history/:entity/:id') @Permissions('people.view')
  history(@Param('entity') entity: string, @Param('id') id: string) { return this.service.history(entity, id); }

  @Get('position-catalogs/:type') @Permissions('people.view')
  list(@Param('type') type: string, @Query() q: { status?: string; on?: string; legalEntityId?: string; parentId?: string; professionId?: string }) { return this.service.list(type, q); }

  @Post('position-catalogs/:type') @Permissions('people.manage')
  create(@Param('type') type: string, @Body() dto: CatalogItemDto, @CurrentUser() user: AuthenticatedUser) { return this.service.create(type, dto, user.email); }

  @Patch('position-catalogs/:type/:id') @Permissions('people.manage')
  update(@Param('type') type: string, @Param('id') id: string, @Body() dto: Partial<CatalogItemDto>, @CurrentUser() user: AuthenticatedUser) { return this.service.update(type, id, dto, user.email); }

  @Delete('position-catalogs/:type/:id') @Permissions('people.manage')
  deactivate(@Param('type') type: string, @Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.service.deactivate(type, id, user.email); }
}
