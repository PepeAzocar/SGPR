import { IsEnum, IsOptional, IsString, ValidateIf } from 'class-validator';

export enum PayrollRunScopeDto {
  GLOBAL = 'GLOBAL',
  AREA = 'AREA',
  COST_CENTER = 'COST_CENTER',
  EMPLOYEE = 'EMPLOYEE',
  STAFF_CATEGORY = 'STAFF_CATEGORY',
}

export enum PayrollRunTypeDto {
  REGULAR = 'REGULAR',
  CORRECTION = 'CORRECTION',
  RETROACTIVE = 'RETROACTIVE',
  OFF_CYCLE = 'OFF_CYCLE',
}

export class CalculatePayrollDto {
  @IsEnum(PayrollRunScopeDto)
  scope: PayrollRunScopeDto = PayrollRunScopeDto.GLOBAL;

  @ValidateIf((o: CalculatePayrollDto) => o.scope !== PayrollRunScopeDto.GLOBAL)
  @IsString()
  scopeReferenceId?: string;

  @IsEnum(PayrollRunTypeDto)
  runType: PayrollRunTypeDto = PayrollRunTypeDto.REGULAR;

  @IsOptional()
  @IsString()
  description?: string;
}
