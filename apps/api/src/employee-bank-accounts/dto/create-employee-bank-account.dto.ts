import { Transform } from 'class-transformer';
import { IsBoolean, IsDate, IsOptional, IsString, MaxLength } from 'class-validator';
import { IsRut } from '../../common/validators/is-rut.decorator.js';
import { toDateOnly } from '../../common/utils/date-only.js';

export class CreateEmployeeBankAccountDto {
  @IsString()
  employeeId: string;

  @IsString()
  bankId: string;

  @IsString()
  accountTypeId: string;

  @IsString()
  paymentMethodId: string;

  @IsString()
  @MaxLength(30)
  accountNumber: string;

  @IsString()
  @MaxLength(150)
  accountHolderName: string;

  @IsRut()
  accountHolderRut: string;

  @IsOptional()
  @IsString()
  @MaxLength(3)
  currencyCode?: string;

  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;

  /** Fecha «Desde» informada por el operador (día exacto, sin zona horaria). */
  @IsDate({ message: 'La fecha «Desde» debe ser una fecha válida (AAAA-MM-DD)' })
  @Transform(({ obj, key }) => toDateOnly((obj as Record<string, unknown>)[key]))
  effectiveFrom: Date;

  @IsOptional()
  @IsDate({ message: 'La fecha «Hasta» debe ser una fecha válida (AAAA-MM-DD)' })
  @Transform(({ obj, key }) => toDateOnly((obj as Record<string, unknown>)[key]))
  effectiveTo?: Date | null;

  @IsOptional()
  @IsString()
  employeeEventId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}
