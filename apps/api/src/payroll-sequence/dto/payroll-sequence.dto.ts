import { Transform, Type } from 'class-transformer';
import { IsArray, IsDate, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { toDateOnly } from '../../common/utils/date-only.js';

const date = () => Transform(({ obj, key }) => toDateOnly((obj as Record<string, unknown>)[key]));
const STAGES = ['HABERES', 'HABERES_NO_IMPONIBLES', 'AJUSTES_PREVIOS', 'DESCUENTOS_TERCEROS', 'DESCUENTOS_VOLUNTARIOS', 'APORTES_EMPLEADOR', 'OTROS'];

export class CreatePlanDto {
  @IsOptional() @IsIn(['CODIGO_TRABAJO']) engineRegime?: string;
  @IsOptional() @IsString() basedOnId?: string;
  @IsString() @MinLength(5, { message: 'Indique el motivo de la nueva versión' }) @MaxLength(500) reason: string;
}

class PositionDto {
  /** Posición numérica (p. ej. 1450). Alternativa: afterCode = paso después del cual se ubica. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(999999) sequence?: number;
  @IsOptional() @IsString() @MaxLength(40) afterCode?: string;
}

export class InsertStepDto extends PositionDto {
  @Matches(/^CFG-[A-Za-z0-9-]{2,36}$/, { message: 'Identificador: CFG-<CÓDIGO>' }) code: string;
  @IsString() @MinLength(3) @MaxLength(200) name: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsIn(['PRE', 'POST'], { message: 'Zona PRE (antes de las bases legales) o POST (después de impuesto y aportes)' }) zone: string;
  @IsIn(STAGES) functionalStage: string;
  @IsOptional() @IsArray() @IsString({ each: true }) dependsOn?: string[];
}

export class MoveStepDto extends PositionDto {
  @IsOptional() @IsString() @MinLength(3) @MaxLength(200) name?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsIn(['PRE', 'POST']) zone?: string;
  @IsOptional() @IsIn(STAGES) functionalStage?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) dependsOn?: string[];
}

export class ActivatePlanDto {
  @IsDate({ message: 'Vigencia desde inválida' }) @date() effectiveFrom: Date;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class ReasonDto {
  @IsString() @MinLength(5) @MaxLength(500) reason: string;
}

export class EffectiveQuery {
  @IsOptional() @IsIn(['CODIGO_TRABAJO']) regime?: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) on: string;
}
