import { IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class PortalLoginDto {
  @IsString() @MaxLength(254) email!: string;
  @IsString() @MaxLength(200) password!: string;
}
export class PortalMfaDto { @IsString() @Matches(/^\d{6}$/, { message: 'El código tiene 6 dígitos' }) code!: string }
export class PortalRecoverDto { @IsString() @MaxLength(254) email!: string }
export class PortalResetDto {
  @IsString() @MinLength(20) @MaxLength(100) token!: string;
  @IsString() @MaxLength(200) password!: string;
}
export class PortalChangePasswordDto {
  @IsString() @MaxLength(200) currentPassword!: string;
  @IsString() @MaxLength(200) newPassword!: string;
}
export class PortalMfaDisableDto {
  @IsString() @MaxLength(200) password!: string;
  @IsString() @Matches(/^\d{6}$/) code!: string;
}

export class AbsenceRequestDto {
  @IsString() @MaxLength(30) typeCode!: string;
  @Matches(DAY, { message: 'Fecha inicial inválida (AAAA-MM-DD)' }) startDate!: string;
  @Matches(DAY, { message: 'Fecha final inválida (AAAA-MM-DD)' }) endDate!: string;
  @IsOptional() @IsString() @MaxLength(500) comment?: string;
  @IsOptional() @IsString() @MaxLength(40) legalEntityId?: string;
  @IsOptional() @IsString() @MaxLength(80) idempotencyKey?: string;
}
export class CommentDto { @IsOptional() @IsString() @MaxLength(1000) comment?: string }
export class DecisionDto {
  @IsIn(['APROBADA', 'RECHAZADA', 'OBSERVADA']) decision!: 'APROBADA' | 'RECHAZADA' | 'OBSERVADA';
  @IsOptional() @IsString() @MaxLength(1000) comment?: string;
}
export class ReasonDto { @IsString() @MinLength(5) @MaxLength(500) reason!: string }

export class IssueCertificateDto {
  @IsString() @MaxLength(20) typeCode!: string;
  @IsOptional() @IsString() @MaxLength(40) legalEntityId?: string;
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) fromPeriod?: string;
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) toPeriod?: string;
}
export class AdminIssueCertificateDto extends IssueCertificateDto { @IsString() @MaxLength(40) employeeId!: string }
export class VerifyDto { @IsOptional() @IsString() @Matches(/^[0-9a-fA-F]{64}$/, { message: 'SHA-256 inválido' }) sha256?: string }

export class AdminAbsenceRequestDto extends AbsenceRequestDto { @IsString() @MaxLength(40) employeeId!: string }

export class PactDto {
  @IsString() employeeId!: string;
  @IsString() contractId!: string;
  @Matches(DAY) agreedAt!: string;
  @Matches(DAY) validFrom!: string;
  @IsOptional() @Matches(DAY) validTo?: string;
  @IsString() documentId!: string;
}
export class CreditDto { @IsString() workRequestId!: string }

export class ProposalDto {
  @IsIn(['SALDO_INICIAL', 'AJUSTE_SALDO', 'RECONOCIMIENTO_ANIOS', 'OTORGAMIENTO_DIA_EMPRESA', 'FERIADO_COLECTIVO']) kind!: string;
  @IsOptional() @IsString() employeeId?: string;
  @IsString() legalEntityId!: string;
  @IsString() @MinLength(10) @MaxLength(500) reason!: string;
  @IsOptional() @IsString() documentId?: string;
  @IsOptional() @IsNumber() days?: number;
  @IsOptional() @Matches(DAY) effectiveDate?: string;
  @IsOptional() @IsNumber() previousYears?: number;
  @IsOptional() @Matches(DAY) startDate?: string;
  @IsOptional() @Matches(DAY) endDate?: string;
}
export class ProposalDecisionDto {
  @IsBoolean() approve!: boolean;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class HolidayDto {
  @Matches(DAY) date!: string;
  @IsString() @MinLength(3) @MaxLength(150) name!: string;
  @IsString() @MinLength(3) @MaxLength(200) legalBasis!: string;
}
export class CalendarValidateDto { @IsOptional() @IsString() @MaxLength(500) notes?: string }

export class CompanyConfigDto {
  @IsBoolean() extremeZone!: boolean;
  @IsBoolean() art74Applies!: boolean;
  @IsBoolean() advanceAllowed!: boolean;
  @IsInt() @Min(0) @Max(90) minNoticeDays!: number;
}

export class NormVersionDto {
  @IsString() @MaxLength(60) code!: string;
  @IsOptional() @IsNumber() numericValue?: number | null;
  @IsString() @MaxLength(80) article!: string;
  @IsString() @MaxLength(200) sourceName!: string;
  @IsOptional() @IsString() @MaxLength(300) sourceUrl?: string;
  @Matches(DAY) effectiveFrom!: string;
  @IsIn(['VIGENTE', 'POR_VALIDAR']) status!: string;
  @IsOptional() @IsString() @MaxLength(800) notes?: string;
}

export class ValuationQueryDto {
  @Matches(DAY) terminationDate!: string;
  @IsOptional() @IsString() legalEntityId?: string;
}
