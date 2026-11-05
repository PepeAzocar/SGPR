import { IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, Length, Max, MaxLength, Min, MinLength } from 'class-validator';
import { ALTERNATIVE_CHANNELS, DELIVERY_CHANNELS, SIGNATURE_POLICIES } from './rules.js';

export class CategoryDto {
  @IsString() @Length(2, 60) code!: string;
  @IsString() @Length(2, 150) name!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsString() @Length(2, 40) documentKind!: string;
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @IsString() laborRegimeId?: string;
  @IsOptional() @IsBoolean() isOfficial?: boolean;
  @IsOptional() @IsIn(SIGNATURE_POLICIES) signaturePolicy?: string;
  @IsOptional() @IsBoolean() deliveryRequired?: boolean;
  @IsOptional() @IsBoolean() allowUpload?: boolean;
  @IsOptional() @IsBoolean() sensitive?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(100) retentionYears?: number;
  @IsOptional() @IsBoolean() active?: boolean;
}

export class UploadDocumentDto {
  @IsString() categoryId!: string;
  @IsString() legalEntityId!: string;
  @IsOptional() @IsString() laborRegimeId?: string;
  @IsString() @Length(3, 250) title!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsDateString() validFrom?: string;
  @IsOptional() @IsDateString() validTo?: string;
  @IsOptional() @IsString() @MaxLength(150) responsibleEmail?: string;
  /** BORRADOR | VIGENTE */
  @IsOptional() @IsIn(['BORRADOR', 'VIGENTE']) status?: string;
}

export class NewVersionDto {
  @IsString() @MinLength(5) @MaxLength(500) reason!: string;
}

export class GenerateFromTemplateDto {
  /** Matriz documental (plantilla + cláusulas) del módulo de contratos, reutilizada por GPR-GD. */
  @IsString() matrixId!: string;
  @IsString() contractId!: string;
  @IsString() categoryId!: string;
  @IsString() @Length(3, 250) title!: string;
  @IsOptional() @IsDateString() effectiveDate?: string;
  @IsOptional() @IsDateString() validFrom?: string;
  @IsOptional() @IsDateString() validTo?: string;
  @IsOptional() @IsString() @MaxLength(150) responsibleEmail?: string;
}

export class UpdateDocumentDto {
  @IsString() @MinLength(5) @MaxLength(500) reason!: string;
  @IsOptional() @IsString() @Length(3, 250) title?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsDateString() validFrom?: string;
  @IsOptional() @IsDateString() validTo?: string;
  @IsOptional() @IsString() @MaxLength(150) responsibleEmail?: string;
  /** Solo BORRADOR → VIGENTE (la anulación tiene su propia operación). */
  @IsOptional() @IsIn(['VIGENTE']) status?: string;
}

export class AnnulDocumentDto {
  @IsString() @MinLength(10) @MaxLength(500) reason!: string;
}

export class SyncDto {
  @IsOptional() @IsString() employeeId?: string;
}

export class ListDocumentsQuery {
  @IsOptional() @IsString() employeeId?: string;
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @IsString() categoryId?: string;
  @IsOptional() @IsString() documentKind?: string;
  @IsOptional() @IsString() status?: string;
  @IsOptional() @IsString() q?: string;
  @IsOptional() @IsIn(['true', 'false']) simulations?: string;
  @IsOptional() @IsInt() @Min(1) page?: number;
  @IsOptional() @IsInt() @Min(1) @Max(200) pageSize?: number;
}

export class HistoryQuery {
  @IsOptional() @IsString() employeeId?: string;
  @IsOptional() @IsString() documentId?: string;
  @IsOptional() @IsString() action?: string;
  @IsOptional() @IsInt() @Min(1) @Max(500) limit?: number;
}

export class IssueDeliveryDto {
  @IsOptional() @IsString() versionId?: string;
}

export class DeliverDto {
  @IsIn(DELIVERY_CHANNELS) channel!: string;
}

export class ReceiveDto {
  @IsString() @MinLength(5) @MaxLength(500) evidence!: string;
}

export class AnnulDeliveryDto {
  @IsString() @MinLength(10) @MaxLength(500) reason!: string;
}

export class ConsentDto {
  @IsString() legalEntityId!: string;
  /** OTORGADO | RECHAZADO */
  @IsIn(['OTORGADO', 'RECHAZADO']) status!: string;
  @IsOptional() @IsString() @MaxLength(150) email?: string;
  @IsOptional() @IsIn(ALTERNATIVE_CHANNELS) alternativeChannel?: string;
  @IsString() @MinLength(5) @MaxLength(500) evidence!: string;
}

export class RevokeConsentDto {
  @IsString() @MinLength(5) @MaxLength(500) reason!: string;
  @IsOptional() @IsIn(ALTERNATIVE_CHANNELS) alternativeChannel?: string;
}
