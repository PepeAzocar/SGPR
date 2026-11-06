import {
  IsDate,
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  MaxDate,
  MaxLength,
  MinDate,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { toDateOnly } from '../../common/utils/date-only.js';
import { EmployeeStatus, Gender, MaritalStatus } from '../../generated/prisma/enums.js';

export class CreateEmployeeDto {
  @IsString()
  @MaxLength(20)
  documentType: string;

  @IsString()
  @MaxLength(30)
  documentNumber: string;

  // La validación Módulo 11 y la normalización son autoritativas en
  // EmployeesService (resolveIdentity): con CI/RUT el RUT es el propio número
  // de documento; con otro documento este RUT opcional también se valida.
  @IsOptional()
  @IsString()
  @MaxLength(15)
  rut?: string;

  @IsString()
  @MaxLength(100)
  firstName: string;

  @IsString()
  @MaxLength(100)
  lastName: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  secondLastName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  socialName?: string;

  // Fecha sin hora: se toma el día 'AAAA-MM-DD' tal como lo informó el operador (00:00 UTC, columna DATE),
  // sin conversión de zona horaria. null la borra explícitamente; si no se envía, se conserva la almacenada.
  @IsOptional()
  @Transform(({ value }) => toDateOnly(value))
  @IsDate({ message: 'Fecha de nacimiento inválida (formato AAAA-MM-DD)' })
  @MinDate(new Date('1900-01-01T00:00:00.000Z'), { message: 'La fecha de nacimiento no puede ser anterior a 1900' })
  @MaxDate(() => new Date(), { message: 'La fecha de nacimiento no puede ser futura' })
  birthDate?: Date | null;

  @IsOptional()
  @IsEnum(Gender)
  gender?: Gender;

  @IsOptional()
  @IsEnum(MaritalStatus)
  maritalStatus?: MaritalStatus;

  @IsOptional()
  @IsString()
  nationality?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  birthCountry?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  birthRegion?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  birthCommune?: string;

  // Data URL de la foto (imagen ya comprimida en base64 por el frontend,
  // ver EmployeePhotoCapture) — no una URL externa, por eso el límite es de
  // tamaño de archivo, no de longitud de URL.
  @IsOptional()
  @IsString()
  @MaxLength(4_000_000)
  photoUrl?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  address?: string;

  @IsOptional()
  @IsString()
  commune?: string;

  @IsOptional()
  @IsString()
  region?: string;

  @IsOptional()
  @IsString()
  bankName?: string;

  @IsOptional()
  @IsString()
  bankAccountType?: string;

  @IsOptional()
  @IsString()
  bankAccountNumber?: string;

  @IsOptional()
  @IsEnum(EmployeeStatus)
  status?: EmployeeStatus;
}
