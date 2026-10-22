import { Module } from '@nestjs/common';
import { PayrollEngineModule } from '../payroll-engine/payroll-engine.module.js';
import { PayrollRunModule } from '../payroll-run/payroll-run.module.js';
import { CalculationProceduresController } from './calculation-procedures.controller.js';
import { CalculationProceduresService } from './calculation-procedures.service.js';

@Module({
  imports: [PayrollEngineModule, PayrollRunModule],
  controllers: [CalculationProceduresController],
  providers: [CalculationProceduresService],
})
export class CalculationProceduresModule {}
