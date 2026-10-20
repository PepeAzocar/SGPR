import { Module } from '@nestjs/common';
import { StaffCategoriesService } from './staff-categories.service.js';
import { StaffCategoriesController } from './staff-categories.controller.js';

@Module({
  controllers: [StaffCategoriesController],
  providers: [StaffCategoriesService],
})
export class StaffCategoriesModule {}
