import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsInt, IsNumberString, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const ORG_TYPES = ['SINDICATO', 'ASOCIACION_FUNCIONARIOS', 'ASOCIACION_GREMIAL'] as const;

export class UnionOrganizationDto {
  @IsString() @MinLength(1) @MaxLength(30) code: string;
  @IsString() @MinLength(2) @MaxLength(200) name: string;
  @IsIn(ORG_TYPES) organizationType: string;
  @IsOptional() @IsString() @MaxLength(12) rut?: string;
  @Matches(DAY_RE, { message: 'Vigencia desde inválida (AAAA-MM-DD)' }) effectiveFrom: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @Matches(DAY_RE) effectiveTo?: string | null;
  /** Concepto de descuento propio; si se omite se crea SIN_<código>. */
  @IsOptional() @IsString() conceptId?: string;
  @IsOptional() @IsString() bankId?: string;
  @IsOptional() @IsString() @MaxLength(30) bankAccountNumber?: string;
  @IsOptional() @IsString() @MaxLength(12) bankAccountHolderRut?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) legalEntityIds?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) laborRegimeIds?: string[];
}

export class UpdateUnionOrganizationDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(200) name?: string;
  @IsOptional() @IsString() @MaxLength(12) rut?: string;
  @IsOptional() @IsIn(['ACTIVE', 'INACTIVE']) status?: 'ACTIVE' | 'INACTIVE';
  @IsOptional() @Matches(DAY_RE) effectiveFrom?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @Matches(DAY_RE) effectiveTo?: string | null;
  @IsOptional() @IsString() bankId?: string;
  @IsOptional() @IsString() @MaxLength(30) bankAccountNumber?: string;
  @IsOptional() @IsString() @MaxLength(12) bankAccountHolderRut?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) legalEntityIds?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) laborRegimeIds?: string[];
  @IsString() @MinLength(5, { message: 'Indique el motivo de la modificación (mínimo 5 caracteres)' }) @MaxLength(300) reason: string;
}

export class UnionFeeDto {
  @IsOptional() @IsIn(['ORDINARIA', 'EXTRAORDINARIA']) feeKind?: string;
  @IsIn(['PESOS', 'PORCENTAJE', 'UF']) feeType: string;
  @IsNumberString({}, { message: 'Valor de la cuota inválido' }) value: string;
  @IsOptional() @IsIn(['IMPONIBLE', 'IMPONIBLE_TOPADO', 'SUELDO_BASE', 'TOTAL_HABERES']) percentageBase?: string;
  @IsOptional() @IsIn(['PROPORCIONAL', 'COMPLETA', 'SIN_COBRO']) partialMonthRule?: string;
  @IsOptional() @IsIn(['FIN_PERIODO', 'INICIO_PERIODO']) ufValuationDate?: string;
  @Matches(DAY_RE, { message: 'Vigencia desde inválida (AAAA-MM-DD)' }) effectiveFrom: string;
  @IsOptional() @Matches(DAY_RE) effectiveTo?: string;
  @IsString() @MinLength(3, { message: 'Indique la referencia del documento que aprueba la cuota' }) @MaxLength(300) approvalReference: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class CloseFeeDto {
  @Matches(DAY_RE) effectiveTo: string;
}

export class EligibilityRuleDto {
  @IsString() laborRegimeId: string;
  @IsIn(ORG_TYPES) organizationType: string;
  @IsOptional() @IsString() employerNature?: string | null;
  @IsOptional() @IsString() contractTypeId?: string | null;
  @IsOptional() @IsBoolean() allowed?: boolean;
  @IsOptional() @IsBoolean() singleActivePolicy?: boolean;
  @IsString() @MinLength(3) @MaxLength(500) legalBasis: string;
  @IsOptional() @IsBoolean() validated?: boolean;
  @Matches(DAY_RE) effectiveFrom: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @Matches(DAY_RE) effectiveTo?: string | null;
}

export class BenefitRequirementDto {
  @IsString() @MinLength(1) @MaxLength(30) code: string;
  @IsString() @MinLength(2) @MaxLength(150) name: string;
  @IsOptional() @IsString() organizationId?: string | null;
  @IsOptional() @IsIn(ORG_TYPES) organizationType?: string | null;
  @Type(() => Number) @IsInt() @Min(1) @Max(600) requiredMonths: number;
  @IsIn(['CONTINUA', 'ACUMULADA']) seniorityMode: string;
  @IsOptional() @IsIn(['ACTIVE', 'INACTIVE']) status?: 'ACTIVE' | 'INACTIVE';
  @Matches(DAY_RE) effectiveFrom: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @Matches(DAY_RE) effectiveTo?: string | null;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class AffiliationDto {
  @IsString() contractId: string;
  @IsString() organizationId: string;
  @Matches(DAY_RE, { message: 'Fecha de afiliación inválida (AAAA-MM-DD)' }) effectiveFrom: string;
  /** Vigencia hasta; por omisión abierta (9999-12-31). */
  @IsOptional() @Matches(DAY_RE) effectiveTo?: string;
  @IsString() @MinLength(5, { message: 'Indique el motivo o antecedente (mínimo 5 caracteres)' }) @MaxLength(300) reason: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class DisaffiliationDto {
  /** Fecha efectiva de la desafiliación: desde ese día deja de aplicarse el descuento. */
  @Matches(DAY_RE, { message: 'Fecha de desafiliación inválida (AAAA-MM-DD)' }) effectiveDate: string;
  @IsString() @MinLength(5, { message: 'Indique el motivo (mínimo 5 caracteres)' }) @MaxLength(300) reason: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class AnnulDto {
  @IsString() @MinLength(5, { message: 'Indique el motivo de la anulación (mínimo 5 caracteres)' }) @MaxLength(300) reason: string;
}

export class CorrectAffiliationDto {
  @IsOptional() @Matches(DAY_RE) effectiveFrom?: string;
  @IsOptional() @Matches(DAY_RE) effectiveTo?: string;
  @IsOptional() @IsString() organizationId?: string;
  @IsString() @MinLength(5, { message: 'Indique el motivo de la corrección (mínimo 5 caracteres)' }) @MaxLength(300) reason: string;
}

export class RemittanceDto {
  @IsString() organizationId: string;
  @IsString() legalEntityId: string;
  @Type(() => Number) @IsInt() @Min(2000) @Max(2100) periodYear: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(12) periodMonth: number;
  @IsNumberString() amount: string;
  @Matches(DAY_RE) transferDate: string;
  @IsString() @MinLength(1) @MaxLength(120) reference: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class UnionQuery {
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @IsString() organizationId?: string;
  @IsOptional() @IsIn(ORG_TYPES) organizationType?: string;
  @IsOptional() @IsString() employeeId?: string;
  @IsOptional() @IsString() laborRegimeId?: string;
  @IsOptional() @IsString() contractId?: string;
  @IsOptional() @IsString() status?: string;
  @IsOptional() @IsString() eventType?: string;
  @IsOptional() @Matches(DAY_RE) date?: string;
  @IsOptional() @Type(() => Number) @IsInt() year?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(12) month?: number;
  @IsOptional() @Type(() => Number) @IsInt() minMonths?: number;
  @IsOptional() @Type(() => Number) @IsInt() maxMonths?: number;
  @IsOptional() @IsIn(['CUMPLE', 'NO_CUMPLE']) waiting?: string;
  @IsOptional() @IsNumberString() minAmount?: string;
  @IsOptional() @IsNumberString() maxAmount?: string;
  @IsOptional() @IsIn(['AFILIADOS', 'HISTORIAL', 'DESAFILIACIONES', 'ANTIGUEDAD', 'CUOTAS', 'TOTALES', 'CONCILIACION']) report?: string;
  @IsOptional() @IsIn(['json', 'xlsx']) format?: string;
}
