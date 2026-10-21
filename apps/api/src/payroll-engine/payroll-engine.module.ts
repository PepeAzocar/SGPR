import { Module } from '@nestjs/common';
import { PayrollModule } from '../payroll/payroll.module.js';
import { LegalParametersModule } from '../legal-parameters/legal-parameters.module.js';
import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';
import { PayrollEngineService, RegimeResolver } from './payroll-engine.service.js';
import { PayrollEngineController } from './payroll-engine.controller.js';

@Module({
  imports: [PayrollModule, LegalParametersModule, PayrollDataModule],
  controllers: [PayrollEngineController],
  providers: [RegimeResolver, PayrollEngineService],
  exports: [PayrollEngineService, RegimeResolver],
})
export class PayrollEngineModule {}
