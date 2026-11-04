import { IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';

const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const RECOGNITION_STATUS = ['EN_TRAMITE', 'VIGENTE', 'SUSPENDIDA', 'EXTINGUIDA', 'RECHAZADA'] as const;
export const VALUATION_TYPES = ['SIMPLE', 'DUPLO', 'MATERNAL'] as const;
export const CONDITION_KINDS = ['ESTUDIANTE', 'INVALIDEZ', 'VIVIR_A_EXPENSAS', 'TRAMO', 'AUC_VIGENTE', 'EMBARAZO'] as const;

/** gp_grupo_familiar: registro del integrante (independiente del derecho a pago). */
export class FamilyMemberDto {
  @IsOptional() @IsString() @MaxLength(12) run?: string;
  @IsString() @MaxLength(100) firstNames: string;
  @IsString() @MaxLength(60) paternalLastName: string;
  @IsOptional() @IsString() @MaxLength(60) maternalLastName?: string;
  @IsOptional() @Matches(DAY) birthDate?: string;
  @IsOptional() @IsString() @MaxLength(20) sex?: string;
  @IsString() @MaxLength(10) relationshipCode: string;
  @Matches(DAY) bondFrom: string;
  @IsOptional() @Matches(DAY) bondTo?: string;
  @IsOptional() @IsString() observations?: string;
}

export class UpdateFamilyMemberDto {
  @IsOptional() @IsString() @MaxLength(12) run?: string;
  @IsOptional() @IsString() @MaxLength(100) firstNames?: string;
  @IsOptional() @IsString() @MaxLength(60) paternalLastName?: string;
  @IsOptional() @IsString() @MaxLength(60) maternalLastName?: string;
  @IsOptional() @Matches(DAY) birthDate?: string;
  @IsOptional() @IsString() @MaxLength(20) sex?: string;
  @IsOptional() @IsString() @MaxLength(10) relationshipCode?: string;
  @IsOptional() @Matches(DAY) bondFrom?: string;
  @IsOptional() @IsString() observations?: string;
  @IsString() @MaxLength(500) reason: string;
}

export class ExtinguishDto {
  @Matches(DAY) date: string;
  @IsString() @MaxLength(300) reason: string;
}

/** gp_carga_reconocimiento: reconocimiento legal y autorización de pago. */
export class RecognitionDto {
  @IsIn(['CCAF', 'IPS', 'OTRA']) administeringEntityType: 'CCAF' | 'IPS' | 'OTRA';
  @IsOptional() @IsString() ccafId?: string;
  @IsOptional() @IsString() @MaxLength(150) administeringEntityName?: string;
  @IsString() @MaxLength(2) causanteTypeCode: string;
  @IsOptional() @IsString() @MaxLength(20) benefitType?: string;
  @IsOptional() @IsIn(VALUATION_TYPES) valuationType?: string;
  @IsOptional() @IsString() @MaxLength(60) resolutionFolio?: string;
  @IsOptional() @Matches(DAY) resolutionDate?: string;
  @Matches(DAY) rightFrom: string;
  @IsOptional() @Matches(DAY) rightTo?: string;
  @IsOptional() @IsIn(RECOGNITION_STATUS) status?: string;
  @IsOptional() @IsBoolean() paymentAuthorized?: boolean;
  @IsOptional() @Matches(DAY) paymentFrom?: string;
  @IsOptional() @IsString() documentId?: string;
  @IsOptional() @IsString() notes?: string;
}

export class UpdateRecognitionDto {
  @IsOptional() @IsIn(RECOGNITION_STATUS) status?: string;
  @IsOptional() @IsBoolean() paymentAuthorized?: boolean;
  @IsOptional() @Matches(DAY) paymentFrom?: string;
  @IsOptional() @Matches(DAY) rightTo?: string;
  @IsOptional() @IsString() @MaxLength(60) resolutionFolio?: string;
  @IsOptional() @Matches(DAY) resolutionDate?: string;
  @IsOptional() @IsIn(VALUATION_TYPES) valuationType?: string;
  @IsOptional() @IsString() documentId?: string;
  @IsOptional() @IsString() notes?: string;
  @IsString() @MaxLength(500) reason: string;
}

/** gp_carga_condicion: acreditaciones y tramo. */
export class ConditionDto {
  @IsIn(CONDITION_KINDS) kind: string;
  @IsOptional() @IsString() familyMemberId?: string;
  @Matches(DAY) validFrom: string;
  @IsOptional() @Matches(DAY) validTo?: string;
  @IsOptional() @IsIn(['A', 'B', 'C', 'D']) tramo?: string;
  @IsOptional() @IsNumber() averageIncome?: number;
  @IsOptional() @IsString() @MaxLength(200) source?: string;
  @IsOptional() @IsString() documentId?: string;
  @IsOptional() @IsString() notes?: string;
}

export class DocumentDto {
  @IsIn(['RESOLUCION', 'CERTIFICADO_ALUMNO_REGULAR', 'CERTIFICADO_INVALIDEZ', 'DECLARACION_EXPENSAS', 'CERTIFICADO_NACIMIENTO', 'ACREDITACION_TRAMO', 'CERTIFICADO_AUC', 'CERTIFICADO_EMBARAZO', 'OTRO']) documentType: string;
  @IsOptional() @IsString() familyMemberId?: string;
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
  @IsOptional() @IsString() ccafId?: string;
  @IsOptional() @IsString() @MaxLength(150) entityName?: string;
  @IsOptional() @IsString() @MaxLength(12) employerRut?: string;
  @IsOptional() @IsString() observations?: string;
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
  @IsOptional() @IsIn(VALUATION_TYPES) valuationType?: string;
  @IsOptional() @IsInt() @Min(0) chargesCount?: number;
  @IsOptional() @IsIn(['NORMAL', 'RETROACTIVO', 'REGULARIZACION']) movementType?: string;
  @IsString() @MaxLength(500) reason: string;
}

export class ReasonDto { @IsString() @MaxLength(500) reason: string }

export class ExceptionDto {
  @IsString() @MaxLength(500) reason: string;
  /** Obligatorio para excolaboradores: EMPLEADOR (se liquida) o ENTIDAD (lo paga la entidad; no se imputa). */
  @IsOptional() @IsIn(['EMPLEADOR', 'ENTIDAD']) payer?: 'EMPLEADOR' | 'ENTIDAD';
  /** Respaldo de la autorización (obligatorio para imputar a un excolaborador o regularizar un período ya pagado). */
  @IsOptional() @IsString() @MaxLength(200) authorizationRef?: string;
}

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
