import { PartialType } from '@nestjs/mapped-types';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { EffectivePeriodDto } from '../../common/dto/effective-period.dto.js';

export class CreateEmployeeAddressDto extends EffectivePeriodDto {
  @IsString()
  addressTypeId: string;

  @IsString()
  @MaxLength(150)
  street: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  streetNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  unit?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  reference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  postalCode?: string;

  @IsString()
  countryId: string;

  @IsOptional()
  @IsString()
  regionId?: string;

  @IsOptional()
  @IsString()
  communeId?: string;
}

export class UpdateEmployeeAddressDto extends PartialType(CreateEmployeeAddressDto) {}
