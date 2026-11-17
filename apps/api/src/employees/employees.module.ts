import { Module } from '@nestjs/common';
import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';
import { EmployeesService } from './employees.service.js';
import { EmployeesController } from './employees.controller.js';
import { PersonContextService } from './person-context.service.js';
import { LaborHistoryService } from './labor-history.service.js';

@Module({
  imports: [PayrollDataModule],
  controllers: [EmployeesController],
  providers: [EmployeesService, PersonContextService, LaborHistoryService],
  exports: [EmployeesService],
})
export class EmployeesModule {}
