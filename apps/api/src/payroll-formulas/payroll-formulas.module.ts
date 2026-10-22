import { ConceptSimulationService } from './concept-simulation.service.js';
import { PayrollRunModule } from '../payroll-run/payroll-run.module.js';
import { Module } from '@nestjs/common';
import { PayrollFormulasService } from './payroll-formulas.service.js';
import { PayrollFormulasController } from './payroll-formulas.controller.js';

@Module({
  imports: [PayrollRunModule],
  controllers: [PayrollFormulasController],
  providers: [ConceptSimulationService, PayrollFormulasService],
})
export class PayrollFormulasModule {}
