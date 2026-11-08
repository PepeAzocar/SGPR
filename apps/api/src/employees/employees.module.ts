import { Module } from '@nestjs/common';
import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';
import { EmployeesService } from './employees.service.js';
import { EmployeesController } from './employees.controller.js';

@Module({
  imports: [PayrollDataModule],
  controllers: [EmployeesController],
  providers: [EmployeesService],
  exports: [EmployeesService],
})
export class EmployeesModule {}
