import { OmitType, PartialType } from '@nestjs/mapped-types';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { CreateEmployeeBankAccountDto } from './create-employee-bank-account.dto.js';

/**
 * «Editar»: corrección administrativa de un registro existente (datos bancarios o
 * vigencia). El colaborador no cambia; el motivo es obligatorio y queda en la bitácora.
 * Un cambio real de cuenta se registra como una cuenta nueva.
 */
export class UpdateEmployeeBankAccountDto extends PartialType(OmitType(CreateEmployeeBankAccountDto, ['employeeId', 'employeeEventId'] as const)) {
  @IsString()
  @MinLength(5, { message: 'Indique el motivo de la corrección (mínimo 5 caracteres)' })
  @MaxLength(500)
  reason: string;
}
