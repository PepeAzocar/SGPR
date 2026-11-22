import { Type } from 'class-transformer';
import { IsDate, IsInt, IsNumber, IsOptional, IsString, Max, Min } from 'class-validator';

/**
 * APS-01 (F1-01): el operador registra SOLO el antecedente (curso, fechas, asistencia, nota, documento).
 * Puntajes, factores, reconocimiento y estado los determina el motor APS; cualquier campo no declarado
 * se RECHAZA (forbidNonWhitelisted en el controlador) y la base lo impide igualmente (trigger).
 * employeeId y trainingYearId los completa el servicio a partir del maestro (:id de la ruta).
 */
export class CreateEmployeeApsTrainingDto {
  @IsString()
  trainingActivityId: string;

  @IsDate()
  @Type(() => Date)
  registrationDate: Date;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  attendancePercentage?: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(7)
  finalGrade?: number;

  @IsInt()
  careerYear: number;

  @IsOptional()
  @IsString()
  documentId?: string;
}
