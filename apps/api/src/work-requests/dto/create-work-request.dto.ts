import { IsDateString, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
export class CreateWorkRequestDto {
  @IsIn(['OVERTIME','SCHEDULE_EXTENSION']) type!: 'OVERTIME' | 'SCHEDULE_EXTENSION';
  @IsDateString() workDate!: string;
  @IsInt() @Min(1) @Max(1440) minutes!: number;
  @IsOptional() @IsString() @MaxLength(5) startTime?: string;
  @IsOptional() @IsString() @MaxLength(5) endTime?: string;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}
