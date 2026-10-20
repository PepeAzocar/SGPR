import { IsString } from 'class-validator';

export class TransferWorkRequestPayrollDto {
  @IsString() payrollPeriodId!: string;
  @IsString() conceptId!: string;
}
