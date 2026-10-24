import { Module } from '@nestjs/common';
import { LeavesModule } from '../leaves/leaves.module.js';
import { LegalParametersModule } from '../legal-parameters/legal-parameters.module.js';
import { MedicalLeavesController } from './medical-leaves.controller.js';
import { MedicalLeavesService } from './medical-leaves.service.js';
import { MedicalLeaveEconomicsService } from './medical-leave-economics.service.js';
import { InstitutionalReimbursementsController } from './institutional-reimbursements.controller.js';
import { InstitutionalReimbursementsService } from './institutional-reimbursements.service.js';

@Module({
  imports: [LeavesModule, LegalParametersModule],
  controllers: [MedicalLeavesController, InstitutionalReimbursementsController],
  providers: [MedicalLeavesService, MedicalLeaveEconomicsService, InstitutionalReimbursementsService],
})
export class MedicalLeavesModule {}
