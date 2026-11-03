import { Module } from '@nestjs/common';
import { PayrollEngineModule } from '../payroll-engine/payroll-engine.module.js';
import { PayrollSequenceController } from './payroll-sequence.controller.js';
import { PayrollSequenceService } from './payroll-sequence.service.js';

@Module({
  imports: [PayrollEngineModule],
  controllers: [PayrollSequenceController],
  providers: [PayrollSequenceService],
})
export class PayrollSequenceModule {}
