import { PayrollRunModule } from '../payroll-run/payroll-run.module.js';
import { Module } from '@nestjs/common';
import { PayrollPeriodsService } from './payroll-periods.service.js';
import { PayrollPeriodsController } from './payroll-periods.controller.js';
import { PayrollModule } from '../payroll/payroll.module.js';
import { LegalParametersModule } from '../legal-parameters/legal-parameters.module.js';
import { PayrollCalendarModule } from '../payroll-calendar/payroll-calendar.module.js';

@Module({
  imports: [PayrollModule, LegalParametersModule, PayrollCalendarModule, PayrollRunModule],
  controllers: [PayrollPeriodsController],
  providers: [PayrollPeriodsService],
})
export class PayrollPeriodsModule {}
