import { Module } from '@nestjs/common';
import { PositionsService } from './positions.service.js';
import { PositionsController } from './positions.controller.js';
import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';
import { PositionCatalogsModule } from '../position-catalogs/position-catalogs.module.js';

@Module({
  imports: [PayrollDataModule, PositionCatalogsModule],
  controllers: [PositionsController],
  providers: [PositionsService],
  exports: [PositionsService],
})
export class PositionsModule {}
