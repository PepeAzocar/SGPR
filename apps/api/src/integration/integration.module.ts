import { Module } from '@nestjs/common';
import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';
import { IntegrationController } from './integration.controller.js';
import { IntegrationProcessorService } from './integration-processor.service.js';

@Module({
  imports: [PayrollDataModule],
  controllers: [IntegrationController],
  providers: [IntegrationProcessorService],
  exports: [IntegrationProcessorService],
})
export class IntegrationModule {}
