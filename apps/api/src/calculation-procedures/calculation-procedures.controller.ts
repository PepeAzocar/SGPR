import { EmployerScoped, PROCESS } from '../common/security/employer-scope.js';
import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import { IsArray, IsDate, IsIn, IsObject, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { toDateOnly } from '../common/utils/date-only.js';
import { CalculationProceduresService } from './calculation-procedures.service.js';
import type { ProcedureDefinition } from '../payroll-engine/procedure-definition.js';
import type { ProcedureDocumentation } from './calculation-procedures.service.js';

const date = () => Transform(({ obj, key }) => toDateOnly((obj as Record<string, unknown>)[key]));

class ProcedureConditionDto {
  @IsString() @MaxLength(40) code: string;
  @IsString() @MaxLength(200) label: string;
  @IsString() @MaxLength(1000) expression: string;
}

class ProcedureVersionBody {
  @IsOptional() @IsDate({ message: 'Vigencia «desde» inválida (AAAA-MM-DD)' }) @date() effectiveFrom?: Date;
  @IsOptional() @IsDate({ message: 'Vigencia «hasta» inválida (AAAA-MM-DD)' }) @date() effectiveTo?: Date | null;
  /** Criterios: laborRegimeIds, contractTypeIds, staffCategoryIds, legalEntityIds, departmentIds, positionIds, costCenterIds. */
  @IsOptional() @IsObject() coverage?: Record<string, string[]>;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => ProcedureConditionDto) conditions?: ProcedureConditionDto[];
  /** Fundamento o motivo de la exclusión (se agrega a la traza de cada contrato excluido). */
  @IsOptional() @IsString() @MaxLength(500) exclusionNote?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  /** PROC-002: { operations: [{ code, label, condition?, expression, output, conceptCode?, employerCost?, emit?, rounding? }] }. */
  @IsOptional() @IsObject() definition?: ProcedureDefinition | ProcedureDocumentation;
}

class CreateProcedureVersionDto extends ProcedureVersionBody {
  @IsString() procedureCode: string;
  /** APPLICABILITY (PROC-001) o DEFINITION (PROC-002: operaciones del procedimiento). */
  @IsOptional() @IsIn(['APPLICABILITY', 'DEFINITION', 'DOCUMENTATION']) kind?: 'APPLICABILITY' | 'DEFINITION' | 'DOCUMENTATION';
  @IsDate({ message: 'Vigencia «desde» inválida (AAAA-MM-DD)' }) @date() declare effectiveFrom: Date;
}

class SimulateProcedureDto {
  @IsString() processId: string;
  @IsOptional() @IsIn(['GLOBAL', 'EMPLOYEE', 'AREA', 'COST_CENTER', 'STAFF_CATEGORY']) scope?: 'GLOBAL' | 'EMPLOYEE' | 'AREA' | 'COST_CENTER' | 'STAFF_CATEGORY';
  @IsOptional() @IsString() scopeReferenceId?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) employeeIds?: string[];
}

class DeactivateDto {
  @IsOptional() @IsString() effectiveTo?: string;
}

/**
 * PROC-001 — «Def. Proc. Cálculo» → Procedimientos. RRHH crea, edita, prueba y simula;
 * solo ADMIN aprueba, rechaza, activa y desactiva (separación creador / aprobador).
 */
@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('calculation-procedures')
export class CalculationProceduresController {
  constructor(private readonly service: CalculationProceduresService) {}

  @Get()
  catalog() { return this.service.catalog(); }

  /** PROC-003: reconstrucción de una liquidación con sus definiciones y parámetros originales. */
  @Get('reconstruction/:resultId')
  reconstruction(@Param('resultId') id: string) { return this.service.reconstruction(id); }

  @Post('validate')
  validate(@Body() dto: CreateProcedureVersionDto) { return this.service.validate(dto); }

  @Post('versions')
  create(@Body() dto: CreateProcedureVersionDto, @CurrentUser() user: AuthenticatedUser) { return this.service.create(dto, user?.email ?? null); }

  @Patch('versions/:id')
  update(@Param('id') id: string, @Body() dto: ProcedureVersionBody) { return this.service.update(id, dto); }

  @Delete('versions/:id')
  remove(@Param('id') id: string) { return this.service.remove(id); }

  @Post('versions/:id/submit-test')
  submitForTesting(@Param('id') id: string) { return this.service.submitForTesting(id); }

  @Post('versions/:id/submit-approval')
  submitForApproval(@Param('id') id: string) { return this.service.submitForApproval(id); }

  @EmployerScoped(PROCESS('processId', 'body'))
  @Post('versions/:id/simulate')
  simulate(@Param('id') id: string, @Body() dto: SimulateProcedureDto, @CurrentUser() user: AuthenticatedUser) { return this.service.simulate(id, dto, user?.email ?? null); }

  @Get('versions/:id/simulations')
  simulations(@Param('id') id: string) { return this.service.simulations(id); }

  @Roles('ADMIN')
  @Post('versions/:id/approve')
  approve(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.service.approve(id, user?.email ?? null); }

  @Roles('ADMIN')
  @Post('versions/:id/reject')
  reject(@Param('id') id: string) { return this.service.reject(id); }

  @Roles('ADMIN')
  @Post('versions/:id/activate')
  activate(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.service.activate(id, user?.email ?? null); }

  @Roles('ADMIN')
  @Post('versions/:id/deactivate')
  deactivate(@Param('id') id: string, @Body() dto: DeactivateDto) { return this.service.deactivate(id, dto?.effectiveTo); }
}
