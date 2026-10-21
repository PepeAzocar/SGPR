import { Body, Controller, Post, Param, UseGuards } from '@nestjs/common';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { RegularPayrollService, type RunScope } from './regular-payroll.service.js';

export class CalculateProcessDto {
  @IsOptional() @IsIn(['GLOBAL', 'AREA', 'COST_CENTER', 'STAFF_CATEGORY', 'EMPLOYEE']) scope?: RunScope;
  @IsOptional() @IsString() scopeReferenceId?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(5000) @IsString({ each: true }) employeeIds?: string[];
  @IsOptional() @IsString() @MaxLength(255) description?: string;
}

@UseGuards(RolesGuard)
@Controller('payroll-processes')
export class PayrollRunController {
  constructor(private readonly regular: RegularPayrollService) {}

  /** B6: cálculo / recálculo de la nómina regular del proceso (global o por alcance). */
  @Roles('ADMIN', 'RRHH')
  @Post(':id/calculate')
  calculate(@Param('id') id: string, @Body() dto: CalculateProcessDto, @CurrentUser() user: AuthenticatedUser) {
    return this.regular.calculate(id, dto, user.email);
  }
}
