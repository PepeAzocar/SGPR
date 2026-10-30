import { Module } from '@nestjs/common';
import { AccumulatorsController } from './accumulators.controller.js';
import { AccumulatorsService } from './accumulators.service.js';

@Module({
  controllers: [AccumulatorsController],
  providers: [AccumulatorsService],
  exports: [AccumulatorsService],
})
export class AccumulatorsModule {}
