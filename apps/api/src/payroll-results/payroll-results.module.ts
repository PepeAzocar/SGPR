import { PayslipPdfService } from './payslip-pdf.service.js';
import { Module } from '@nestjs/common';
import { PayrollResultsService } from './payroll-results.service.js';
import { PayrollResultsController } from './payroll-results.controller.js';
import { PayrollAuditService } from './payroll-audit.service.js';
import { PayrollEngineModule } from '../payroll-engine/payroll-engine.module.js';
import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';

@Module({
  imports: [PayrollEngineModule, PayrollDataModule],
  controllers: [PayrollResultsController],
  providers: [PayrollResultsService, PayrollAuditService, PayslipPdfService],
  exports: [PayrollResultsService, PayslipPdfService],
})
export class PayrollResultsModule {}
