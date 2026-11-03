import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsDate, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, Matches, MaxLength, Min, ValidateNested } from 'class-validator';

/** Condición de aplicación (elegibilidad) evaluada antes de la fórmula económica. */
export class FormulaConditionDto {
  @IsString() @MaxLength(40) code: string;
  @IsString() @MaxLength(200) label: string;
  @IsString() @MaxLength(1000) expression: string;
}

/** Reajustabilidad: monto base disponible en la fórmula como MONTO_BASE. */
export class FormulaAdjustmentDto {
  @IsIn(['FIXED', 'PERCENT_SUELDO', 'UF', 'UTM', 'IMM']) mode: 'FIXED' | 'PERCENT_SUELDO' | 'UF' | 'UTM' | 'IMM';
  @IsNumber() amount: number;
  @IsOptional() @IsString() @MaxLength(30) periodicity?: string;
  @IsOptional() @IsString() applicationDate?: string;
  @IsOptional() @IsString() @MaxLength(300) rule?: string;
}

export class CreatePayrollFormulaDto {
  @IsString()
  conceptId: string;

  @IsString()
  @MaxLength(2000)
  formulaExpression: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  condition?: string;

  @IsOptional()
  @IsString()
  laborRegimeId?: string;

  @IsOptional()
  @IsString()
  legalEntityId?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  priority?: number;

  @IsDate()
  @Type(() => Date)
  effectiveFrom: Date;

  @IsOptional()
  @IsDate()
  @Type(() => Date)
  effectiveTo?: Date;

  /** CONC-001: condiciones de aplicación (todas deben cumplirse). */
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => FormulaConditionDto)
  conditions?: FormulaConditionDto[];

  /** CONC-001: cobertura (beneficiarios) y exclusiones autorizadas. */
  @IsOptional() @IsObject()
  coverage?: Record<string, unknown>;

  @IsOptional() @ValidateNested() @Type(() => FormulaAdjustmentDto)
  adjustment?: FormulaAdjustmentDto;

  @IsOptional() @IsIn(['PESO', 'NINGUNO', 'DECENA', 'CENTENA'])
  rounding?: string;

  /** Códigos de conceptos configurables cuyo resultado usa esta fórmula. */
  @IsOptional() @IsArray() @IsString({ each: true })
  dependsOn?: string[];

  /** BIE-003: el motor aplica una vez DIAS_TRABAJADOS / 30 al monto teórico. */
  @IsOptional() @IsBoolean()
  proportional?: boolean;

  @IsOptional() @IsString() @MaxLength(500)
  notes?: string;

  /** Motor parametrizable: grupo objetivo (Clases de Datos) al que se aplica la versión. */
  @IsOptional() @IsString()
  targetGroupId?: string | null;

  @IsOptional() @IsIn(['PROPORCIONAL_SEGMENTO', 'CONDICIONAL_VIGENCIA', 'UNA_VEZ', 'OCURRENCIA', 'NO_AFECTADO'])
  segmentation?: string | null;

  @IsOptional() @IsIn(['PRE', 'POST'])
  stage?: string;

  /** SEQ-001: paso configurable del plan de secuencia que evalúa la fórmula (nulo: paso base de su etapa). */
  @IsOptional() @IsString() @Matches(/^CFG-[A-Z0-9-]{2,36}$/, { message: 'Paso configurable: CFG-<CÓDIGO>' })
  sequenceStepCode?: string | null;
}
