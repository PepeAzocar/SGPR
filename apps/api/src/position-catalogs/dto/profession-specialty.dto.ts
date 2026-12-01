import { IsEnum, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { OrgUnitStatus } from '../../generated/prisma/enums.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** PROF-ESP-01 — Alta de una asociación profesión ↔ especialidad. */
export class ProfessionSpecialtyDto {
  @IsString() @MinLength(1) professionId: string;
  @IsString() @MinLength(1) specialtyId: string;
  @Matches(DAY_RE, { message: 'Vigencia desde inválida (AAAA-MM-DD)' }) effectiveFrom: string;
  @IsOptional() @Matches(DAY_RE, { message: 'Vigencia hasta inválida (AAAA-MM-DD)' }) effectiveTo?: string;
  @IsOptional() @IsEnum(OrgUnitStatus) status?: OrgUnitStatus;
  @IsOptional() @IsString() @MaxLength(300) notes?: string;
}

/** Modificación: vigencia, estado y observación (la profesión y la especialidad no cambian: se cierra y se crea otra). */
export class UpdateProfessionSpecialtyDto {
  @IsOptional() @Matches(DAY_RE, { message: 'Vigencia desde inválida (AAAA-MM-DD)' }) effectiveFrom?: string;
  @IsOptional() @Matches(/^(\d{4}-\d{2}-\d{2})?$/, { message: 'Vigencia hasta inválida (AAAA-MM-DD)' }) effectiveTo?: string | null;
  @IsOptional() @IsEnum(OrgUnitStatus) status?: OrgUnitStatus;
  @IsOptional() @IsString() @MaxLength(300) notes?: string;
}
