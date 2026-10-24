import { Module } from '@nestjs/common';
import { ContractDocumentsModule } from '../contract-documents/contract-documents.module.js';
import { PositionsModule } from '../positions/positions.module.js';
import { ContractAnnexesService } from './contract-annexes.service.js';
import { ContractAnnexesController, ContractAnnexTypesController } from './contract-annexes.controller.js';

@Module({
  imports: [ContractDocumentsModule, PositionsModule],
  controllers: [ContractAnnexesController, ContractAnnexTypesController],
  providers: [ContractAnnexesService],
})
export class ContractAnnexesModule {}
