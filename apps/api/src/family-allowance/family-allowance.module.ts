import { Module } from '@nestjs/common';
import { LegalParametersModule } from '../legal-parameters/legal-parameters.module.js';
import { FamilyAllowanceController, FamilyGroupController } from './family-allowance.controller.js';
import { FamilyAllowanceService } from './family-allowance.service.js';
import { FamilyGroupService } from './family-group.service.js';

@Module({
  imports: [LegalParametersModule],
  controllers: [FamilyGroupController, FamilyAllowanceController],
  providers: [FamilyGroupService, FamilyAllowanceService],
  exports: [FamilyAllowanceService],
})
export class FamilyAllowanceModule {}
