import { Module } from '@nestjs/common';
import { OvertimeValuationController } from './overtime-valuation.controller.js';
import { OvertimeValuationService } from './overtime-valuation.service.js';
@Module({controllers:[OvertimeValuationController],providers:[OvertimeValuationService],exports:[OvertimeValuationService]})
export class OvertimeValuationModule {}
