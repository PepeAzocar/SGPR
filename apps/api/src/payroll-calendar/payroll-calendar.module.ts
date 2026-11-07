import { Module } from '@nestjs/common';
import { PayrollCalendarController, PayrollProcessesController } from './payroll-calendar.controller.js';
import { PayrollCalendarService } from './payroll-calendar.service.js';
import { PayrollProcessesService } from './payroll-processes.service.js';
import { PayrollGateService } from './payroll-gate.service.js';

@Module({
  controllers: [PayrollCalendarController, PayrollProcessesController],
  providers: [PayrollCalendarService, PayrollProcessesService, PayrollGateService],
  exports: [PayrollGateService, PayrollProcessesService],
})
export class PayrollCalendarModule {}
