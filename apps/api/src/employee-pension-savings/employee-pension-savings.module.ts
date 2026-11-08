import { Module } from '@nestjs/common';
import { EmployeePensionSavingsService } from './employee-pension-savings.service.js';
import { EmployeePensionSavingsController } from './employee-pension-savings.controller.js';
import { PayrollRunModule } from '../payroll-run/payroll-run.module.js';

@Module({
  imports: [PayrollRunModule],
  controllers: [EmployeePensionSavingsController],
  providers: [EmployeePensionSavingsService],
})
export class EmployeePensionSavingsModule {}
