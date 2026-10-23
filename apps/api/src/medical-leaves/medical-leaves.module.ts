import { Module } from '@nestjs/common';
import { MedicalLeavesController } from './medical-leaves.controller.js';
import { MedicalLeavesService } from './medical-leaves.service.js';

@Module({
  controllers: [MedicalLeavesController],
  providers: [MedicalLeavesService],
})
export class MedicalLeavesModule {}
