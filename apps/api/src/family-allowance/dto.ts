import { IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';

const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const RELATIONSHIPS = ['CONYUGE', 'CONVIVIENTE_CIVIL', 'HIJO', 'HIJASTRO', 'NIETO', 'BISNIETO', 'MADRE_VIUDA', 'ASCENDIENTE', 'MENOR_A_CARGO', 'OTRO'] as const;
export const MEMBER_STATUS = ['REGISTRADO', 'RECONOCIDA', 'PAGO_AUTORIZADO', 'EXTINGUIDA'] as const;
export const CHARGE_TYPES = ['SIMPLE', 'DOBLE', 'MATERNAL'] as const;

export class FamilyMemberDto {
  @IsOptional() @IsString() @MaxLength(12) run?: string;
  @IsString() @MaxLength(120) firstNames: string;
  @IsString() @MaxLength(120) lastNames: string;
  @IsOptional() @Matches(DAY) birthDate?: string;
  @IsOptional() @IsIn(['F', 'M']) sex?: string;
  @IsIn(RELATIONSHIPS) relationship: string;
  @IsOptional() @IsIn(CHARGE_TYPES) chargeType?: string;
  @IsOptional() @IsIn(MEMBER_STATUS) status?: string;
  @Matches(DAY) validFrom: string;
  @IsOptional() @Matches(DAY) recognitionFrom?: string;
  @IsOptional() @Matches(DAY) recognitionTo?: string;
  @IsOptional() @IsString() @MaxLength(120) administeringEntity?: string;
  @IsOptional() @IsString() @MaxLength(200) recognitionDocument?: string;
  @IsOptional() @Matches(DAY) authorizedAt?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class UpdateFamilyMemberDto {
  @IsOptional() @IsString() @MaxLength(12) run?: string;
  @IsOptional() @IsString() @MaxLength(120) firstNames?: string;
  @IsOptional() @IsString() @MaxLength(120) lastNames?: string;
  @IsOptional() @Matches(DAY) birthDate?: string;
  @IsOptional() @IsIn(['F', 'M']) sex?: string;
  @IsOptional() @IsIn(RELATIONSHIPS) relationship?: string;
  @IsOptional() @IsIn(CHARGE_TYPES) chargeType?: string;
  @IsOptional() @IsIn(MEMBER_STATUS.filter((s) => s !== 'EXTINGUIDA')) status?: string;
  @IsOptional() @Matches(DAY) recognitionFrom?: string;
  @IsOptional() @Matches(DAY) recognitionTo?: string;
  @IsOptional() @IsString() @MaxLength(120) administeringEntity?: string;
  @IsOptional() @IsString() @MaxLength(200) recognitionDocument?: string;
  @IsOptional() @Matches(DAY) authorizedAt?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsString() @MaxLength(500) reason: string;
}

export class ExtinguishDto {
  @Matches(DAY) date: string;
  @IsString() @MaxLength(300) reason: string;
}

export class TemplateDto {
  @Matches(/^[A-Z0-9_]{3,40}$/) code: string;
  @IsString() @MaxLength(150) name: string;
  @IsIn(['CONSOLIDADO', 'DETALLE']) layout: 'CONSOLIDADO' | 'DETALLE';
  @IsOptional() @IsInt() @Min(1) sheet?: number;
  @IsOptional() @IsInt() @Min(1) headerRow?: number;
  @IsObject() columns: Record<string, string | string[]>;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class ImportDto {
  @IsString() templateId: string;
  @Matches(PERIOD) payPeriod: string;
  @IsOptional() @IsString() legalEntityId?: string;
}

export class RowQuery {
  @IsOptional() @IsString() q?: string;
  @IsOptional() @IsIn(['VALIDO', 'OBSERVADO', 'RECHAZADO']) classification?: string;
  @IsOptional() @IsString() issue?: string;
  @IsOptional() @IsIn(['PENDIENTE', 'APROBADO', 'EXCLUIDO']) approvalStatus?: string;
  @IsOptional() @IsInt() @Min(1) page?: number;
  @IsOptional() @IsIn(['json', 'xlsx']) format?: string;
}

export class PrepareRowDto {
  @IsOptional() @IsString() @MaxLength(12) employeeRun?: string;
  @IsOptional() @Matches(PERIOD) originPeriod?: string;
  @IsOptional() @Matches(PERIOD) payPeriod?: string;
  @IsOptional() @IsIn(CHARGE_TYPES) chargeType?: string;
  @IsOptional() @IsInt() @Min(0) chargesCount?: number;
  @IsOptional() @IsIn(['NORMAL', 'RETROACTIVO', 'REGULARIZACION']) movementType?: string;
  @IsString() @MaxLength(500) reason: string;
}

export class ReasonDto { @IsString() @MaxLength(500) reason: string }

export class PeriodQuery {
  @IsOptional() @Matches(PERIOD) period?: string;
  @IsOptional() @Matches(PERIOD) from?: string;
  @IsOptional() @Matches(PERIOD) to?: string;
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @IsString() staffCategoryId?: string;
  @IsOptional() @IsString() costCenterId?: string;
  @IsOptional() @IsString() departmentId?: string;
  @IsOptional() @IsString() employeeId?: string;
  @IsOptional() @IsIn(['json', 'xlsx']) format?: string;
}

export class DirectPaymentDto {
  @Matches(PERIOD) period: string;
  @IsOptional() @IsArray() @IsString({ each: true }) employeeIds?: string[];
  @IsString() @MaxLength(500) reason: string;
}

export class CaseUpdateDto {
  @IsOptional() @IsString() @MaxLength(150) responsible?: string;
  @IsOptional() @IsIn(['ABIERTO', 'EN_REVISION', 'RESUELTO', 'CERRADO']) status?: string;
  @IsOptional() @IsString() @MaxLength(1000) resolution?: string;
  @IsOptional() @IsArray() documents?: Array<{ name: string; reference?: string }>;
}

export class CompensationDto {
  @IsOptional() @IsString() legalEntityId?: string;
  @Matches(PERIOD) period: string;
  @IsNumber() amount: number;
  @IsString() @MaxLength(120) mechanism: string;
  @IsOptional() @IsString() @MaxLength(200) document?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}
