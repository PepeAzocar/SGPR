import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, Length, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';

export class CreateRegularizationDto {
  @IsIn(['EMPLOYEE_AFP', 'HEALTH_AFFILIATION', 'PENSION_SAVING']) sourceType: string;
  @IsString() sourceId: string;
  @IsString() periodFrom: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() periodTo?: string | null;
  @IsObject() proposed: Record<string, unknown>;
  @IsString() @Length(10, 500) reason: string;
  @IsOptional() @IsBoolean() acknowledgeAntiquity?: boolean;
}

export class SupportDto { @IsString() documentId: string; }
export class ReasonDto { @IsString() @Length(10, 500) reason: string; }

export class DecisionDto {
  @IsIn(['APROBAR', 'RECHAZAR']) decision: string;
  @IsOptional() @IsString() @MaxLength(500) comment?: string;
}

export class ImpactDto {
  @IsIn(['ATENDIDO', 'NO_APLICA']) status: string;
  @IsString() @Length(5, 500) note: string;
}

class LevelDto {
  @IsIn([1, 2]) level: number;
  @IsString() @Length(3, 100) label: string;
  @IsString() permissionCode: string;
  @IsOptional() @IsArray() @IsString({ each: true }) responsibleUserIds?: string[];
}

class PolicyDto {
  @IsIn(['AFP', 'SALUD', 'APV', 'COTIZACION_VOLUNTARIA']) category: string;
  @IsInt() @Min(0) warnMonths: number;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsInt() @Min(0) blockMonths?: number | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(300) legalReference?: string | null;
  @IsOptional() @IsBoolean() validated?: boolean;
}

export class ConfigDto {
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => LevelDto) levels?: LevelDto[];
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => PolicyDto) policies?: PolicyDto[];
}
