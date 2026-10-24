import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { Transform } from 'class-transformer';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export class CreateOrgUnitDto {
  @IsString() legalEntityId: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(9) level: number;
  @IsOptional() @IsString() parentId?: string;
  @IsString() @MinLength(1) @MaxLength(50) code: string;
  @IsString() @MinLength(2) @MaxLength(150) name: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() costCenterId?: string;
  @IsOptional() @IsString() responsibleEmployeeId?: string;
  @IsOptional() @IsString() @MaxLength(200) location?: string;
  @Matches(DAY_RE, { message: 'Vigencia desde inválida (AAAA-MM-DD)' }) effectiveFrom: string;
  @IsOptional() @Matches(DAY_RE) effectiveTo?: string;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class UpdateOrgUnitDto {
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(9) level?: number;
  @IsOptional() @IsString() parentId?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(50) code?: string;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(150) name?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() costCenterId?: string;
  @IsOptional() @IsString() responsibleEmployeeId?: string;
  @IsOptional() @IsString() @MaxLength(200) location?: string;
  @IsOptional() @Matches(DAY_RE) effectiveFrom?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @Matches(DAY_RE) effectiveTo?: string | null;
  /** Fecha de efecto del cambio (historial); por defecto hoy. */
  @IsOptional() @Matches(DAY_RE) effectiveDate?: string;
  @IsString() @MinLength(5, { message: 'Indique el motivo de la modificación (mínimo 5 caracteres)' }) @MaxLength(500) reason: string;
}

export class OrgUnitStatusDto {
  @IsString() @MinLength(5, { message: 'Indique el motivo (mínimo 5 caracteres)' }) @MaxLength(500) reason: string;
  @IsOptional() @Matches(DAY_RE) effectiveDate?: string;
}

export class OrgLevelDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(9) level: number;
  @IsString() @MinLength(2) @MaxLength(100) name: string;
  @IsOptional() @IsString() @MaxLength(300) description?: string;
}

export class OrgLevelsDto {
  @IsString() legalEntityId: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(9) @ValidateNested({ each: true }) @Type(() => OrgLevelDto) levels: OrgLevelDto[];
}

export class OrgUnitQuery {
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(9) level?: number;
  @IsOptional() @IsString() parentId?: string;
  @IsOptional() @IsString() costCenterId?: string;
  @IsOptional() @IsIn(['ACTIVE', 'INACTIVE']) status?: 'ACTIVE' | 'INACTIVE';
  /** Estructura vigente a una fecha (desde el historial). */
  @IsOptional() @Matches(DAY_RE) on?: string;
  @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean() validOnly?: boolean;
  @IsOptional() @IsString() @MaxLength(100) q?: string;
}

/** ORG-02: reorganización en borrador (lista de cambios del diseñador). */
export class ReorganizationDto {
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @IsString() @MinLength(3) @MaxLength(150) name?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  /** Se conservan tal cual (la conversión global los vaciaría); la validación real es el ensayo en la base. */
  @IsOptional() @Transform(({ obj }) => (obj as { changes?: unknown }).changes) @IsArray() @ArrayMaxSize(500) changes?: Array<Record<string, unknown>>;
}

export class PublishReorganizationDto {
  @Matches(DAY_RE, { message: 'Fecha de efecto inválida (AAAA-MM-DD)' }) effectiveDate: string;
}
