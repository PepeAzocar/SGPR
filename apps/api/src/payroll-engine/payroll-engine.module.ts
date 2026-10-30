import { Module } from '@nestjs/common';
import { PayrollModule } from '../payroll/payroll.module.js';
import { LegalParametersModule } from '../legal-parameters/legal-parameters.module.js';
import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';
import { PayrollEngineService, RegimeResolver } from './payroll-engine.service.js';
import { PayrollEngineController } from './payroll-engine.controller.js';
import { DataFunctionsService } from './data-functions.service.js';
import { FictitiousSimulationService } from './fictitious-simulation.service.js';

@Module({
  imports: [PayrollModule, LegalParametersModule, PayrollDataModule],
  controllers: [PayrollEngineController],
  providers: [RegimeResolver, PayrollEngineService, DataFunctionsService, FictitiousSimulationService],
  exports: [PayrollEngineService, RegimeResolver, DataFunctionsService],
})
export class PayrollEngineModule {}
