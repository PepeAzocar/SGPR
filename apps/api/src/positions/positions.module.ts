import { Module } from '@nestjs/common';
import { PositionsService } from './positions.service.js';
import { PositionsController } from './positions.controller.js';
import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';
import { PositionCatalogsModule } from '../position-catalogs/position-catalogs.module.js';
import { DocumentManagementModule } from '../document-management/document-management.module.js';
import { DocumentVerificationModule } from '../document-verification/document-verification.module.js';
import { IdentityModule } from '../common/identity/identity.module.js';
import { SecurityModule } from '../security/security.module.js';
import { PositionDocumentsService } from './position-documents.service.js';
import { PositionDocumentsController } from './position-documents.controller.js';

@Module({
  imports: [PayrollDataModule, PositionCatalogsModule, DocumentManagementModule, DocumentVerificationModule, IdentityModule, SecurityModule],
  controllers: [PositionsController, PositionDocumentsController],
  providers: [PositionsService, PositionDocumentsService],
  exports: [PositionsService, PositionDocumentsService],
})
export class PositionsModule {}
