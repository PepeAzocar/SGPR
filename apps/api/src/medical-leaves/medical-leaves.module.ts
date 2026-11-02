import { Module } from '@nestjs/common';
import { LeavesModule } from '../leaves/leaves.module.js';
import { LegalParametersModule } from '../legal-parameters/legal-parameters.module.js';
import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';
import { MedicalLeavesController } from './medical-leaves.controller.js';
import { MedicalLeavesService } from './medical-leaves.service.js';
import { MedicalLeaveEconomicsService } from './medical-leave-economics.service.js';
import { InstitutionalReimbursementsController } from './institutional-reimbursements.controller.js';
import { InstitutionalReimbursementsService } from './institutional-reimbursements.service.js';
import { EconomicControlController } from './economic-control.controller.js';
import { EconomicControlService } from './economic-control.service.js';

@Module({
  imports: [LeavesModule, LegalParametersModule, PayrollDataModule],
  controllers: [MedicalLeavesController, InstitutionalReimbursementsController, EconomicControlController],
  providers: [MedicalLeavesService, MedicalLeaveEconomicsService, InstitutionalReimbursementsService, EconomicControlService],
})
export class MedicalLeavesModule {}
