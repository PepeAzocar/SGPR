import { Transform } from 'class-transformer';
import { IsBoolean, IsDate, IsNumber, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { toDateOnly } from '../../common/utils/date-only.js';

/** Antecedente complementario de Gestión de Personas (CD-001). */
export class CreateHrSupplementalRecordDto {
  /** Código del elemento de Clase de Datos (p. ej. ASI.MINUTOS_ATRASO). */
  @IsString()
  itemCode: string;

  @IsOptional() @IsString() employeeId?: string;
  @IsOptional() @IsString() contractId?: string;
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @IsString() costCenterId?: string;

  /** Instancia (crédito, convenio, curso…) en elementos de varias instancias. */
  @IsOptional() @IsString() @MaxLength(191) instanceKey?: string;

  @IsDate({ message: 'La fecha «Desde» debe ser una fecha válida (AAAA-MM-DD)' })
  @Transform(({ obj, key }) => toDateOnly((obj as Record<string, unknown>)[key]))
  validFrom: Date;

  @IsOptional()
  @IsDate({ message: 'La fecha «Hasta» debe ser una fecha válida (AAAA-MM-DD)' })
  @Transform(({ obj, key }) => toDateOnly((obj as Record<string, unknown>)[key]))
  validTo?: Date | null;

  @IsOptional() @IsNumber() numericValue?: number;
  @IsOptional() @IsString() @MaxLength(300) textValue?: string;
  @IsOptional() @IsBoolean() boolValue?: boolean;

  @IsOptional()
  @IsDate()
  @Transform(({ obj, key }) => toDateOnly((obj as Record<string, unknown>)[key]))
  dateValue?: Date;

  @IsOptional() @IsString() @MaxLength(300) document?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class CancelHrSupplementalRecordDto {
  @IsString()
  @MinLength(5, { message: 'Indique el motivo de la anulación (mínimo 5 caracteres)' })
  @MaxLength(300)
  reason: string;
}

/** MOV-01: término con Fecha Efectiva: último día en que el antecedente rige. */
export class TerminateHrSupplementalRecordDto {
  @IsDate({ message: 'El último día de vigencia debe ser una fecha válida (AAAA-MM-DD)' })
  @Transform(({ obj, key }) => toDateOnly((obj as Record<string, unknown>)[key]))
  validTo: Date;

  @IsString()
  @MinLength(5, { message: 'Indique el motivo del término (mínimo 5 caracteres)' })
  @MaxLength(300)
  reason: string;
}
