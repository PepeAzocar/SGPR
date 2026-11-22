import { IsString } from 'class-validator';

/**
 * APS-01 (F1-07 / F1-12): el operador solo indica el establecimiento de salud. Categoría y nivel provienen de las
 * decisiones APROBADAS; el sueldo base y la asignación de atención primaria, de la determinación CONTROLADA.
 * Cualquier otro campo (careerLevel, baseSalaryAmount, montos de asignaciones) se rechaza.
 */
export class CreateApsContractProfileDto {
  @IsString()
  facilityId: string;
}
