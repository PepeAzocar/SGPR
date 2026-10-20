import { PartialType } from '@nestjs/mapped-types';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

/** Catálogo simple código/nombre (tipos de domicilio, tipos de teléfono, ...). */
export class CreateCodeNameCatalogDto {
  @IsString()
  @MaxLength(30)
  code: string;

  @IsString()
  @MaxLength(100)
  name: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateCodeNameCatalogDto extends PartialType(CreateCodeNameCatalogDto) {}
