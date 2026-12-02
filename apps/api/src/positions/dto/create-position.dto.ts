import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsEnum, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { OrgUnitStatus } from '../../generated/prisma/enums.js';

const keepRaw = (k: string) => Transform(({ obj }) => (obj as Record<string, unknown>)[k]);

export class CostCenterAllocationDto {
  @IsString() costCenterId: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(100) percentage: number;
}

export class ProfessionalRequirementDto {
  @IsString() catalogItemId: string;
  @IsOptional() @IsBoolean() mandatory?: boolean;
  @IsOptional() @IsString() @MaxLength(300) notes?: string;
}

export class CreatePositionDto {
  @IsString()
  @MaxLength(50)
  code: string;

  @IsString()
  @MaxLength(150)
  title: string;

  /** POS-04: descripción multilínea sin truncar (columna TEXT). */
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  description?: string;

  @IsDateString()
  effectiveFrom: string;

  @IsOptional()
  @IsDateString()
  effectiveTo?: string;

  @IsOptional()
  @IsEnum(OrgUnitStatus)
  status?: OrgUnitStatus;

  /** Unidad organizacional de cualquier nivel (N1 a N5 o más), de la empresa y vigente. */
  @IsString()
  departmentId: string;

  @IsString()
  cargoId: string;

  /** Centro de costo principal. */
  @IsOptional()
  @IsString()
  costCenterId?: string;

  // ── POS-02: posición universal ─────────────────────────────────────────
  @IsOptional() @IsString() positionTypeId?: string;
  @IsOptional() @IsString() occupationalFamilyId?: string;
  @IsOptional() @IsString() parentPositionId?: string;
  @IsOptional() @IsString() establishmentId?: string;
  @IsOptional() @IsString() workplaceId?: string;
  @IsOptional() @IsString() responsibilityLevelId?: string;
  @IsOptional() @IsString() salaryBandId?: string;
  @IsOptional() @IsString() gradeId?: string;
  @IsOptional() @IsString() workdayModalityId?: string;
  @IsOptional() @IsString() adminStatusId?: string;
  @IsOptional() @IsString() budgetStatusId?: string;
  /** POS-04: ubicación física (catálogo WORKPLACE), independiente de la unidad, el centro de costo y la dependencia. */
  @IsOptional() @IsString() physicalLocationId?: string;
  /** POS-04: justificación de la excepción a la familia ocupacional o al nivel de responsabilidad del cargo. */
  @IsOptional() @IsString() @MaxLength(500) classificationOverrideReason?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10000) authorizedSlots?: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.5) @Max(45000) authorizedWeeklyHours?: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.5) @Max(45) referenceWeeklyHours?: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) budgetAmount?: number;
  /** POS-FIN: período del presupuesto asociado. Vacío = no informado. */
  @IsOptional() @IsIn(['ANUAL', 'MENSUAL', '']) budgetPeriodicity?: string;
  @IsOptional() @IsIn(['INDIVIDUAL', 'COMPARTIDA', 'MULTIPLE']) occupancyMode?: string;
  /** Requisitos del puesto: formacion, titulo, especialidad, experienciaMinimaMeses, habilitaciones[], competencias[], certificaciones[], otros. */
  @IsOptional() @keepRaw('requirements') @IsObject() requirements?: Record<string, unknown>;
  /** Versión del perfil sectorial (id) y sus atributos (perfil autorizado de la posición). */
  @IsOptional() @IsString() sectorProfileId?: string;
  @IsOptional() @keepRaw('sectorAttributes') @IsObject() sectorAttributes?: Record<string, unknown>;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) laborRegimeIds?: string[];
  /** Profesiones, especialidades y habilitaciones requeridas por la posición. */
  @IsOptional() @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => ProfessionalRequirementDto) professionalRequirements?: ProfessionalRequirementDto[];
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => CostCenterAllocationDto) costCenterAllocations?: CostCenterAllocationDto[];
  /** Motivo del cambio (historial de versiones). */
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
  /** Fecha de efecto del cambio en el historial (por defecto hoy). */
  @IsOptional() @IsDateString() effectiveDate?: string;
  /** DOC-02: documento de origen y autorización que respalda el registro (obligatorio; no forma parte de la posición). */
  @IsOptional() @IsString() @MaxLength(60) originDocumentId?: string;
  /** Dotación definida (por defecto sí en posiciones nuevas): habilita la validación de capacidad al contratar. */
  @IsOptional() @IsBoolean() staffingDefined?: boolean;
}
