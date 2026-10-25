import { Transform, Type } from 'class-transformer';
import { IsEnum, IsIn, IsNumber, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { OrgUnitStatus } from '../../generated/prisma/enums.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const keepRaw = (k: string) => Transform(({ obj }) => (obj as Record<string, unknown>)[k]);

export class CatalogItemDto {
  @IsString() @MinLength(1) @MaxLength(50) code: string;
  @IsString() @MinLength(2) @MaxLength(150) name: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() legalEntityId?: string;
  /** Especialidad: profesión a la que pertenece. */
  @IsOptional() @IsString() parentId?: string;
  @IsOptional() @keepRaw('attributes') @IsObject() attributes?: Record<string, unknown>;
  @IsOptional() @IsEnum(OrgUnitStatus) status?: OrgUnitStatus;
  @Matches(DAY_RE, { message: 'Vigencia desde inválida (AAAA-MM-DD)' }) effectiveFrom: string;
  @IsOptional() @Matches(DAY_RE) effectiveTo?: string;
}

export class SalaryBandDto {
  @IsString() @MinLength(1) @MaxLength(50) code: string;
  @IsString() @MinLength(2) @MaxLength(150) name: string;
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @IsIn(['CLP', 'UF', 'USD', 'EUR']) currency?: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) minValue: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) referenceValue: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) maxValue: number;
  @IsOptional() @IsIn(['MENSUAL', 'ANUAL', 'HORA']) periodicity?: string;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.5) @Max(45) referenceWeeklyHours?: number;
  @IsOptional() @IsString() occupationalFamilyId?: string;
  @IsOptional() @IsString() gradeId?: string;
  @IsOptional() @IsEnum(OrgUnitStatus) status?: OrgUnitStatus;
  @Matches(DAY_RE, { message: 'Vigencia desde inválida (AAAA-MM-DD)' }) effectiveFrom: string;
  @IsOptional() @Matches(DAY_RE) effectiveTo?: string;
}

export class SectorProfileDto {
  @IsString() @Matches(/^[A-Z][A-Z0-9_]{1,29}$/, { message: 'Código del perfil en mayúsculas (A-Z, 0-9, _)' }) code: string;
  @IsOptional() @IsString() @MaxLength(150) name?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @keepRaw('schema') @IsObject() schema: Record<string, unknown>;
  @IsOptional() @Matches(DAY_RE) effectiveFrom?: string;
}
