import {
  IsBoolean,
  IsIn,
  IsDate,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  MaxLength,
} from 'class-validator';
import { Type } from 'class-transformer';

export class CreateContractDto {
  @IsString()
  employeeId: string;

  @IsString({ message: 'Debe seleccionar la Posición del contrato' })
  positionId: string;

  @IsString()
  legalEntityId: string;

  @IsString()
  laborRegimeId: string;

  @IsString()
  contractTypeId: string;

  // Estamento del régimen (D10): define con qué contratos no puede traslaparse.
  @IsString({ message: 'Debe seleccionar el Estamento del contrato' })
  staffCategoryId: string;

  // Todo acuerdo contractual debe tener Centro de Costo (FK, no texto libre).
  @IsString({ message: 'Debe seleccionar el Centro de Costo del contrato' })
  costCenterId: string;

  // Matriz contractual desde la que se genera el documento del contrato.
  @IsString({ message: 'Debe seleccionar la Matriz Contractual del contrato' })
  matrixId: string;

  // Motivo del evento contractual (catálogo EventReason).
  @IsOptional()
  @IsString()
  eventReasonId?: string;

  @IsString()
  @MaxLength(30)
  contractNumber: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  sequenceNumber?: number;

  @IsDate()
  @Type(() => Date)
  startDate: Date;

  @IsOptional()
  @IsDate()
  @Type(() => Date)
  endDate?: Date;

  @IsNumber()
  @Min(0)
  baseSalary: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  weeklyHours?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  /** C2 (D8): modalidad de gratificación pactada; null = no configurada (no se calcula). */
  @IsOptional()
  @IsIn(['ART_47', 'ART_50', null])
  gratificationMode?: 'ART_47' | 'ART_50' | null;

  /** GPR-C01: Código del Trabajo, trabajador excluido de la limitación de jornada (art. 22 inc. 2°). */
  @IsOptional()
  @IsIn(['ART_22_INC_2', null])
  workdayExemption?: 'ART_22_INC_2' | null;

  /** POS-03: TITULAR (ocupa la dotación de la posición) o REEMPLAZO (cubre horas de otro contrato de la misma posición). */
  @IsOptional()
  @IsIn(['TITULAR', 'REEMPLAZO'])
  coverageType?: 'TITULAR' | 'REEMPLAZO';

  /** Contrato cubierto (titular o reemplazante: los reemplazos se pueden encadenar). */
  @IsOptional()
  @IsString()
  replacesContractId?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.5)
  coveredWeeklyHours?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  coverageReason?: string | null;

  /** MREG-06: registro de contratación revisado (exigido en regímenes con requisitos de ingreso). */
  @IsOptional()
  @IsString()
  hiringDraftId?: string;
}
