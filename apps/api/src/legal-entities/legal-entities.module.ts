import { Module } from '@nestjs/common';
import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';
import { LegalEntitiesService } from './legal-entities.service.js';
import { LegalEntitiesController } from './legal-entities.controller.js';

@Module({
  imports: [PayrollDataModule],
  controllers: [LegalEntitiesController],
  providers: [LegalEntitiesService],
})
export class LegalEntitiesModule {}
