import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
export class ReviewWorkRequestDto {
  @IsIn(['APPROVED','REJECTED']) status!: 'APPROVED' | 'REJECTED';
  @IsOptional() @IsString() @MaxLength(500) comment?: string;
}
