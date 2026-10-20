import { IsDateString, IsOptional, ValidateIf } from 'class-validator';

/** Vigencia de un registro asociado a Persona: desde obligatoria, hasta NULL = abierta. */
export class EffectivePeriodDto {
  @IsDateString()
  effectiveFrom: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsDateString()
  effectiveTo?: string | null;
}
