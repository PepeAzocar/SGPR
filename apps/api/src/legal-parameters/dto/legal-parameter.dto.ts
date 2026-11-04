import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsOptional, IsString, IsUrl, Matches, MaxLength, ValidateNested } from 'class-validator';

const DECIMAL = /^\d+(\.\d+)?$/;

/** Fuente oficial y referencia normativa de una versión. */
export class LegalParameterSourceDto {
  @IsOptional() @IsString() @MaxLength(200) legalReference?: string;
  @IsOptional() @IsString() @MaxLength(20) articleNumber?: string;
  @IsOptional() @IsString() @MaxLength(150) sourceName?: string;
  @IsOptional() @IsUrl({ require_protocol: true }, { message: 'La URL de la fuente debe ser completa (https://...)' }) @MaxLength(500) sourceUrl?: string;
  @IsOptional() @IsString() @MaxLength(300) sourceDocument?: string;
  @IsOptional() @IsDateString() sourcePublishedAt?: string;
  @IsOptional() @IsString() @MaxLength(1000) verificationNotes?: string;
}

export class CreateLegalParameterVersionDto extends LegalParameterSourceDto {
  @IsString() @MaxLength(80) parameterCode: string;
  /** Id de la AFP o de la entidad legal cuando el parámetro tiene ese ámbito. */
  @IsOptional() @IsString() scopeRef?: string;
  @IsOptional() @Matches(DECIMAL, { message: 'El valor debe ser un número decimal con punto (ej. 41065.38)' }) numericValue?: string;
  @IsDateString() effectiveFrom: string;
  @IsOptional() @IsDateString() effectiveTo?: string;
  @IsOptional() @IsBoolean() isExample?: boolean;
  /** Lote de carga de implementación (trazabilidad). */
  @IsOptional() @IsString() @MaxLength(80) loadBatch?: string;
}

export class UpdateLegalParameterDraftDto extends LegalParameterSourceDto {
  @IsOptional() @Matches(DECIMAL, { message: 'El valor debe ser un número decimal con punto (ej. 41065.38)' }) numericValue?: string;
  @IsOptional() @IsDateString() effectiveFrom?: string;
  /** null explícito deja la vigencia abierta. */
  @IsOptional() @IsDateString() effectiveTo?: string | null;
  @IsOptional() @IsBoolean() isExample?: boolean;
}

export class DailyValueDto {
  @IsDateString() date: string;
  @Matches(DECIMAL, { message: 'El valor debe ser un número decimal con punto' }) value: string;
}

/** Serie diaria (UF): una versión borrador por día, con la misma fuente. */
export class CreateDailySeriesDto extends LegalParameterSourceDto {
  @IsString() parameterCode: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(400) @ValidateNested({ each: true }) @Type(() => DailyValueDto) values: DailyValueDto[];
  @IsOptional() @IsString() @MaxLength(80) loadBatch?: string;
}

export class TaxBracketRowDto {
  @Matches(DECIMAL) fromUtm: string;
  @IsOptional() @Matches(DECIMAL) toUtm?: string | null;
  @Matches(DECIMAL) factor: string;
  @Matches(DECIMAL) deductionUtm: string;
}

export class SetTaxBracketsDto {
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => TaxBracketRowDto) brackets: TaxBracketRowDto[];
}

export class ApproveManyDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(400) @IsString({ each: true }) ids: string[];
  @IsOptional() @IsString() @MaxLength(80) loadBatch?: string;
}

/** Aprobación: sin lote = acto administrativo en el mantenedor; con lote = carga de implementación. */
export class ApproveLegalParameterDto {
  @IsOptional() @IsString() @MaxLength(80) loadBatch?: string;
}

/** Verificación normativa: contraste del valor con la fuente oficial registrada. */
export class VerifyLegalParameterDto {
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
  @IsOptional() @IsString() @MaxLength(80) loadBatch?: string;
  /** Solo con lote de carga: identifica a quien verificó cuando no es el usuario de la sesión. */
  @IsOptional() @IsString() @MaxLength(150) verifierLabel?: string;
}

export class AnnulLegalParameterDto {
  @IsString() @MaxLength(500) reason: string;
}

export class SetValidityEndDto {
  /** Término de la vigencia (AAAA-MM-DD) o null para dejarla abierta hasta su reemplazo. */
  @IsOptional() @IsDateString() effectiveTo?: string | null;
  @IsString() @MaxLength(500) reason: string;
}

export class LockLegalParametersDto {
  @IsArray() @ArrayMinSize(1) @IsString({ each: true }) ids: string[];
  @IsDateString() through: string;
}
