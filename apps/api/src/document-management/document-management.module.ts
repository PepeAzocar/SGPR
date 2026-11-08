import { PayrollResultsModule } from '../payroll-results/payroll-results.module.js';
import { Module } from '@nestjs/common';
import { ContractDocumentsModule } from '../contract-documents/contract-documents.module.js';
import { DocumentManagementController } from './document-management.controller.js';
import { DocumentManagementService } from './document-management.service.js';
import { DocumentSourcesService } from './document-sources.service.js';
import { DocumentDeliveryService } from './document-delivery.service.js';

/** GPR-GD — Gestión Documental (independiente de GPR-FE; GPR-FE la importa). */
@Module({
  imports: [ContractDocumentsModule, PayrollResultsModule],
  controllers: [DocumentManagementController],
  providers: [DocumentManagementService, DocumentSourcesService, DocumentDeliveryService],
  exports: [DocumentManagementService, DocumentSourcesService, DocumentDeliveryService],
})
export class DocumentManagementModule {}
