import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { EmployeesService } from './employees.service.js';
import { CreateEmployeeDto } from './dto/create-employee.dto.js';
import { UpdateEmployeeDto } from './dto/update-employee.dto.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PersonContextService } from './person-context.service.js';
import { LaborHistoryService } from './labor-history.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { assertPersonVisible } from '../common/security/person-visibility.js';

@UseGuards(RolesGuard)
@Controller('employees')
export class EmployeesController {
  constructor(
    private readonly employeesService: EmployeesService,
    private readonly personContext: PersonContextService,
    private readonly laborHistory: LaborHistoryService,
    private readonly prisma: PrismaService,
    private readonly scope: EmployerScopeService,
  ) {}

  @Roles('ADMIN', 'RRHH')
  @Post()
  create(@Body() dto: CreateEmployeeDto) {
    return this.employeesService.create(dto);
  }

  @Roles('ADMIN', 'RRHH')
  @Get()
  findAll() {
    return this.employeesService.findAll();
  }

  // Catálogo de atributos de Persona (tipo de documento, sexo, estado civil).
  @Roles('ADMIN', 'RRHH')
  @Get('options')
  options() {
    return this.employeesService.options();
  }

  // FICHA-ACC: contexto de la persona para los accesos rápidos (identidad, relaciones y alcance por empresa).
  @Roles('ADMIN', 'RRHH')
  @Get(':id/context')
  context(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser, @Query('rut') rut?: string) {
    return this.personContext.context(id, user, rut);
  }

  // MOV-01: Historial Laboral del colaborador (solo lectura; mismos permisos que la ficha + alcance por empresa).
  @Roles('ADMIN', 'RRHH')
  @Get(':id/labor-history')
  laborHistoryOf(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser, @Query() q: Record<string, string>) {
    const flag = (k: string) => q[k] === 'true';
    return this.laborHistory.history(id, user, {
      rut: q.rut, from: q.from, to: q.to, dateMode: q.dateMode === 'registered' ? 'registered' : 'effective', event: q.event, reason: q.reason,
      contractId: q.contractId, costCenterId: q.costCenterId, category: q.category, source: q.source,
      onlyFuture: flag('onlyFuture'), onlyPayroll: flag('onlyPayroll'), onlyRectifications: flag('onlyRectifications'), includeInactive: q.includeInactive !== 'false',
    });
  }

  // MOV-01: Situación a Fecha (vigencia) y, opcionalmente, según lo conocido en un instante (asOf).
  @Roles('ADMIN', 'RRHH')
  @Get(':id/situation')
  situationOf(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser, @Query('date') date?: string, @Query('asOf') asOf?: string, @Query('rut') rut?: string) {
    return this.laborHistory.situation(id, user, { date, asOf, rut });
  }

  // MOV-01: conciliación Gestión de Personas ↔ Clase de Datos de Nómina (diagnóstico, no escribe).
  @Roles('ADMIN', 'RRHH')
  @Get(':id/reconciliation')
  reconciliationOf(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser, @Query('rut') rut?: string) {
    return this.laborHistory.reconciliation(id, user, rut);
  }

  @Roles('ADMIN', 'RRHH')
  @Get(':id')
  async findOne(@Param('id') id: string) {
    // ACC-FIX: la ficha de una persona fuera del alcance del usuario no se entrega (mismo criterio que el contexto).
    await assertPersonVisible(this.prisma, this.scope, id);
    return this.employeesService.findOne(id);
  }

  @Roles('ADMIN', 'RRHH')
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateEmployeeDto) {
    return this.employeesService.update(id, dto);
  }

  @Roles('ADMIN')
  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.employeesService.remove(id);
  }
}
