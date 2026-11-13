import { IsArray, IsBoolean, IsEnum, IsIn, IsNumber, IsOptional, IsString, MaxLength, IsInt } from 'class-validator';
import {
  ConceptCategory,
  ConceptType,
  PayrollConceptCalculationMode,
  PayrollConceptInputMode,
} from '../../generated/prisma/enums.js';

/** CT-HAB-01: catálogos de familia y formato de cálculo de haberes. */
export const CALC_FORMATS = ['F01', 'F02', 'F03', 'F04', 'F05', 'F06', 'F07', 'F08', 'F09', 'F10'] as const;
export const CALC_FAMILIES = ['REMUNERACION_FIJA', 'REMUNERACION_OCASIONAL', 'REMUNERACION_CONDICIONADA', 'REMUNERACION_VARIABLE', 'NO_REMUNERACIONAL', 'AJUSTE_RETROACTIVO'] as const;

export class CreatePayrollConceptDto {
  @IsString() code: string;
  @IsString() name: string;
  @IsOptional() @IsString() description?: string;
  @IsEnum(ConceptType) type: ConceptType;
  @IsEnum(ConceptCategory) category: ConceptCategory;
  @IsOptional() @IsBoolean() isSystem?: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsEnum(PayrollConceptInputMode) inputMode?: PayrollConceptInputMode;
  @IsOptional() @IsEnum(PayrollConceptCalculationMode) calculationMode?: PayrollConceptCalculationMode;
  @IsOptional() @IsBoolean() allowsManualInput?: boolean;
  @IsOptional() @IsBoolean() allowsInstallments?: boolean;
  @IsOptional() @IsBoolean() requiresValidity?: boolean;
  @IsOptional() @IsBoolean() pensionTaxable?: boolean;
  @IsOptional() @IsBoolean() healthTaxable?: boolean;
  @IsOptional() @IsBoolean() afcTaxable?: boolean;
  @IsOptional() @IsBoolean() incomeTaxable?: boolean;
  @IsOptional() @IsString() debitAccount?: string;
  @IsOptional() @IsString() creditAccount?: string;
  @IsOptional() @IsString() clearingAccount?: string;
  @IsOptional() @IsBoolean() requiresCostCenter?: boolean;
  @IsOptional() @IsBoolean() budgetControlled?: boolean;
  @IsOptional() @IsNumber() budgetAmount?: number;
  @IsOptional() @IsString() effectiveFrom?: string;
  @IsOptional() @IsString() effectiveTo?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) laborRegimeIds?: string[];
  // CONC-001: definición administrativa y Clase de Datos relacionada.
  @IsOptional() @IsIn(['MENSUAL', 'TRIMESTRAL', 'SEMESTRAL', 'ANUAL', 'EVENTUAL']) periodicity?: string;
  @IsOptional() @IsIn(['LEGAL', 'CONTRACTUAL', 'CONVENIO_COLECTIVO', 'POLITICA_INSTITUCIONAL']) benefitOrigin?: string;
  @IsOptional() @IsString() @MaxLength(300) legalInstrument?: string;
  @IsOptional() @IsString() @MaxLength(150) responsible?: string;
  @IsOptional() @IsNumber() projectedAmount?: number;
  @IsOptional() @IsString() @MaxLength(150) fundingSource?: string;
  @IsOptional() @IsString() budgetCostCenterId?: string;
  @IsOptional() @IsBoolean() isEmployerContribution?: boolean;
  @IsOptional() @IsString() @MaxLength(10) dataClassCode?: string;
  /** CT-HAB-01: familia y formato de cálculo, y exigencia de documento de respaldo en las novedades. */
  @IsOptional() @IsIn(CALC_FAMILIES) calcFamily?: string;
  @IsOptional() @IsIn(CALC_FORMATS) calcFormat?: string;
  @IsOptional() @IsBoolean() requiresDocument?: boolean;
  /** CT-02: código LRE propuesto (lo aprueba el mapeo LRE). Se valida contra la clasificación del concepto. */
  @IsOptional() @IsInt() lreProposedCode?: number | null;
  /** CT-02: integra la base de la semana corrida (art. 45). Solo haberes imponibles. */
  @IsOptional() @IsBoolean() weeklyRestBase?: boolean;
}

