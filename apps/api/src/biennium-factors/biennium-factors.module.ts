import { Module } from '@nestjs/common';
import { BienniumFactorsController } from './biennium-factors.controller.js';
import { BienniumFactorsService } from './biennium-factors.service.js';

@Module({
  controllers: [BienniumFactorsController],
  providers: [BienniumFactorsService],
  exports: [BienniumFactorsService],
})
export class BienniumFactorsModule {}
