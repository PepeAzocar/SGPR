import { IsBoolean, IsEnum, IsIn, IsNumber, IsOptional, IsString, Length, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { ContributionMode, PensionProductType } from '../../generated/prisma/enums.js';

const REGIMES = ['A', 'B'];
const FUNDS = ['A', 'B', 'C', 'D', 'E'];
const CURRENCIES = ['CLP', 'UF'];

/** Alta de producto de ahorro. Las fechas llegan como texto y el servicio las valida como días civiles exactos. */
export class CreateEmployeePensionSavingDto {
  @IsString() employeeId: string;
  @IsEnum(PensionProductType) productType: PensionProductType;
  @IsString() institutionId: string;
  @IsOptional() @IsIn(REGIMES) taxRegime?: string;
  @IsEnum(ContributionMode) contributionMode: ContributionMode;
  @IsOptional() @IsNumber() @Min(0) amount?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(100) percentage?: number;
  @IsOptional() @IsIn(CURRENCIES) currency?: string;
  @IsOptional() @IsIn(FUNDS) fundType?: string;
  @IsString() effectiveFrom: string;
  @IsOptional() @IsBoolean() payrollDeduction?: boolean;
  @IsOptional() @IsString() @MaxLength(50) contractNumber?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

/** Corrección auditada: motivo obligatorio; null limpia el valor o reabre la vigencia. */
export class CorrectEmployeePensionSavingDto {
  @IsString() @Length(10, 500) reason: string;
  @IsOptional() @IsString() institutionId?: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsIn(REGIMES) taxRegime?: string | null;
  @IsOptional() @IsEnum(ContributionMode) contributionMode?: ContributionMode;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsNumber() @Min(0) amount?: number | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsNumber() @Min(0) @Max(100) percentage?: number | null;
  @IsOptional() @IsIn(CURRENCIES) currency?: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsIn(FUNDS) fundType?: string | null;
  @IsOptional() @IsString() effectiveFrom?: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() effectiveTo?: string | null;
  @IsOptional() @IsBoolean() payrollDeduction?: boolean;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(50) contractNumber?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(500) notes?: string | null;
}

export class ReasonDto {
  @IsString() @Length(10, 500) reason: string;
}

/** Suspensión o reactivación desde una fecha: conserva la historia anterior como tramo propio. */
export class StatusChangeDto extends ReasonDto {
  @IsString() from: string;
}

/** Simulación aislada del régimen tributario: no escribe liquidaciones ni antecedentes. */
export class SimulateRegimeDto {
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'Período inválido (use AAAA-MM)' }) period: string;
  @IsIn(REGIMES) taxRegime: string;
}
