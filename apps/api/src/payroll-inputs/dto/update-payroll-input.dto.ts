import { PartialType } from '@nestjs/mapped-types';
import { CreatePayrollInputDto } from './create-payroll-input.dto.js';

export class UpdatePayrollInputDto extends PartialType(CreatePayrollInputDto) {}
