import { Module } from '@nestjs/common';
import { WorkRequestsController } from './work-requests.controller.js';
import { WorkRequestsService } from './work-requests.service.js';
import { PayrollCalendarModule } from '../payroll-calendar/payroll-calendar.module.js';
@Module({imports:[PayrollCalendarModule],controllers:[WorkRequestsController],providers:[WorkRequestsService]})
export class WorkRequestsModule {}
