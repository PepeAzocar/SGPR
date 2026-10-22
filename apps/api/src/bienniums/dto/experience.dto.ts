import { Transform } from 'class-transformer';
import { IsDate, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { toDateOnly } from '../../common/utils/date-only.js';

const date = () => Transform(({ obj, key }) => toDateOnly((obj as Record<string, unknown>)[key]));

/** Antecedente de experiencia acreditada en otra institución o empleador (BIE-002). */
export class CreateExperienceRecordDto {
  @IsString() employeeId: string;
  @IsString() institutionId: string;
  @IsOptional() @IsString() @MaxLength(150) positionName?: string;
  @IsDate({ message: 'La fecha «Desde» debe ser una fecha válida (AAAA-MM-DD)' }) @date() startDate: Date;
  @IsDate({ message: 'La fecha «Hasta» debe ser una fecha válida (AAAA-MM-DD)' }) @date() endDate: Date;
  @IsOptional() @IsString() @MaxLength(60) resolutionNumber?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class UpdateExperienceRecordDto {
  @IsOptional() @IsString() institutionId?: string;
  @IsOptional() @IsString() @MaxLength(150) positionName?: string;
  @IsOptional() @IsDate({ message: 'La fecha «Desde» debe ser una fecha válida (AAAA-MM-DD)' }) @date() startDate?: Date;
  @IsOptional() @IsDate({ message: 'La fecha «Hasta» debe ser una fecha válida (AAAA-MM-DD)' }) @date() endDate?: Date;
  @IsOptional() @IsString() @MaxLength(60) resolutionNumber?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export const DOCUMENT_TYPES = ['CERTIFICADO', 'CONTRATO', 'RESOLUCION', 'FINIQUITO', 'OTRO'];

export class AddExperienceDocumentDto {
  @IsIn(DOCUMENT_TYPES, { message: `Tipo de documento: ${DOCUMENT_TYPES.join(', ')}` }) documentType: string;
  @IsString() @MinLength(2) @MaxLength(200) name: string;
  @IsOptional() @IsString() @MaxLength(60) number?: string;
  @IsOptional() @IsDate() @date() issueDate?: Date;
  @IsOptional() @IsString() @MaxLength(500) reference?: string;
}

export class ApproveExperienceRecordDto {
  @IsOptional() @IsString() @MaxLength(60) resolutionNumber?: string;
}

export class ReasonDto {
  @IsString() @MinLength(5, { message: 'Indique el motivo (mínimo 5 caracteres)' }) @MaxLength(300) reason: string;
}

export class UpdateBienniumPolicyDto {
  @IsInt() @Min(1) @Max(15, { message: 'El máximo de bienios reconocibles es 15' }) maxBienniums: number;
  @IsInt() @Min(1) @Max(3660) daysPerBiennium: number;
  @IsOptional() @IsString() @MaxLength(300) notes?: string;
}

export class CreateBienniumPolicyDto extends UpdateBienniumPolicyDto {
  @IsString() laborRegimeId: string;
}
