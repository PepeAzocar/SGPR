import { IsNumber, IsOptional, IsString, Length, MaxLength, Min, ValidateIf } from 'class-validator';

/** Alta de afiliación de salud. Las fechas llegan como texto y el servicio las valida como días civiles exactos. */
export class CreateHealthAffiliationDto {
  @IsString() employeeId: string;
  @IsString() healthInstitutionId: string;
  @IsOptional() @IsNumber() @Min(0) planUfValue?: number;
  @IsString() effectiveFrom: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

/** Corrección auditada: motivo obligatorio; null reabre la vigencia o limpia el valor. */
export class CorrectHealthAffiliationDto {
  @IsString() @Length(10, 500) reason: string;
  @IsOptional() @IsString() healthInstitutionId?: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsNumber() @Min(0) planUfValue?: number | null;
  @IsOptional() @IsString() effectiveFrom?: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() effectiveTo?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(500) notes?: string | null;
}

export class RemoveHealthAffiliationDto {
  @IsString() @Length(10, 500) reason: string;
}
