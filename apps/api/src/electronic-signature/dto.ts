import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, Length, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { SIGNER_ROLES } from './rules.js';

export class ParticipantInputDto {
  @IsIn(SIGNER_ROLES) role!: string;
  @IsString() @Length(3, 200) fullName!: string;
  @IsOptional() @IsString() @MaxLength(12) rut?: string;
  @IsOptional() @IsString() @MaxLength(150) email?: string;
}

export class CreateRequestDto {
  @IsString() documentId!: string;
  @IsOptional() @IsInt() @Min(1) versionNumber?: number;
  @IsOptional() @IsString() circuitId?: string;
  /** Datos de firmantes que no se obtienen de GPR (p. ej. RRHH u OTRO), o para sobrescribir el representante legal. */
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => ParticipantInputDto) participants?: ParticipantInputDto[];
  @IsOptional() @IsString() @MaxLength(120) idempotencyKey?: string;
}

export class NoteDto {
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class ReasonDto {
  @IsString() @MinLength(10) @MaxLength(500) reason!: string;
}

export class ListRequestsQuery {
  /** solicitudes | en_firma | completadas | rechazos */
  @IsOptional() @IsIn(['solicitudes', 'en_firma', 'completadas', 'rechazos']) view?: string;
  @IsOptional() @IsString() status?: string;
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @IsString() employeeId?: string;
  @IsOptional() @IsString() documentId?: string;
  @IsOptional() @IsIn(['true', 'false']) simulations?: string;
}

export class SimulateDto {
  @IsIn(['FIRMAR', 'RECHAZAR', 'VENCER', 'ANULAR']) action!: string;
  @IsOptional() @IsString() participantId?: string;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class SimulateDeliveryDto {
  @IsIn(['EMITIR', 'ENTREGAR', 'RECIBIR', 'ANULAR']) action!: string;
  @IsOptional() @IsString() deliveryId?: string;
  @IsOptional() @IsIn(['ELECTRONICO', 'PRESENCIAL', 'CORREO_POSTAL', 'OTRO']) channel?: string;
  @IsOptional() @IsString() @MaxLength(500) evidence?: string;
}

export class ProviderConfigDto {
  @IsString() legalEntityId!: string;
  @IsString() @Length(2, 40) providerCode!: string;
  @IsIn(['FES', 'FEA']) signatureMode!: string;
  @IsIn(['SIMULACION', 'PRODUCCION']) environment!: string;
  @IsOptional() @IsString() @MaxLength(100) credentialRef?: string;
  @IsOptional() @IsString() @MaxLength(100) webhookSecretRef?: string;
  @IsOptional() @IsObject() settings?: Record<string, unknown>;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class ProviderStateDto {
  /** HABILITAR | DESHABILITAR | SOLICITAR_VALIDACION | VALIDAR | DESACTIVAR */
  @IsIn(['HABILITAR', 'DESHABILITAR', 'SOLICITAR_VALIDACION', 'VALIDAR', 'DESACTIVAR']) action!: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class CircuitStepDto {
  @IsInt() @Min(1) @Max(20) stepOrder!: number;
  @IsIn(SIGNER_ROLES) role!: string;
  @IsOptional() @IsIn(['FIRMAR', 'VISAR']) action?: string;
  @IsOptional() @IsBoolean() required?: boolean;
}

export class CircuitDto {
  @IsString() @Length(2, 60) code!: string;
  @IsString() @Length(2, 150) name!: string;
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @IsString() laborRegimeId?: string;
  @IsOptional() @IsString() categoryId?: string;
  @IsOptional() @IsString() @MaxLength(40) documentKind?: string;
  @IsIn(['SECUENCIAL', 'PARALELO']) mode!: string;
  @IsOptional() @IsBoolean() requiresApproval?: boolean;
  @IsOptional() @IsBoolean() signatureOptional?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(365) expiresInDays?: number;
  @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => CircuitStepDto) steps!: CircuitStepDto[];
}

export class CircuitActiveDto {
  @IsBoolean() active!: boolean;
}
