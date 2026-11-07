import { IsBoolean, IsIn, IsNumber, IsOptional, IsString, Length, Max, MaxLength, Min, ValidateIf } from 'class-validator';

/**
 * Alta de afiliación AFP. Las fechas llegan como texto (AAAA-MM-DD o DD-MM-AAAA) y el servicio las
 * valida como fechas civiles exactas: no se usa la conversión automática a Date (que introduce horas
 * y zonas horarias). Las tasas legales no se reciben: se toman de los parámetros versionados.
 */
export class CreateEmployeeAfpDto {
  @IsString() employeeId: string;
  @IsString() afpId: string;

  /** Fecha de afiliación al Sistema de Pensiones (DL 3.500): primera afiliación, cualquiera sea la AFP. */
  @IsString() affiliationDate: string;
  /** Fecha de incorporación a esta AFP (traspaso o ingreso a esta administradora). */
  @IsString() afpJoinDate: string;
  /** Desde cuándo rige este registro en GPR. */
  @IsString() effectiveFrom: string;

  @IsOptional() @IsIn(['A', 'B', 'C', 'D', 'E']) fundType?: string;

  /** Cotización adicional voluntaria del afiliado (%), distinta de la comisión. */
  @IsOptional() @IsNumber() @Min(0) @Max(100) additionalContributionPct?: number;

  @IsBoolean() heavyWork: boolean;
  @IsOptional() @IsNumber() @Min(0) @Max(100) heavyWorkPct?: number;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

/** Corrección autorizada y auditada de un registro existente: motivo obligatorio. */
export class CorrectEmployeeAfpDto {
  @IsString() @Length(10, 500) reason: string;
  @IsOptional() @IsString() afpId?: string;
  @IsOptional() @IsString() affiliationDate?: string;
  @IsOptional() @IsString() afpJoinDate?: string;
  @IsOptional() @IsString() effectiveFrom?: string;
  /** null reabre la vigencia (sin término); se valida que no quede otra vigente en paralelo. */
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() effectiveTo?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsIn(['A', 'B', 'C', 'D', 'E']) fundType?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsNumber() @Min(0) @Max(100) additionalContributionPct?: number | null;
  @IsOptional() @IsBoolean() heavyWork?: boolean;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsNumber() @Min(0) @Max(100) heavyWorkPct?: number | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(500) notes?: string | null;
}

export class AnnulEmployeeAfpDto {
  @IsString() @Length(10, 500) reason: string;
}
