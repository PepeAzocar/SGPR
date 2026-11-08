import { Module } from '@nestjs/common';
import { TwoLevelApprovalService } from './two-level.service.js';

@Module({ providers: [TwoLevelApprovalService], exports: [TwoLevelApprovalService] })
export class TwoLevelModule {}
