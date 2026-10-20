import { OmitType, PartialType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { AgreementManagementMode, EventFieldDataType, EventReasonScope } from '../../generated/prisma/enums.js';

export class CreateEventReasonConfigDto {
  @IsString()
  @MaxLength(40)
  code: string;

  @IsString()
  @MaxLength(150)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsString()
  eventTypeId: string;

  @IsDateString()
  effectiveFrom: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsDateString()
  effectiveTo?: string | null;

  @IsEnum(EventReasonScope)
  scope: EventReasonScope;

  @IsEnum(AgreementManagementMode)
  managementMode: AgreementManagementMode;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  managingModule?: string | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

// El código es estable: no se modifica después de crear el motivo.
export class UpdateEventReasonConfigDto extends PartialType(OmitType(CreateEventReasonConfigDto, ['code'] as const)) {}

export class CreateEventReasonVersionDto {
  @IsDateString()
  effectiveFrom: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsDateString()
  effectiveTo?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  matrixId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  /** Copia los campos de otra versión del mismo motivo como punto de partida. */
  @IsOptional()
  @IsString()
  copyFromVersionId?: string;
}

export class UpdateEventReasonVersionDto extends PartialType(OmitType(CreateEventReasonVersionDto, ['copyFromVersionId'] as const)) {}

export class EventReasonFieldDto {
  @IsString()
  @MaxLength(40)
  code: string;

  @IsString()
  @MaxLength(150)
  label: string;

  @IsEnum(EventFieldDataType)
  dataType: EventFieldDataType;

  @IsInt()
  @Min(0)
  sortOrder: number;

  @IsBoolean()
  visible: boolean;

  @IsBoolean()
  required: boolean;

  @IsBoolean()
  editable: boolean;

  @IsBoolean()
  showPrevious: boolean;

  @IsBoolean()
  captureNew: boolean;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(300)
  helpText?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(40)
  dataSource?: string | null;

  @IsBoolean()
  impactsContract: boolean;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(40)
  imputationTarget?: string | null;
}

export class ReplaceEventReasonFieldsDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EventReasonFieldDto)
  fields: EventReasonFieldDto[];
}
