import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { WorkRequestsService } from './work-requests.service.js';
import { CreateWorkRequestDto } from './dto/create-work-request.dto.js';
import { ReviewWorkRequestDto } from './dto/review-work-request.dto.js';
import { TransferWorkRequestPayrollDto } from './dto/transfer-work-request-payroll.dto.js';
@Controller('work-requests')
export class WorkRequestsController {
 constructor(private service:WorkRequestsService){}
 @Get('mine') mine(@CurrentUser() u:AuthenticatedUser){return this.service.mine(u)}
 @Post('mine') create(@CurrentUser() u:AuthenticatedUser,@Body() d:CreateWorkRequestDto){return this.service.createMine(u,d)}
 @Get('team') @Permissions('requests.team.review') team(@CurrentUser() u:AuthenticatedUser){return this.service.team(u)}
 @Patch(':id/manager-review') @Permissions('requests.team.review') manager(@Param('id') id:string,@Body() d:ReviewWorkRequestDto,@CurrentUser() u:AuthenticatedUser){return this.service.managerReview(id,d.status,u,d.comment)}
 @Get() @Permissions('people.view') all(){return this.service.all()}
 @Patch(':id/review') @Permissions('requests.review') review(@Param('id') id:string,@Body() d:ReviewWorkRequestDto,@CurrentUser() u:AuthenticatedUser){return this.service.hrReview(id,d.status,u,d.comment)}
 @Post(':id/payroll-input') @Permissions('payroll.manage') payroll(@Param('id') id:string,@Body() d:TransferWorkRequestPayrollDto,@CurrentUser() u:AuthenticatedUser){return this.service.transferToPayroll(id,d,u)}
}
