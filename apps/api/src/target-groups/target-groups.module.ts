import { Module } from '@nestjs/common';
import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';
import { TargetGroupsController } from './target-groups.controller.js';
import { TargetGroupsService } from './target-groups.service.js';

@Module({
  imports: [PayrollDataModule],
  controllers: [TargetGroupsController],
  providers: [TargetGroupsService],
  exports: [TargetGroupsService],
})
export class TargetGroupsModule {}
