import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';

enum ReviewDecision {
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

export class ReviewLeaveDto {
  @IsEnum(ReviewDecision)
  status!: 'APPROVED' | 'REJECTED';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  comment?: string;
}
