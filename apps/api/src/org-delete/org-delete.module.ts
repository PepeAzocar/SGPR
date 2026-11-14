import { Module } from '@nestjs/common';
import { OrgDeleteController } from './org-delete.controller.js';
import { OrgDeleteService } from './org-delete.service.js';

@Module({
  controllers: [OrgDeleteController],
  providers: [OrgDeleteService],
  exports: [OrgDeleteService],
})
export class OrgDeleteModule {}
