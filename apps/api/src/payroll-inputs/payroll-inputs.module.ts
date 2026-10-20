import { Module } from '@nestjs/common';
import { PayrollInputsController } from './payroll-inputs.controller.js';
import { PayrollInputsService } from './payroll-inputs.service.js';
import { PayrollCalendarModule } from '../payroll-calendar/payroll-calendar.module.js';
@Module({ imports: [PayrollCalendarModule], controllers: [PayrollInputsController], providers: [PayrollInputsService] })
export class PayrollInputsModule {}
