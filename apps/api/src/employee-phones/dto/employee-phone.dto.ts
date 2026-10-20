import { PartialType } from '@nestjs/mapped-types';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { EffectivePeriodDto } from '../../common/dto/effective-period.dto.js';

export class CreateEmployeePhoneDto extends EffectivePeriodDto {
  @IsString()
  phoneTypeId: string;

  @IsOptional()
  @IsString()
  @MaxLength(6)
  countryCode?: string;

  @IsString()
  @MaxLength(30)
  number: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  extension?: string;

  // Complemento opcional; útil para el teléfono de emergencia (a quién se llama).
  @IsOptional()
  @IsString()
  @MaxLength(150)
  contactName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  notes?: string;
}

export class UpdateEmployeePhoneDto extends PartialType(CreateEmployeePhoneDto) {}
