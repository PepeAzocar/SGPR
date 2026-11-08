import { Module } from '@nestjs/common';
import { PayrollModule } from '../payroll/payroll.module.js';
import { LegalParametersModule } from '../legal-parameters/legal-parameters.module.js';
import { PayrollCalendarModule } from '../payroll-calendar/payroll-calendar.module.js';
import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';
import { PayrollRunController } from './payroll-run.controller.js';
import { RegularPayrollService } from './regular-payroll.service.js';
import { PayrollEngineModule } from '../payroll-engine/payroll-engine.module.js';
import { PayrollEngineService } from '../payroll-engine/payroll-engine.service.js';
import { EMPLOYEE_CALCULATOR } from './calculation-types.js';
import { CorrectionPayrollService } from './correction-payroll.service.js';
import { PaymentsService } from './payments.service.js';
import { CorrectionWizardService } from './correction-wizard.service.js';
import { CorrectionWizardController } from './correction-wizard.controller.js';

@Module({
  imports: [PayrollModule, LegalParametersModule, PayrollCalendarModule, PayrollDataModule, PayrollEngineModule],
  controllers: [PayrollRunController, CorrectionWizardController],
  providers: [
    RegularPayrollService,
    CorrectionPayrollService,
    CorrectionWizardService,
    PaymentsService,
    // C1: el paso de cálculo de cada colaborador lo realiza el motor (registro de algoritmos).
    { provide: EMPLOYEE_CALCULATOR, useExisting: PayrollEngineService },
  ],
  exports: [RegularPayrollService, CorrectionPayrollService, CorrectionWizardService, EMPLOYEE_CALCULATOR],
})
export class PayrollRunModule {}
