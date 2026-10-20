import { IsBoolean, IsDateString, IsInt, IsNumber, IsOptional, IsString, Max, Min } from 'class-validator';
export class CreateOvertimeValuationRuleDto {
  @IsString() name!: string;
  @IsOptional() @IsString() laborRegimeId?: string;
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @IsInt() @Min(1) weeklyHours?: number;
  @IsNumber() @Min(0.0001) monthlyDivisor!: number;
  @IsNumber() @Min(0) @Max(1000) surchargePercent!: number;
  @IsDateString() effectiveFrom!: string;
  @IsOptional() @IsDateString() effectiveTo?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
