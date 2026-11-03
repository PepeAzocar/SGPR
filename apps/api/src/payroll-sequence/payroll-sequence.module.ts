import { Module } from '@nestjs/common';
import { PayrollEngineModule } from '../payroll-engine/payroll-engine.module.js';
import { PayrollRunModule } from '../payroll-run/payroll-run.module.js';
import { PayrollSequenceController } from './payroll-sequence.controller.js';
import { PayrollSequenceService } from './payroll-sequence.service.js';

@Module({
  imports: [PayrollEngineModule, PayrollRunModule],
  controllers: [PayrollSequenceController],
  providers: [PayrollSequenceService],
})
export class PayrollSequenceModule {}
