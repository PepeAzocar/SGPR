import { Module } from '@nestjs/common';
import { PositionCatalogsController } from './position-catalogs.controller.js';
import { PositionCatalogsService } from './position-catalogs.service.js';

@Module({
  controllers: [PositionCatalogsController],
  providers: [PositionCatalogsService],
  exports: [PositionCatalogsService],
})
export class PositionCatalogsModule {}
