import { IsDate, IsInt, IsNumber, IsOptional, IsString, Max, Min } from 'class-validator';
import { Transform } from 'class-transformer';
import { toDateOnly } from '../../common/utils/date-only.js';

// Crea una nueva versión del perfil remuneracional APS de un contrato — nunca
// se edita una versión existente (ver ApsContractProfilesService.create).
export class CreateApsContractProfileDto {
  /** MREG-03: Fecha Efectiva de la versión (no la fecha de registro). */
  @IsDate({ message: 'Indique la Fecha Efectiva del perfil' })
  @Transform(({ value }) => toDateOnly(value))
  effectiveFrom: Date;

  @IsString()
  categoryId: string;

  /** Ley 19.378, art. 37: 15 niveles por categoría. */
  @IsInt()
  @Min(1, { message: 'Nivel de carrera: 1 a 15 (Ley 19.378, art. 37)' })
  @Max(15, { message: 'Nivel de carrera: 1 a 15 (Ley 19.378, art. 37)' })
  careerLevel: number;

  @IsString()
  facilityId: string;

  @IsInt()
  @Min(1)
  weeklyHours: number;

  @IsNumber()
  baseSalaryAmount: number;

  @IsOptional()
  @IsNumber()
  primaryCareAssignmentAmount?: number;

  @IsOptional()
  @IsNumber()
  zonePercentage?: number;

  @IsOptional()
  @IsNumber()
  zoneAmount?: number;

  @IsOptional()
  @IsNumber()
  difficultPerformancePercentage?: number;

  @IsOptional()
  @IsNumber()
  difficultPerformanceAmount?: number;

  @IsOptional()
  @IsNumber()
  responsibilityPercentage?: number;

  @IsOptional()
  @IsNumber()
  responsibilityAmount?: number;

  @IsOptional()
  @IsNumber()
  meritPercentage?: number;

  @IsOptional()
  @IsNumber()
  meritAmount?: number;

  @IsOptional()
  @IsNumber()
  specialAssignmentAmount?: number;

  @IsOptional()
  @IsNumber()
  postgraduateAssignmentAmount?: number;
}
