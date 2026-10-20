import { PartialType } from '@nestjs/mapped-types';
import { CreateStaffCategoryDto } from './create-staff-category.dto.js';

export class UpdateStaffCategoryDto extends PartialType(CreateStaffCategoryDto) {}
