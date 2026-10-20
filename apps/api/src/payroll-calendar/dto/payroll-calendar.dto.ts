import { IsDateString, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreatePayrollCalendarDto {
  @IsString() payrollPeriodId: string;
  /** Vacío = programación común a todos los empleadores. */
  @IsOptional() @IsString() legalEntityId?: string;
  /** Vacío = programación común a todos los regímenes. */
  @IsOptional() @IsString() laborRegimeId?: string;
  @IsDateString() integrationFrom: string;
  @IsDateString() integrationTo: string;
  @IsDateString() regularFrom: string;
  @IsDateString() regularTo: string;
  @IsDateString() correctionFrom: string;
  @IsDateString() correctionTo: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

/** El ámbito (período, empleador, régimen) no se modifica: solo fechas y notas. */
export class UpdatePayrollCalendarDto {
  @IsOptional() @IsDateString() integrationFrom?: string;
  @IsOptional() @IsDateString() integrationTo?: string;
  @IsOptional() @IsDateString() regularFrom?: string;
  @IsOptional() @IsDateString() regularTo?: string;
  @IsOptional() @IsDateString() correctionFrom?: string;
  @IsOptional() @IsDateString() correctionTo?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class CreateRegularProcessDto {
  @IsString() payrollPeriodId: string;
  @IsString() legalEntityId: string;
  @IsString() laborRegimeId: string;
  @IsOptional() @IsString() @MaxLength(300) description?: string;
}

export class GenerateProcessesDto {
  @IsString() payrollPeriodId: string;
}

export class TransitionProcessDto {
  @IsIn(['INTEGRATION_OPEN', 'CALCULATION_OPEN', 'APPROVED', 'CANCELLED'])
  to: 'INTEGRATION_OPEN' | 'CALCULATION_OPEN' | 'APPROVED' | 'CANCELLED';
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class CloseProcessDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class CreateCorrectionDto {
  @IsString() @MaxLength(300) description: string;
}
