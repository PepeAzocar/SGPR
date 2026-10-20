import { Module } from '@nestjs/common';
import { WorkRequestsController } from './work-requests.controller.js';
import { WorkRequestsService } from './work-requests.service.js';
@Module({controllers:[WorkRequestsController],providers:[WorkRequestsService]})
export class WorkRequestsModule {}
