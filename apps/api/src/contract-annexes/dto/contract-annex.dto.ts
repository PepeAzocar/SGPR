import { PartialType, OmitType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
import { IsBoolean, IsDate, IsEnum, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { EffectivePeriodDto } from '../../common/dto/effective-period.dto.js';
import { AnnexManagementMode } from '../../generated/prisma/enums.js';

export class CreateContractAnnexDto extends EffectivePeriodDto {
  @IsString()
  annexTypeId: string;

  // Matriz de tipo ANEXO para generar el documento (puede asignarse antes de emitir).
  @IsOptional()
  @IsString()
  matrixId?: string;

  // Solo para tipos de anexo que exigen Centro de Costo (requiresCostCenter).
  @IsOptional()
  @IsString()
  costCenterId?: string;

  @IsOptional()
  @IsString()
  eventReasonId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  /**
   * MREG-05: valores de los campos configurados en la versión del motivo vigente a la Fecha Efectiva
   * (p. ej., nuevo centro de costo, posición, jornada o sueldo). Se validan contra la configuración.
   */
  @IsOptional()
  @IsObject()
  values?: Record<string, string | number | boolean | null>;
}

// El tipo no se cambia en una corrección: un anexo de otro tipo es otro acuerdo.
export class UpdateContractAnnexDto extends PartialType(OmitType(CreateContractAnnexDto, ['annexTypeId'] as const)) {}

export class AnnexDocumentDto {
  @IsOptional()
  @IsDate()
  @Type(() => Date)
  documentDate?: Date;
}

export class CreateContractAnnexTypeDto {
  @IsString()
  @MaxLength(40)
  code: string;

  @IsString()
  @MaxLength(150)
  name: string;

  @IsOptional()
  @IsEnum(AnnexManagementMode)
  managementMode?: AnnexManagementMode;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  managingModule?: string;

  @IsOptional()
  @IsBoolean()
  requiresCostCenter?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateContractAnnexTypeDto extends PartialType(CreateContractAnnexTypeDto) {}
