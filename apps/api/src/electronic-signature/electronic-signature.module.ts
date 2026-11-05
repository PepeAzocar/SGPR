import { Module } from '@nestjs/common';
import { DocumentManagementModule } from '../document-management/document-management.module.js';
import { ElectronicSignatureController, SignatureWebhookController } from './electronic-signature.controller.js';
import { ElectronicSignatureService } from './electronic-signature.service.js';
import { SignatureConfigService } from './signature-config.service.js';
import { SignatureProviderRegistry } from './providers/provider-registry.js';
import { FeEnabledGuard } from './fe-enabled.guard.js';

/** GPR-FE — Firma Electrónica (depende de GPR-GD; GPR-GD no depende de este módulo). */
@Module({
  imports: [DocumentManagementModule],
  controllers: [ElectronicSignatureController, SignatureWebhookController],
  providers: [ElectronicSignatureService, SignatureConfigService, SignatureProviderRegistry, FeEnabledGuard],
  exports: [ElectronicSignatureService],
})
export class ElectronicSignatureModule {}
