import { IsInt, IsString, Max, Min } from 'class-validator';

/** APS-01: el tope anual no se digita (parámetro APS_CAP_TOPE_ANUAL aprobado). */
export class CreateApsEmployeeTrainingYearDto {
  @IsString()
  employeeId: string;

  @IsInt()
  @Min(1995)
  @Max(2100)
  year: number;
}
