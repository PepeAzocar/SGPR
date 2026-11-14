import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsEmpty, IsEnum, IsObject, IsOptional, IsString, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { UserType } from '../generated/prisma/enums.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const lowerTrim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);

export class CreateUserDto {
  @Transform(trim) @IsString() @MinLength(3) @MaxLength(150)
  fullName!: string;

  /** Identificador de acceso (correo con el que inicia sesión). Se normaliza a minúsculas. */
  @Transform(lowerTrim) @IsEmail({}, { message: 'El identificador de acceso debe ser un correo válido' }) @MaxLength(255)
  email!: string;

  @IsString()
  password!: string;

  @IsOptional() @IsBoolean()
  isActive?: boolean;

  @IsEnum(UserType, { message: 'La clasificación debe ser COLABORADOR u OPERADOR' })
  userType!: UserType;

  /** Empresas (LegalEntity) a las que queda acotado el usuario. Al menos una. */
  @IsArray() @ArrayMaxSize(100) @IsString({ each: true })
  legalEntityIds!: string[];

  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true })
  roles?: string[];

  /** Portal del Colaborador: colaborador (persona) al que corresponde esta cuenta. Único por colaborador. */
  @IsOptional() @IsString() @MaxLength(40)
  employeeId?: string;

  /** SEG-ID: RUN de la persona dueña de la cuenta (obligatorio para operadores; inmutable una vez registrado). */
  @IsOptional() @Transform(trim) @IsString() @MaxLength(14)
  personRut?: string;

  /** IDN-01: verificación de identidad en el alta (obligatoria si el RUN ya figura en otra cuenta o ficha). */
  @IsOptional() @IsObject()
  verificacion?: { rut?: string; documento?: string; evidencia?: string; vincular?: boolean };
}

/** Modificación: el identificador de acceso no se cambia (preserva la trazabilidad por correo). */
export class UpdateUserDto {
  /** Declarado solo para rechazarlo explícitamente (whitelist lo descartaría en silencio). */
  @IsEmpty({ message: 'El identificador de acceso no se modifica (preserva el historial de solicitudes, aprobaciones y auditoría)' })
  email?: unknown;

  @IsOptional() @Transform(trim) @IsString() @MinLength(3) @MaxLength(150)
  fullName?: string;

  @IsOptional() @IsEnum(UserType, { message: 'La clasificación debe ser COLABORADOR u OPERADOR' })
  userType?: UserType;

  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true })
  legalEntityIds?: string[];

  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true })
  roles?: string[];

  /** Vinculación con el colaborador (null la retira; la sesión del portal deja de ser válida). */
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(40)
  employeeId?: string | null;

  /** SEG-ID: RUN de la persona dueña de la cuenta (obligatorio para operadores; inmutable una vez registrado). */
  @IsOptional() @Transform(trim) @IsString() @MaxLength(14)
  personRut?: string;

  /** Restablecimiento opcional de contraseña (se audita el hecho, nunca el valor). */
  @IsOptional() @IsString()
  newPassword?: string;
}

export class UserStatusDto {
  @IsBoolean()
  isActive!: boolean;

  @Transform(trim) @IsString() @MinLength(5, { message: 'Indique un motivo (mínimo 5 caracteres)' }) @MaxLength(500)
  reason!: string;
}

/** Seguridad → Roles y perfiles: alta de un rol (nace SIN permisos; se asignan después, con segregación de funciones). */
export class CreateRoleDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value)) @IsString() @MinLength(3) @MaxLength(80)
  code!: string;

  @Transform(trim) @IsString() @MinLength(3) @MaxLength(150)
  name!: string;

  @IsOptional() @Transform(trim) @IsString() @MaxLength(500)
  description?: string | null;
}

/** Modificación de la denominación y la descripción de un rol (el código es inmutable). */
export class UpdateRoleDto {
  @IsOptional() @Transform(trim) @IsString() @MinLength(3) @MaxLength(150)
  name?: string;

  @IsOptional() @Transform(trim) @IsString() @MaxLength(500)
  description?: string | null;
}
