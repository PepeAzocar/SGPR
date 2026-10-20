import { IsBoolean, IsEnum, IsInt, IsNumber, IsOptional, IsString, Max, Min } from 'class-validator';
import { PayrollInputStatus } from '../../generated/prisma/enums.js';

export class CreatePayrollInputDto {
  @IsString() payrollPeriodId: string;
  @IsString() employeeId: string;
  @IsString() contractId: string;
  @IsString() conceptId: string;
  @IsOptional() @IsInt() @Min(0) hours?: number;
  @IsOptional() @IsInt() @Min(0) @Max(59) minutes?: number;
  @IsOptional() @IsNumber() quantity?: number;
  @IsOptional() @IsNumber() amount?: number;
  @IsOptional() @IsNumber() unitAmount?: number;
  @IsOptional() @IsBoolean() logicalValue?: boolean;
  @IsOptional() @IsString() dateValue?: string;
  @IsOptional() @IsString() externalReference?: string;
  @IsString() effectiveFrom: string;
  @IsOptional() @IsString() effectiveTo?: string;
  @IsOptional() @IsInt() @Min(1) installmentCount?: number;
  @IsOptional() @IsInt() @Min(1) installmentNumber?: number;
  @IsOptional() @IsString() documentReference?: string;
  @IsOptional() @IsString() notes?: string;
  @IsOptional() @IsEnum(PayrollInputStatus) status?: PayrollInputStatus;
}
