import { Module } from '@nestjs/common';
import { EmployeeAfpModule } from '../employee-afp/employee-afp.module.js';
import { IntegrationModule } from '../integration/integration.module.js';
import { PayrollRunModule } from '../payroll-run/payroll-run.module.js';
import { PayrollRegularizationsController } from './payroll-regularizations.controller.js';
import { PayrollRegularizationsService } from './payroll-regularizations.service.js';

@Module({
  imports: [PayrollRunModule, IntegrationModule, EmployeeAfpModule],
  controllers: [PayrollRegularizationsController],
  providers: [PayrollRegularizationsService],
})
export class PayrollRegularizationsModule {}
