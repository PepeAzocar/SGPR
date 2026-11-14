import { ArrayMaxSize, IsArray, IsDateString, IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { OrgUnitStatus } from '../../generated/prisma/enums.js';

export class CreateCargoDto {
  @IsString()
  @MaxLength(50)
  code: string;

  @IsString()
  @MaxLength(150)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsDateString()
  effectiveFrom: string;

  @IsOptional()
  @IsDateString()
  effectiveTo?: string;

  @IsOptional()
  @IsEnum(OrgUnitStatus)
  status?: OrgUnitStatus;

  /** POS-01: clasificación del cargo (catálogos de posiciones). */
  @IsOptional() @IsString() occupationalFamilyId?: string;
  @IsOptional() @IsString() classificationId?: string;
  @IsOptional() @IsString() responsibilityLevelId?: string;
  @IsOptional() @IsString() professionalCategoryId?: string;
  @IsOptional() @IsString() competencyProfileId?: string;
  @IsOptional() @IsString() @MaxLength(500) educationRequirements?: string;
  @IsOptional() @IsString() @MaxLength(1000) competencies?: string;
  /** MNT-01b: competencias y requisitos de formación estructurados (catálogos COMPETENCY y EDUCATION_REQUIREMENT). */
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) competencyIds?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) educationRequirementIds?: string[];
}
