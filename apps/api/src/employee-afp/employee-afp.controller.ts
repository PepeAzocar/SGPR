import { ProtectOwnRemuneration } from '../common/identity/own-remuneration.guard.js';
import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { EmployeeAfpService } from './employee-afp.service.js';
import { AnnulEmployeeAfpDto, CorrectEmployeeAfpDto, CreateEmployeeAfpDto } from './dto/create-employee-afp.dto.js';
import { parseDay } from './afp-rules.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';

@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('employee-afp')
export class EmployeeAfpController {
  constructor(private readonly service: EmployeeAfpService) {}

  @Post()
  @ProtectOwnRemuneration({ from: 'body', key: 'employeeId' })
  create(@Body() dto: CreateEmployeeAfpDto, @CurrentUser() u: AuthenticatedUser) { return this.service.create(dto, u.email); }

  @Get()
  findAll(@Query('employeeId') employeeId?: string) {
    if (!employeeId) throw new BadRequestException('Indique el colaborador (employeeId)');
    return this.service.findAll(employeeId);
  }

  /** Tasas legales vigentes (parámetros versionados) para prellenar el formulario. */
  @Get('rates')
  rates(@Query('afpId') afpId: string, @Query('on') on: string) { return this.service.rates(afpId, parseDay(on, 'Fecha')); }

  /** Informe de integridad (solo lectura). */
  @Get('integrity')
  integrity(@Query('employeeId') employeeId?: string) { return this.service.integrity(employeeId); }

  @Get(':id') findOne(@Param('id') id: string) { return this.service.findOne(id); }
  @Get(':id/audit') audit(@Param('id') id: string) { return this.service.auditTrail(id); }

  /** Corrección autorizada (motivo obligatorio, auditada). */
  @Patch(':id')
  @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'employeeAfp' })
  correct(@Param('id') id: string, @Body() dto: CorrectEmployeeAfpDto, @CurrentUser() u: AuthenticatedUser) { return this.service.correct(id, dto, u.email); }

  /** Anulación lógica con motivo: nunca elimina el registro. */
  @Delete(':id')
  @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'employeeAfp' })
  annul(@Param('id') id: string, @Body() dto: AnnulEmployeeAfpDto, @CurrentUser() u: AuthenticatedUser) { return this.service.annul(id, dto, u.email); }
}
