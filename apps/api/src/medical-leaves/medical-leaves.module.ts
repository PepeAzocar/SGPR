import { Module } from '@nestjs/common';
import { LeavesModule } from '../leaves/leaves.module.js';
import { MedicalLeavesController } from './medical-leaves.controller.js';
import { MedicalLeavesService } from './medical-leaves.service.js';

@Module({
  imports: [LeavesModule],
  controllers: [MedicalLeavesController],
  providers: [MedicalLeavesService],
})
export class MedicalLeavesModule {}
