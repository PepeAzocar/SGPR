import { Module } from '@nestjs/common';
import { PayrollModule } from '../payroll/payroll.module.js';
import { LegalParametersModule } from '../legal-parameters/legal-parameters.module.js';
import { PayrollCalendarModule } from '../payroll-calendar/payroll-calendar.module.js';
import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';
import { PayrollRunController } from './payroll-run.controller.js';
import { RegularPayrollService } from './regular-payroll.service.js';
import { TransitionalCalculatorService } from './transitional-calculator.service.js';
import { EMPLOYEE_CALCULATOR } from './calculation-types.js';
import { CorrectionPayrollService } from './correction-payroll.service.js';
import { PaymentsService } from './payments.service.js';

@Module({
  imports: [PayrollModule, LegalParametersModule, PayrollCalendarModule, PayrollDataModule],
  controllers: [PayrollRunController],
  providers: [
    RegularPayrollService,
    CorrectionPayrollService,
    PaymentsService,
    TransitionalCalculatorService,
    { provide: EMPLOYEE_CALCULATOR, useExisting: TransitionalCalculatorService },
  ],
  exports: [RegularPayrollService, EMPLOYEE_CALCULATOR],
})
export class PayrollRunModule {}
