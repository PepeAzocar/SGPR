import { IsDateString, IsEnum, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { OrgUnitStatus } from '../../generated/prisma/enums.js';

export class CreateLegalEntityDto {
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

  /** LM-2b: naturaleza jurídica del empleador (tratamiento remuneracional de las licencias médicas). */
  @IsOptional()
  @IsIn(['SERVICIO_PUBLICO', 'MUNICIPALIDAD', 'CORPORACION_MUNICIPAL', 'SLEP', 'PARTICULAR_SUBVENCIONADO', 'ADMINISTRACION_DELEGADA', 'PRIVADO', 'OTRO'])
  employerNature?: string;
}
