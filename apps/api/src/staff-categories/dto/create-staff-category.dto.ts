import { Type } from 'class-transformer';
import { IsBoolean, IsDate, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class CreateStaffCategoryDto {
  @IsString()
  @MaxLength(30)
  @Matches(/^[A-Z0-9_]+$/, { message: 'El código del estamento debe usar mayúsculas, números y guiones bajos' })
  code: string;

  @IsString()
  @MaxLength(150)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsString({ message: 'Debe seleccionar el régimen jurídico del estamento' })
  laborRegimeId: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsDate()
  @Type(() => Date)
  effectiveFrom?: Date;

  @IsOptional()
  @IsDate()
  @Type(() => Date)
  effectiveTo?: Date;
}
