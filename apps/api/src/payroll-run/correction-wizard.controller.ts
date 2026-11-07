import { EmployerScoped, PROCESS } from '../common/security/employer-scope.js';
import { Body, Controller, Get, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { Roles } from '../common/decorators/roles.decorator.js';
import { AnyPermissions } from '../common/decorators/permissions.decorator.js';
import { CIRCUIT_PERMISSIONS } from './correction-workflow.js';
const PAYROLL_AREA = ['payroll.view', 'payroll.manage'];
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { CorrectionWizardService } from './correction-wizard.service.js';

export class CreateWizardCorrectionDto {
  @IsString() payrollPeriodId: string;
  @IsString() legalEntityId: string;
  @IsString() laborRegimeId: string;
  @IsString() @MaxLength(300) reason: string;
}
export class ReasonDto { @IsString() @MaxLength(300) reason: string; }
export class EmployeesDto {
  @IsOptional() @IsArray() @ArrayMaxSize(5000) @IsString({ each: true }) employeeIds?: string[];
  @IsOptional() @IsBoolean() all?: boolean;
}
export class RemoveEmployeesDto { @IsArray() @ArrayMinSize(1) @ArrayMaxSize(5000) @IsString({ each: true }) employeeIds: string[]; }
export class DecisionDto {
  @IsIn(['APROBAR', 'RECHAZAR']) decision: 'APROBAR' | 'RECHAZAR';
  @IsOptional() @IsString() @MaxLength(500) comment?: string;
}
export class CloseWizardDto { @IsOptional() @IsString() @MaxLength(300) reason?: string; }
export class CircuitLevelDto {
  @IsInt() @Min(1) @Max(9) level: number;
  @IsString() @MaxLength(100) label: string;
  @IsString() @MaxLength(120) permissionCode: string;
}
export class CircuitDto {
  @IsOptional() @IsString() legalEntityId?: string | null;
  @IsString() @MaxLength(150) name: string;
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(9) @ValidateNested({ each: true }) @Type(() => CircuitLevelDto) levels: CircuitLevelDto[];
}

/**
 * COR-01: asistente guiado de nóminas de corrección. Los roles legados habilitan el área de
 * nómina; cada operación económica exige además su permiso del circuito (en el servicio).
 */
@UseGuards(RolesGuard)
@Controller('payroll-corrections')
export class CorrectionWizardController {
  constructor(private readonly wizard: CorrectionWizardService) {}

  @Roles('ADMIN', 'RRHH') @Get('open')
  open(@Query('payrollPeriodId') payrollPeriodId?: string) { return this.wizard.open(payrollPeriodId); }

  @Roles('ADMIN', 'RRHH') @Get('circuit')
  @EmployerScoped({ from: 'query', key: 'legalEntityId' })
  circuit(@Query('legalEntityId') legalEntityId: string) { return this.wizard.circuitFor(legalEntityId); }

  @Roles('ADMIN') @Put('circuit')
  @EmployerScoped({ from: 'body', key: 'legalEntityId', common: true })
  saveCircuit(@Body() dto: CircuitDto, @CurrentUser() user: AuthenticatedUser) { return this.wizard.saveCircuit(dto, user); }

  @Roles('ADMIN', 'RRHH') @Post()
  @EmployerScoped({ from: 'body', key: 'legalEntityId' })
  create(@Body() dto: CreateWizardCorrectionDto, @CurrentUser() user: AuthenticatedUser) { return this.wizard.create(dto, user); }

  @Roles('ADMIN', 'RRHH') @Get(':id')
  @EmployerScoped(PROCESS())
  state(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.wizard.state(id, user); }

  @Roles('ADMIN', 'RRHH') @Patch(':id/reason')
  @EmployerScoped(PROCESS())
  reason(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthenticatedUser) { return this.wizard.updateReason(id, dto.reason, user); }

  @Roles('ADMIN', 'RRHH') @Get(':id/candidates')
  @EmployerScoped(PROCESS())
  candidates(@Param('id') id: string, @Query('q') q?: string) { return this.wizard.candidates(id, q); }

  @Roles('ADMIN', 'RRHH') @Post(':id/employees')
  @EmployerScoped(PROCESS())
  add(@Param('id') id: string, @Body() dto: EmployeesDto, @CurrentUser() user: AuthenticatedUser) { return this.wizard.addEmployees(id, dto, user); }

  @Roles('ADMIN', 'RRHH') @Post(':id/employees/remove')
  @EmployerScoped(PROCESS())
  remove(@Param('id') id: string, @Body() dto: RemoveEmployeesDto, @CurrentUser() user: AuthenticatedUser) { return this.wizard.removeEmployees(id, dto.employeeIds, user); }

  @Roles('ADMIN', 'RRHH') @Post(':id/calculate')
  @EmployerScoped(PROCESS())
  calculate(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.wizard.calculate(id, user); }

  @Roles('ADMIN', 'RRHH') @Get(':id/comparison')
  @EmployerScoped(PROCESS())
  comparison(@Param('id') id: string) { return this.wizard.comparison(id); }

  // REV-01: la ruta admite a usuarios del área de nómina (consulta, operación o permisos del circuito) y ya no exige
  // payroll.manage. El servicio valida el permiso EXACTO del nivel, identidad/RUN, alcance, ventana y segregación,
  // y registra en la bitácora todo intento denegado (trazabilidad).
  @AnyPermissions(...CIRCUIT_PERMISSIONS, ...PAYROLL_AREA) @Post(':id/decision')
  @EmployerScoped(PROCESS())
  decide(@Param('id') id: string, @Body() dto: DecisionDto, @CurrentUser() user: AuthenticatedUser) { return this.wizard.decide(id, dto, user); }

  @AnyPermissions(...CIRCUIT_PERMISSIONS, ...PAYROLL_AREA) @Post(':id/close')
  @EmployerScoped(PROCESS())
  close(@Param('id') id: string, @Body() dto: CloseWizardDto, @CurrentUser() user: AuthenticatedUser) { return this.wizard.close(id, dto.reason, user); }

  @Roles('ADMIN', 'RRHH') @Post(':id/cancel')
  @EmployerScoped(PROCESS())
  cancel(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthenticatedUser) { return this.wizard.cancel(id, dto.reason, user); }
}
