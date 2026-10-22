import { Module } from '@nestjs/common';
import { PayrollResultsService } from './payroll-results.service.js';
import { PayrollResultsController } from './payroll-results.controller.js';
import { PayrollAuditService } from './payroll-audit.service.js';
import { PayrollEngineModule } from '../payroll-engine/payroll-engine.module.js';

@Module({
  imports: [PayrollEngineModule],
  controllers: [PayrollResultsController],
  providers: [PayrollResultsService, PayrollAuditService],
})
export class PayrollResultsModule {}
