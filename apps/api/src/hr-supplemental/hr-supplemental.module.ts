import { Module } from '@nestjs/common';
import { HrSupplementalController } from './hr-supplemental.controller.js';
import { HrSupplementalService } from './hr-supplemental.service.js';

@Module({
  controllers: [HrSupplementalController],
  providers: [HrSupplementalService],
})
export class HrSupplementalModule {}
