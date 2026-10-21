import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';
import { Module } from '@nestjs/common';
import { EmployeeEventsService } from './employee-events.service.js';
import { EmployeeEventsController } from './employee-events.controller.js';

@Module({
  imports: [PayrollDataModule],
  controllers: [EmployeeEventsController],
  providers: [EmployeeEventsService],
})
export class EmployeeEventsModule {}
