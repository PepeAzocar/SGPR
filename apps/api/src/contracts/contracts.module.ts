import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';
import { Module } from '@nestjs/common';
import { ContractsService } from './contracts.service.js';
import { ContractsController } from './contracts.controller.js';
import { ContractDocumentsModule } from '../contract-documents/contract-documents.module.js';
import { TeacherProfilesController, TeacherProfilesService } from './teacher-profiles.js';

@Module({
  imports: [ContractDocumentsModule, PayrollDataModule],
  controllers: [ContractsController, TeacherProfilesController],
  providers: [ContractsService, TeacherProfilesService],
})
export class ContractsModule {}
