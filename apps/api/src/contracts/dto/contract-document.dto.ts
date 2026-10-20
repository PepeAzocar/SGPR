import { Type } from 'class-transformer';
import { IsDate, IsOptional } from 'class-validator';

/** Emisión del documento de un contrato con su propia matriz contractual. */
export class ContractDocumentDto {
  @IsOptional()
  @IsDate()
  @Type(() => Date)
  documentDate?: Date;
}
