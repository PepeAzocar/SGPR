import { Module } from '@nestjs/common';
import { BienniumsController } from './bienniums.controller.js';
import { BienniumsService } from './bienniums.service.js';

@Module({
  controllers: [BienniumsController],
  providers: [BienniumsService],
})
export class BienniumsModule {}
