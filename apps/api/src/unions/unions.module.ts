import { Module } from '@nestjs/common';
import { UnionsController } from './unions.controller.js';
import { UnionsService } from './unions.service.js';

@Module({
  controllers: [UnionsController],
  providers: [UnionsService],
})
export class UnionsModule {}
