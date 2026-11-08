import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ProtectOwnRemuneration } from '../common/identity/own-remuneration.guard.js';
import { HealthAffiliationsService } from './health-affiliations.service.js';
import { CorrectHealthAffiliationDto, CreateHealthAffiliationDto, RemoveHealthAffiliationDto } from './dto/create-health-affiliation.dto.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';

@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('health-affiliations')
export class HealthAffiliationsController {
  constructor(private readonly service: HealthAffiliationsService) {}

  @Post()
  @ProtectOwnRemuneration({ from: 'body', key: 'employeeId' })
  create(@Body() dto: CreateHealthAffiliationDto, @CurrentUser() u: AuthenticatedUser) { return this.service.create(dto, u.email); }

  @Get()
  findAll(@Query('employeeId') employeeId?: string) {
    if (!employeeId) throw new BadRequestException('Indique el colaborador (employeeId)');
    return this.service.findAll(employeeId);
  }

  @Get(':id') findOne(@Param('id') id: string) { return this.service.findOne(id); }
  @Get(':id/audit') audit(@Param('id') id: string) { return this.service.auditTrail(id); }

  /** Corrección con motivo (auditada). */
  @Patch(':id')
  @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'healthAffiliation' })
  correct(@Param('id') id: string, @Body() dto: CorrectHealthAffiliationDto, @CurrentUser() u: AuthenticatedUser) { return this.service.correct(id, dto, u.email); }

  /** Baja con motivo: eliminación física solo sin liquidaciones; si no, anulación lógica. */
  @Delete(':id')
  @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'healthAffiliation' })
  remove(@Param('id') id: string, @Body() dto: RemoveHealthAffiliationDto, @CurrentUser() u: AuthenticatedUser) { return this.service.remove(id, dto, u.email); }
}
