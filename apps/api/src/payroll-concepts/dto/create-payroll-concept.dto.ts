import { IsArray, IsBoolean, IsEnum, IsNumber, IsOptional, IsString } from 'class-validator';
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
}
