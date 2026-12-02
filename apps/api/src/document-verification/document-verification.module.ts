import { Module } from '@nestjs/common';
import { DocumentManagementModule } from '../document-management/document-management.module.js';
import { IdentityModule } from '../common/identity/identity.module.js';
import { DocumentVerificationController, PublicVerificationController } from './document-verification.controller.js';
import { DocumentVerificationService } from './document-verification.service.js';

/** DOC-01 — Verificación documental transversal: los módulos registran su VerificationResolver. */
@Module({
  imports: [DocumentManagementModule, IdentityModule],
  controllers: [DocumentVerificationController, PublicVerificationController],
  providers: [DocumentVerificationService],
  exports: [DocumentVerificationService],
})
export class DocumentVerificationModule {}
