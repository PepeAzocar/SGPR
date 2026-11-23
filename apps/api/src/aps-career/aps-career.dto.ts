import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsDate, IsIn, IsInt, IsNumber, IsOptional, IsString, Length, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

const SHA256 = /^[0-9a-f]{64}$/;

export class CareerCellDto {
  @IsIn(['A', 'B', 'C', 'D', 'E', 'F']) category: string;
  @IsInt() @Min(1) @Max(15) level: number;
  @IsNumber() @Min(0) minimumPoints: number;
  @IsOptional() @IsNumber() @Min(0) maximumPoints?: number | null;
  @IsOptional() @IsString() @MaxLength(500) conditions?: string;
  @IsOptional() @IsString() @MaxLength(500) basis?: string;
}

export class CreateCareerMatrixDto {
  @IsString() legalEntityId: string;
  @IsDate() @Type(() => Date) validFrom: Date;
  @IsNumber() @Min(0) maxExperiencePoints: number;
  @IsNumber() @Min(0) maxTrainingPoints: number;
  @IsNumber() @Min(0) pointsPerBiennium: number;
  @IsOptional() @IsInt() @Min(1) @Max(15) maxBienniums?: number;
  @IsString() @MinLength(10) @MaxLength(500) reason: string;
  @ValidateNested({ each: true }) @Type(() => CareerCellDto) @ArrayMinSize(1) @ArrayMaxSize(200) cells: CareerCellDto[];
}

export class SalaryCellDto {
  @IsIn(['A', 'B', 'C', 'D', 'E', 'F']) category: string;
  @IsInt() @Min(1) @Max(15) level: number;
  @IsNumber() @Min(1) amount: number;
  @IsOptional() @IsInt() @Min(1) @Max(44) weeklyHours?: number;
}

export class CreateSalaryScaleDto {
  @IsString() legalEntityId: string;
  @IsDate() @Type(() => Date) validFrom: Date;
  @IsIn(['PROPORCIONAL_44', 'TABLA_POR_JORNADA']) jornadaRule: string;
  @IsIn(['PESO_MITAD_ARRIBA', 'PESO_TRUNCADO']) roundingRule: string;
  @IsString() @MinLength(10) @MaxLength(500) reason: string;
  @ValidateNested({ each: true }) @Type(() => SalaryCellDto) @ArrayMinSize(1) @ArrayMaxSize(400) cells: SalaryCellDto[];
}

export class DecisionCommentDto {
  @IsIn(['APROBAR', 'RECHAZAR']) decision: 'APROBAR' | 'RECHAZAR';
  @IsOptional() @IsString() @MaxLength(500) comment?: string;
}

export class ActDto {
  @IsString() @Length(2, 60) resolutionType: string;
  @IsString() @Length(1, 60) resolutionNumber: string;
  @IsDate() @Type(() => Date) resolutionDate: Date;
  @Matches(SHA256, { message: 'resolutionSha256 debe ser la huella SHA-256 (64 hexadecimales en minúscula) del documento del acto' }) resolutionSha256: string;
  @IsString() @Length(3, 200) approvingAuthority: string;
  @IsOptional() @IsString() @Length(3, 200) councilAgreement?: string;
}

export class ProposeCategoryDto {
  @IsString() categoryId: string;
  @IsDate() @Type(() => Date) effectiveFrom: Date;
  @IsString() @MinLength(10) @MaxLength(1000) basis: string;
}

export class ResolutionDto {
  @IsString() @Length(1, 60) resolutionNumber: string;
  @IsDate() @Type(() => Date) resolutionDate: Date;
  @Matches(SHA256, { message: 'resolutionSha256 debe ser la huella SHA-256 del documento del acto' }) resolutionSha256: string;
}

export class ProposeLevelDto {
  @IsIn(['INGRESO', 'PROMOCION', 'RECONOCIMIENTO_ORIGEN', 'REVISION']) kind: string;
  @IsDate() @Type(() => Date) effectiveFrom: Date;
  @IsString() @MinLength(10) @MaxLength(1000) basis: string;
  /** Solo RECONOCIMIENTO_ORIGEN: nivel reconocido en la entidad de origen (con su resolución). */
  @IsOptional() @IsInt() @Min(1) @Max(15) originLevel?: number;
  /** Solo para CONTRASTAR: si se indica y difiere del nivel que resulta de la regla, se rechaza (no se fija libremente). */
  @IsOptional() @IsInt() @Min(1) @Max(15) expectedLevel?: number;
}

export class RejectDto {
  @IsString() @MinLength(10) @MaxLength(500) reason: string;
}

export class DeterminationDto {
  @IsDate() @Type(() => Date) asOf: Date;
  @IsOptional() @IsIn(['DEFINITIVO', 'SIMULACION']) mode?: 'DEFINITIVO' | 'SIMULACION';
}

export class ProfileDto {
  @IsString() facilityId: string;
}

/** APS-03: importación de una matriz de sueldos base como plantilla REFERENCIAL (empleador inexistente en GPR). */
export class ImportReferenceScaleDto {
  @IsString() @Length(5, 200) name: string;
  @IsString() @Length(3, 200) originEmployerName: string;
  @IsDate() @Type(() => Date) referenceDate: Date;
  @IsString() @Matches(/^https?:\/\/\S+$/, { message: 'sourceUrl debe ser la URL del documento de origen' }) @MaxLength(500) sourceUrl: string;
  @IsOptional() @IsString() @MaxLength(300) sourceDocument?: string;
  @Matches(SHA256, { message: 'sourceSha256 debe ser la huella SHA-256 (64 hexadecimales en minúscula) del documento de origen' }) sourceSha256: string;
  @IsString() @MinLength(10) @MaxLength(500) reason: string;
  /** Texto «NIVEL;A;B;C;D;E;F» con 15 filas de enteros CLP sin separadores. */
  @IsString() @MinLength(20) @MaxLength(4000) matrix: string;
  @IsOptional() @IsString({ each: true }) @MaxLength(500, { each: true }) @ArrayMaxSize(20) observations?: string[];
}
