import { Type } from 'class-transformer';
import { IsDate, IsEnum, IsOptional, IsString } from 'class-validator';
import { LeaveType } from '../../generated/prisma/enums.js';

export class CreateMyLeaveDto {
  @IsEnum(LeaveType)
  type: LeaveType;

  @IsDate()
  @Type(() => Date)
  startDate: Date;

  @IsDate()
  @Type(() => Date)
  endDate: Date;

  @IsOptional()
  @IsString()
  reason?: string;
}
