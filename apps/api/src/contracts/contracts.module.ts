import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';
import { Module } from '@nestjs/common';
import { ContractsService } from './contracts.service.js';
import { ContractsController } from './contracts.controller.js';
import { ContractDocumentsModule } from '../contract-documents/contract-documents.module.js';
import { TeacherProfilesController, TeacherProfilesService } from './teacher-profiles.js';
import { PositionsModule } from '../positions/positions.module.js';

@Module({
  imports: [ContractDocumentsModule, PayrollDataModule, PositionsModule],
  controllers: [ContractsController, TeacherProfilesController],
  providers: [ContractsService, TeacherProfilesService],
  exports: [ContractsService],
})
export class ContractsModule {}
