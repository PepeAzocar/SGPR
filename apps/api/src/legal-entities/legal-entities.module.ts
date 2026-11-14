import { Module } from '@nestjs/common';
import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';
import { LegalEntitiesService } from './legal-entities.service.js';
import { LegalEntitiesController } from './legal-entities.controller.js';
import { SocialAffiliationsController, SocialAffiliationsService } from './social-affiliations.js';

@Module({
  imports: [PayrollDataModule],
  controllers: [LegalEntitiesController, SocialAffiliationsController],
  providers: [LegalEntitiesService, SocialAffiliationsService],
  exports: [LegalEntitiesService],
})
export class LegalEntitiesModule {}
