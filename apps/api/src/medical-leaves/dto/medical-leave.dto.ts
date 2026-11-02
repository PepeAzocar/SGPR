import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDate, IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { toDateOnly } from '../../common/utils/date-only.js';

const date = () => Transform(({ obj, key }) => toDateOnly((obj as Record<string, unknown>)[key]));
export const MODALITIES = ['ELECTRONICA', 'PAPEL'];
export const PROCESSING_TYPES = ['COMPIN', 'ISAPRE', 'MUTUAL', 'ISL', 'CCAF', 'EMPLEADOR', 'OTRA'];
export const PAYER_TYPES = ['CCAF', 'ISAPRE', 'FONASA', 'COMPIN', 'MUTUAL', 'ISL', 'EMPLEADOR', 'OTRA'];
export const REMUNERATION_TYPES = ['SUBSIDIO', 'EMPLEADOR', 'OTRO'];
export const PAYER_STATUSES = ['DETERMINADA', 'REQUIERE_RESOLUCION', 'RESUELTA'];
export const DOCUMENT_TYPES = ['LICENCIA', 'RESOLUCION', 'COMPROBANTE_TRAMITACION', 'LIQUIDACION', 'COMPROBANTE_PAGO', 'OTRO'];
export const ADMIN_STATUSES = ['REGISTRADA', 'RECIBIDA', 'EN_REVISION', 'TRAMITADA', 'PENDIENTE_RESOLUCION', 'AUTORIZADA', 'REDUCIDA', 'RECHAZADA', 'EN_APELACION', 'ANULADA'];
export const FINANCIAL_STATUSES = ['SIN_DERECHO', 'PENDIENTE_VALORIZACION', 'PROYECTADA', 'PENDIENTE_COBRO', 'PARCIALMENTE_RECUPERADA', 'TOTALMENTE_RECUPERADA', 'PAGADA_TRABAJADOR', 'OBSERVADA', 'INCOBRABLE', 'DIFERENCIA_EN_REVISION', 'DEVOLUCION_PENDIENTE', 'CERRADA'];
/** LM-8: componentes del importe que se concilian por separado. */
export const AMOUNT_COMPONENTS = ['PRINCIPAL', 'COTIZACIONES', 'REAJUSTES', 'INTERESES', 'OTRO'];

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
  /** LM-3b: continuación sin interrupción y por el mismo diagnóstico de otra licencia ('' la quita). */
  @IsOptional() @IsString() continuationOfId?: string;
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

/** LM-3: valorización (nueva versión). La variación del IPC se informa con su fuente (no se presume). */
export class ValuateDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
  @IsOptional() @Type(() => Number) @IsNumber({}, { message: 'Variación del IPC inválida' }) @Min(-50) @Max(100) ipcVariationPct?: number;
  @IsOptional() @IsString() @MinLength(3) @MaxLength(200) ipcSource?: string;
}

export const ECONOMIC_TYPES = ['RECONOCIMIENTO', 'RECHAZO', 'AJUSTE', 'RECUPERACION', 'REGULARIZACION', 'COSTO_EMPLEADOR'];
export class EconomicEntryDto {
  @IsIn(ECONOMIC_TYPES, { message: `Tipo: ${ECONOMIC_TYPES.join(', ')}` }) type: string;
  @IsDate({ message: 'Fecha inválida' }) @date() entryDate: Date;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Importe inválido' }) amount: number;
  @IsOptional() @IsString() @MaxLength(200) institutionName?: string;
  @IsOptional() @IsString() @MaxLength(120) reference?: string;
  @IsOptional() @IsString() documentId?: string;
  /** Naturaleza del aporte empresarial (COSTO_EMPLEADOR). */
  @IsOptional() @IsIn(['CARENCIA', 'DIFERENCIA_TOPE', 'OTRO']) category?: string;
  @IsOptional() @IsString() @MaxLength(500) basis?: string;
  @IsOptional() @IsString() @MaxLength(120) payrollReference?: string;
  /** Liquidación definitiva de Nómina que respalda el aporte efectivo. */
  @IsOptional() @IsString() payrollResultId?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  /** LM-8: componente del importe (por defecto PRINCIPAL). */
  @IsOptional() @IsIn(AMOUNT_COMPONENTS) component?: string;
  /** LM-8: tipo de aporte del catálogo (COSTO_EMPLEADOR). */
  @IsOptional() @IsString() @MaxLength(20) contributionTypeCode?: string;
}

export class EconomicReportQuery {
  @IsOptional() @IsIn(['legalEntity', 'employee', 'period', 'regime', 'payer', 'leaveType', 'nature']) groupBy?: string;
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) to?: string;
  @IsOptional() @IsString() employeeId?: string;
  @IsOptional() @IsString() laborRegimeId?: string;
  @IsOptional() @IsIn(PAYER_TYPES) payerType?: string;
  @IsOptional() @IsString() @MaxLength(40) financialStatus?: string;
}

/** LM-3b: obligación pactada del empleador (contrato, convenio, reglamento o política). */
export class EmployerPolicyDto {
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @IsString() laborRegimeId?: string;
  @IsOptional() @IsString() employeeId?: string;
  @IsOptional() @IsIn(['CARENCIA', 'COMPLEMENTO_TOPE', 'ANTICIPO_SUBSIDIO']) benefit?: string;
  /** LM-5A: alcance por entidad pagadora (vacío = cualquiera). */
  @IsOptional() @IsIn(PAYER_TYPES) payerType?: string;
  @IsOptional() @IsString() @MaxLength(200) payerName?: string;
  /** LM-7 (complemento): base cubierta (TOPE = diferencia por tope; TOTAL = brecha total) y porcentaje. */
  @IsOptional() @IsIn(['TOPE', 'TOTAL']) coverageBase?: string;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(100) coveragePct?: number;
  @IsOptional() @IsIn(['PAGA', 'NO_PAGA']) mode?: string;
  @IsOptional() @IsIn(['CONTRATO', 'CONVENIO_COLECTIVO', 'REGLAMENTO_INTERNO', 'POLITICA']) basisType?: string;
  @IsOptional() @IsString() @MaxLength(200) reference?: string;
  @IsOptional() @IsDate({ message: 'Vigencia desde inválida' }) @date() effectiveFrom?: Date;
  @IsOptional() @IsDate({ message: 'Vigencia hasta inválida' }) @date() effectiveTo?: Date;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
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

// ── LM-5B: Reintegros Institucionales ──────────────────────────────────
export const INSTITUTION_TYPES = ['CCAF', 'ISAPRE', 'FONASA', 'COMPIN', 'MUTUAL', 'ISL', 'OTRA'];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export class CreateReimbursementDto {
  @IsString() legalEntityId: string;
  @IsIn(INSTITUTION_TYPES, { message: `Tipo de institución: ${INSTITUTION_TYPES.join(', ')}` }) institutionType: string;
  @IsString() @MinLength(2) @MaxLength(200) institutionName: string;
  @IsDate({ message: 'Fecha de recepción inválida' }) @date() receiptDate: Date;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Monto inválido' }) @Min(0.01, { message: 'El monto debe ser positivo' }) amount: number;
  /** N.° de transferencia, depósito o comprobante de la entidad. */
  @IsString() @MinLength(1) @MaxLength(120) reference: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  // LM-8: datos bancarios y de contabilización.
  @IsOptional() @IsDate({ message: 'Fecha de contabilización inválida' }) @date() accountingDate?: Date;
  @IsOptional() @IsString() @MaxLength(120) bankName?: string;
  @IsOptional() @IsString() @MaxLength(40) bankAccount?: string;
  @IsOptional() @IsString() @MaxLength(60) operationNumber?: string;
  @IsOptional() @IsIn(['TRANSFERENCIA', 'DEPOSITO', 'CHEQUE', 'VALE_VISTA', 'OTRO']) paymentMethod?: string;
  @IsOptional() @IsString() @MaxLength(120) supportReference?: string;
}

export class ReimbursementAllocationDto {
  @IsString() leaveId: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Monto asignado inválido' }) amount: number;
  /** LM-8: componente del importe (por defecto PRINCIPAL). */
  @IsOptional() @IsIn(AMOUNT_COMPONENTS) component?: string;
  /** LM-8: monto informado por la entidad para esta licencia (si difiere, se registra la diferencia). */
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) informedAmount?: number;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class AllocateReimbursementDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => ReimbursementAllocationDto) allocations: ReimbursementAllocationDto[];
  /** Exige que la distribución cubra exactamente el saldo por conciliar. */
  @IsOptional() @IsBoolean() exact?: boolean;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class ListReimbursementsQuery {
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @IsIn(INSTITUTION_TYPES) institutionType?: string;
  @IsOptional() @Matches(DAY_RE) from?: string;
  @IsOptional() @Matches(DAY_RE) to?: string;
  @IsOptional() @IsIn(['SIN_ASIGNAR', 'EN_CONCILIACION', 'CONCILIADO', 'ANULADO']) status?: string;
}

export class CubeQuery {
  /** Dimensiones en orden de anidación, separadas por coma. */
  @IsOptional() @Matches(/^(legalEntity|institution|institutionType|employee|leave|period|financialStatus|regime|leaveType|gapCoverage)(,(legalEntity|institution|institutionType|employee|leave|period|financialStatus|regime|leaveType|gapCoverage))*$/, { message: 'Dimensiones inválidas' }) dimensions?: string;
  @IsOptional() @IsIn(['LICENCIA', 'RECONOCIMIENTO', 'RECEPCION']) dateBasis?: string;
  @IsOptional() @IsIn(['month', 'quarter', 'year']) granularity?: 'month' | 'quarter' | 'year';
  @IsOptional() @Matches(DAY_RE) from?: string;
  @IsOptional() @Matches(DAY_RE) to?: string;
  @IsOptional() @Matches(DAY_RE) compareFrom?: string;
  @IsOptional() @Matches(DAY_RE) compareTo?: string;
  /** Días hasta el vencimiento, desde el reconocimiento (o el término de la licencia si no hay). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(3650) dueDays?: number;
  /** Fecha de corte para la antigüedad. */
  @IsOptional() @Matches(DAY_RE) asOf?: string;
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @IsIn(INSTITUTION_TYPES) institutionType?: string;
  @IsOptional() @IsString() employeeId?: string;
  @IsOptional() @IsString() laborRegimeId?: string;
  @IsOptional() @IsString() @MaxLength(40) financialStatus?: string;
  @IsOptional() @IsIn(['projected', 'projectedRecoverable', 'recognized', 'recovered', 'pending', 'rejected', 'difference', 'contributions', 'gap', 'gapCap', 'gapCovered', 'contributionsPending', 'days', 'licences', 'label']) sort?: 'projected' | 'projectedRecoverable' | 'recognized' | 'recovered' | 'pending' | 'rejected' | 'difference' | 'contributions' | 'gap' | 'gapCap' | 'gapCovered' | 'contributionsPending' | 'days' | 'licences' | 'label';
  @IsOptional() @IsIn(['asc', 'desc']) dir?: 'asc' | 'desc';
  @IsOptional() @IsIn(['json', 'xlsx', 'csv']) format?: string;
}

// ── LM-8: Control Económico y Reembolsos ───────────────────────────────
export const DIFFERENCE_KINDS = ['MAYOR_PAGO', 'MENOR_PAGO', 'SIN_IDENTIFICAR', 'DEVOLUCION', 'REDONDEO', 'OTRO'];
export class DifferenceDto {
  @IsIn(DIFFERENCE_KINDS, { message: `Tipo de diferencia: ${DIFFERENCE_KINDS.join(', ')}` }) kind: string;
  @IsOptional() @IsString() leaveId?: string;
  @IsOptional() @IsIn(AMOUNT_COMPONENTS) component?: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01, { message: 'El monto de la diferencia debe ser positivo' }) amount: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) informedAmount?: number;
  @IsString() @MinLength(5, { message: 'Justifique la diferencia' }) @MaxLength(500) reason: string;
}
export class ResolveDifferenceDto {
  @IsIn(['JUSTIFICADA', 'RECHAZADA', 'ANULADA']) status: string;
  @IsString() @MinLength(5, { message: 'Indique la resolución' }) @MaxLength(500) resolution: string;
}
export class ReasonDto {
  @IsString() @MinLength(5, { message: 'Indique el motivo' }) @MaxLength(500) reason: string;
}
export class ReverseEntryDto extends ReasonDto {
  /** Corrección autorizada sobre un período de Nómina cerrado (requiere permiso de aprobación). */
  @IsOptional() @IsString() @MaxLength(500) approval?: string;
}
export class EconomicControlQuery {
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @Matches(DAY_RE) from?: string;
  @IsOptional() @Matches(DAY_RE) to?: string;
  @IsOptional() @IsIn(PAYER_TYPES) payerType?: string;
  @IsOptional() @IsString() @MaxLength(200) payerName?: string;
  @IsOptional() @IsString() staffCategoryId?: string;
  @IsOptional() @IsString() departmentId?: string;
  @IsOptional() @IsString() costCenterId?: string;
  @IsOptional() @IsString() employeeId?: string;
  @IsOptional() @IsIn(FINANCIAL_STATUSES) financialStatus?: string;
  @IsOptional() @Matches(DAY_RE) asOf?: string;
  @IsOptional() @IsIn(['leave', 'payer', 'period', 'costCenter', 'staffCategory', 'area', 'legalEntity', 'employee']) groupBy?: string;
  @IsOptional() @IsIn(['json', 'xlsx', 'csv']) format?: string;
}
export class ContributionTypeVersionDto {
  @IsString() @MinLength(3) @MaxLength(500) description: string;
  @IsIn(['LEGAL', 'CONTRACTUAL', 'CONVENIO', 'ADMINISTRATIVO']) basisType: string;
  @IsString() @MinLength(3) @MaxLength(500) basisReference: string;
  @IsOptional() @IsArray() @IsString({ each: true }) staffCategoryIds?: string[];
  @IsOptional() @IsString() @MaxLength(1000) conditions?: string;
  @IsOptional() @IsString() @MaxLength(1000) formula?: string;
  @IsIn(['CARENCIA', 'DIFERENCIA_TOPE', 'OTRO']) economicCategory: string;
  @IsOptional() @IsIn(['TOPE', 'BRECHA']) dimension?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) payrollConceptCodes?: string[];
  @IsBoolean() recoverable: boolean;
  @IsString() @MinLength(3) @MaxLength(500) recoverableBasis: string;
  @IsOptional() @IsString() @MaxLength(500) payrollTreatment?: string;
  @IsDate({ message: 'Vigencia desde inválida' }) @date() effectiveFrom: Date;
  @IsOptional() @IsDate() @date() effectiveTo?: Date;
  @IsOptional() @IsBoolean() validated?: boolean;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
  /** Proceso formal autorizado para afectar períodos de Nómina cerrados. */
  @IsOptional() @IsString() @MaxLength(500) retroactiveAuthorization?: string;
}
export class CreateContributionTypeDto extends ContributionTypeVersionDto {
  @Matches(/^[A-Z0-9-]{3,20}$/, { message: 'Código: 3 a 20 caracteres (mayúsculas, números o guion)' }) code: string;
  @IsString() @MinLength(3) @MaxLength(200) name: string;
}
export class DeactivateContributionTypeDto extends ReasonDto {
  @IsDate() @date() effectiveTo: Date;
  @IsOptional() @IsString() @MaxLength(500) retroactiveAuthorization?: string;
}
export class RecoveryTermDto {
  @IsOptional() @IsIn(PAYER_TYPES) payerType?: string;
  @IsDate() @date() issuedFrom: Date;
  @IsOptional() @IsDate() @date() issuedTo?: Date;
  @IsIn(['RECONOCIMIENTO', 'TERMINO_LICENCIA']) dueBase: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(24) monthOffset?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(31) dueDay?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(3650) daysAfter?: number;
  @IsString() @MinLength(5) @MaxLength(500) source: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}
