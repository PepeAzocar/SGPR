import { Module } from '@nestjs/common';
import { ContractsService } from './contracts.service.js';
import { ContractsController } from './contracts.controller.js';
import { ContractDocumentsModule } from '../contract-documents/contract-documents.module.js';

@Module({
  imports: [ContractDocumentsModule],
  controllers: [ContractsController],
  providers: [ContractsService],
})
export class ContractsModule {}
