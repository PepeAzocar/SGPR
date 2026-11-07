import { EmployerScoped, PROCESS } from '../common/security/employer-scope.js';
import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { PayrollFormulasService } from './payroll-formulas.service.js';
import { CreatePayrollFormulaDto } from './dto/create-payroll-formula.dto.js';
import { UpdatePayrollFormulaDto } from './dto/update-payroll-formula.dto.js';
import { EvaluateFormulaDto } from './dto/evaluate-formula.dto.js';
import { ConceptSimulationService } from './concept-simulation.service.js';
import { IsArray, IsIn, IsOptional, IsString } from 'class-validator';

/** Fase 14: simulación por colaborador o grupo sobre un proceso regular. */
class SimulateDto {
  @IsString() processId: string;
  @IsOptional() @IsIn(['GLOBAL', 'EMPLOYEE', 'AREA', 'COST_CENTER', 'STAFF_CATEGORY']) scope?: 'GLOBAL' | 'EMPLOYEE' | 'AREA' | 'COST_CENTER' | 'STAFF_CATEGORY';
  @IsOptional() @IsString() scopeReferenceId?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) employeeIds?: string[];
}
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';

@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('payroll-formulas')
export class PayrollFormulasController {
  constructor(
    private readonly payrollFormulasService: PayrollFormulasService,
    private readonly simulation: ConceptSimulationService,
  ) {}

  /** Fase 14: simula la versión (sin escribir liquidaciones) y registra la simulación. */
  @EmployerScoped(PROCESS('processId', 'body'))
  @Post(':id/simulate')
  simulate(@Param('id') id: string, @Body() dto: SimulateDto, @CurrentUser() user: AuthenticatedUser) {
    return this.simulation.simulate(id, dto, user?.email ?? null);
  }

  @Get(':id/simulations')
  simulations(@Param('id') id: string) {
    return this.simulation.history(id);
  }

  @Post()
  create(@Body() dto: CreatePayrollFormulaDto, @CurrentUser() user: AuthenticatedUser) {
    return this.payrollFormulasService.create(dto, user.email);
  }

  /** CONC-001: validación de la definición para el editor asistido (no guarda). */
  @Post('validate')
  validate(@Body() dto: CreatePayrollFormulaDto) {
    return this.payrollFormulasService.validate(dto);
  }

  @Post('evaluate')
  evaluate(@Body() dto: EvaluateFormulaDto) {
    return this.payrollFormulasService.evaluate(dto);
  }

  @Get()
  findAll(
    @Query('conceptId') conceptId?: string,
    @Query('status') status?: string,
    @Query('laborRegimeId') laborRegimeId?: string,
  ) {
    return this.payrollFormulasService.findAll({ conceptId, status, laborRegimeId });
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.payrollFormulasService.findOne(id);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdatePayrollFormulaDto) {
    return this.payrollFormulasService.update(id, dto);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.payrollFormulasService.remove(id);
  }

  @Post(':id/submit-test')
  submitForTesting(@Param('id') id: string) {
    return this.payrollFormulasService.submitForTesting(id);
  }

  @Post(':id/submit-approval')
  submitForApproval(@Param('id') id: string) {
    return this.payrollFormulasService.submitForApproval(id);
  }

  // La separación creador/aprobador se resuelve con roles: RRHH crea y prueba,
  // sólo ADMIN aprueba, rechaza, activa y desactiva.
  @Roles('ADMIN')
  @Post(':id/approve')
  approve(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.payrollFormulasService.approve(id, user.email);
  }

  @Roles('ADMIN')
  @Post(':id/reject')
  reject(@Param('id') id: string) {
    return this.payrollFormulasService.reject(id);
  }

  @Roles('ADMIN')
  @Post(':id/activate')
  activate(@Param('id') id: string) {
    return this.payrollFormulasService.activate(id);
  }

  @Roles('ADMIN')
  @Post(':id/deactivate')
  deactivate(@Param('id') id: string) {
    return this.payrollFormulasService.deactivate(id);
  }
}
