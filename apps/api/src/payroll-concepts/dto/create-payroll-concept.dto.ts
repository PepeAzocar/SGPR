import { IsArray, IsBoolean, IsEnum, IsIn, IsNumber, IsOptional, IsString, MaxLength } from 'class-validator';
import {
  ConceptCategory,
  ConceptType,
  PayrollConceptCalculationMode,
  PayrollConceptInputMode,
} from '../../generated/prisma/enums.js';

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
}
