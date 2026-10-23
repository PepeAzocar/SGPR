import { Transform, Type } from 'class-transformer';
import { IsDate, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { toDateOnly } from '../../common/utils/date-only.js';

const date = () => Transform(({ obj, key }) => toDateOnly((obj as Record<string, unknown>)[key]));
export const MODALITIES = ['ELECTRONICA', 'PAPEL'];
export const PROCESSING_TYPES = ['COMPIN', 'ISAPRE', 'MUTUAL', 'ISL', 'CCAF', 'EMPLEADOR', 'OTRA'];
export const PAYER_TYPES = ['CCAF', 'ISAPRE', 'FONASA', 'COMPIN', 'MUTUAL', 'ISL', 'EMPLEADOR', 'OTRA'];
export const REMUNERATION_TYPES = ['SUBSIDIO', 'EMPLEADOR', 'OTRO'];
export const PAYER_STATUSES = ['DETERMINADA', 'REQUIERE_RESOLUCION', 'RESUELTA'];
export const DOCUMENT_TYPES = ['LICENCIA', 'RESOLUCION', 'COMPROBANTE_TRAMITACION', 'LIQUIDACION', 'COMPROBANTE_PAGO', 'OTRO'];
export const ADMIN_STATUSES = ['REGISTRADA', 'RECIBIDA', 'EN_REVISION', 'TRAMITADA', 'PENDIENTE_RESOLUCION', 'AUTORIZADA', 'REDUCIDA', 'RECHAZADA', 'EN_APELACION', 'ANULADA'];
export const FINANCIAL_STATUSES = ['SIN_DERECHO', 'PENDIENTE_VALORIZACION', 'PROYECTADA', 'PENDIENTE_COBRO', 'PARCIALMENTE_RECUPERADA', 'TOTALMENTE_RECUPERADA', 'PAGADA_TRABAJADOR', 'OBSERVADA', 'INCOBRABLE'];

/**
 * Institución de salud, entidad tramitadora, entidad pagadora y responsable de remuneraciones
 * no se reciben del operador: se determinan desde los antecedentes de GPR (LM-2).
 */
export class MedicalLeaveBody {
  @IsOptional() @IsString() contractId?: string;
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9-]{3,30}$/, { message: 'Número de licencia: 3 a 30 caracteres (letras, números o guion)' }) leaveNumber?: string;
  @IsOptional() @IsString() leaveTypeCode?: string;
  @IsOptional() @IsIn(MODALITIES, { message: 'Modalidad ELECTRONICA o PAPEL' }) modality?: string;
  @IsOptional() @IsDate({ message: 'Fecha de emisión inválida' }) @date() issueDate?: Date;
  @IsOptional() @IsDate({ message: 'Inicio del reposo inválido' }) @date() startDate?: Date;
  @IsOptional() @IsDate({ message: 'Término del reposo inválido' }) @date() endDate?: Date;
  @IsOptional() @IsString() @MaxLength(200) professionalName?: string;
  @IsOptional() @IsString() @MaxLength(120) professionalProfession?: string;
  @IsOptional() @IsString() @MaxLength(30) professionalIdentification?: string;
  @IsOptional() @IsString() @MaxLength(60) professionalRegistry?: string;
  @IsOptional() @IsString() @MaxLength(60) resolutionNumber?: string;
  @IsOptional() @IsDate() @date() resolutionDate?: Date;
  @IsOptional() @IsString() @MaxLength(1000) resolutionNotes?: string;
  @IsOptional() @IsString() @MaxLength(1000) observations?: string;
  /** Justificación de una superposición con otra licencia vigente (resolución administrativa). */
  @IsOptional() @IsString() @MaxLength(500) overlapResolution?: string;
}

export class CreateMedicalLeaveDto extends MedicalLeaveBody {
  /** Opcional: se obtiene del contrato vigente al inicio del reposo cuando es único. */
  @IsOptional() @IsString() legalEntityId?: string;
  @IsString() employeeId: string;
  @IsString() declare leaveNumber: string;
  @IsString() declare leaveTypeCode: string;
  @IsIn(MODALITIES, { message: 'Modalidad ELECTRONICA o PAPEL' }) declare modality: string;
  @IsDate({ message: 'Fecha de emisión inválida' }) @date() declare issueDate: Date;
  @IsDate({ message: 'Inicio del reposo inválido' }) @date() declare startDate: Date;
  @IsDate({ message: 'Término del reposo inválido' }) @date() declare endDate: Date;
}

export class UpdateMedicalLeaveDto extends MedicalLeaveBody {
  @IsString() @MinLength(5, { message: 'Indique el motivo de la modificación (mínimo 5 caracteres)' }) @MaxLength(300) reason: string;
}

/** Antecedentes y determinación para el formulario (sin registrar). */
export class DeterminationQuery {
  @IsString() employeeId: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Inicio del reposo inválido' }) startDate: string;
  @IsOptional() @IsString() leaveTypeCode?: string;
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @IsString() contractId?: string;
}

/** Resolución autorizada: solo completa lo que la determinación automática no pudo resolver. */
export class ResolvePayerDto {
  @IsOptional() @IsIn(PROCESSING_TYPES) processingInstitutionType?: string;
  @IsOptional() @IsString() @MaxLength(200) processingInstitutionName?: string;
  @IsOptional() @IsIn(PAYER_TYPES) payerType?: string;
  @IsOptional() @IsString() @MaxLength(200) payerName?: string;
  @IsOptional() @IsIn(REMUNERATION_TYPES) remunerationResponsible?: string;
  @IsString() @MinLength(10, { message: 'Fundamente la resolución (mínimo 10 caracteres)' }) @MaxLength(500) reason: string;
}

export class AnnulMedicalLeaveDto {
  @IsString() @MinLength(5, { message: 'Indique el motivo de la anulación (mínimo 5 caracteres)' }) @MaxLength(500) reason: string;
}

export class UploadDocumentDto {
  @IsIn(DOCUMENT_TYPES, { message: `Tipo de documento: ${DOCUMENT_TYPES.join(', ')}` }) documentType: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class ListMedicalLeavesQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize?: number;
  @IsOptional() @IsIn(['startDate', 'endDate', 'issueDate', 'days', 'leaveNumber', 'createdAt']) sort?: string;
  @IsOptional() @IsIn(['asc', 'desc']) dir?: 'asc' | 'desc';
  /** RUT, nombre o número de licencia. */
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @IsString() employeeId?: string;
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @IsString() healthInstitutionId?: string;
  @IsOptional() @IsIn(PAYER_TYPES) payerType?: string;
  @IsOptional() @IsIn(PROCESSING_TYPES) processingInstitutionType?: string;
  @IsOptional() @IsIn(PAYER_STATUSES) payerStatus?: string;
  @IsOptional() @IsIn(ADMIN_STATUSES) adminStatus?: string;
  @IsOptional() @IsIn(FINANCIAL_STATUSES) financialStatus?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) to?: string;
  @IsOptional() @IsIn(['true', 'false']) includeAnnulled?: string;
}
