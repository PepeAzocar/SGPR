import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ProtectOwnRemuneration } from '../common/identity/own-remuneration.guard.js';
import { EmployeePensionSavingsService } from './employee-pension-savings.service.js';
import { CorrectEmployeePensionSavingDto, CreateEmployeePensionSavingDto, ReasonDto, SimulateRegimeDto, StatusChangeDto } from './dto/create-employee-pension-saving.dto.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';

const OWN = { from: 'param', key: 'id', model: 'employeePensionSaving' } as const;

@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('employee-pension-savings')
export class EmployeePensionSavingsController {
  constructor(private readonly service: EmployeePensionSavingsService) {}

  @Post()
  @ProtectOwnRemuneration({ from: 'body', key: 'employeeId' })
  create(@Body() dto: CreateEmployeePensionSavingDto, @CurrentUser() u: AuthenticatedUser) { return this.service.create(dto, u.email); }

  @Get()
  findAll(@Query('employeeId') employeeId?: string) {
    if (!employeeId) throw new BadRequestException('Indique el colaborador (employeeId)');
    return this.service.findAll(employeeId);
  }

  @Get(':id') findOne(@Param('id') id: string) { return this.service.findOne(id); }
  @Get(':id/audit') audit(@Param('id') id: string) { return this.service.auditTrail(id); }

  @Patch(':id') @ProtectOwnRemuneration(OWN)
  correct(@Param('id') id: string, @Body() dto: CorrectEmployeePensionSavingDto, @CurrentUser() u: AuthenticatedUser) { return this.service.correct(id, dto, u.email); }

  @Post(':id/suspend') @ProtectOwnRemuneration(OWN)
  suspend(@Param('id') id: string, @Body() dto: StatusChangeDto, @CurrentUser() u: AuthenticatedUser) { return this.service.changeStatus(id, 'SUSPENDED', dto, u.email); }

  @Post(':id/reactivate') @ProtectOwnRemuneration(OWN)
  reactivate(@Param('id') id: string, @Body() dto: StatusChangeDto, @CurrentUser() u: AuthenticatedUser) { return this.service.changeStatus(id, 'ACTIVE', dto, u.email); }

  /** Calcula el escenario con otro régimen sin persistir nada de la nómina. */
  @Post(':id/simulate-regime') @ProtectOwnRemuneration(OWN)
  simulate(@Param('id') id: string, @Body() dto: SimulateRegimeDto, @CurrentUser() u: AuthenticatedUser) { return this.service.simulateRegime(id, dto, u.email); }

  /** Baja con motivo: eliminación física solo si nunca se usó; si no, anulación lógica. */
  @Delete(':id') @ProtectOwnRemuneration(OWN)
  remove(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() u: AuthenticatedUser) { return this.service.remove(id, dto, u.email); }
}
