import { Module } from '@nestjs/common';
import { PositionCatalogsController } from './position-catalogs.controller.js';
import { PositionCatalogsService } from './position-catalogs.service.js';
import { ProfessionSpecialtiesService } from './profession-specialties.service.js';

@Module({
  controllers: [PositionCatalogsController],
  providers: [PositionCatalogsService, ProfessionSpecialtiesService],
  exports: [PositionCatalogsService],
})
export class PositionCatalogsModule {}
