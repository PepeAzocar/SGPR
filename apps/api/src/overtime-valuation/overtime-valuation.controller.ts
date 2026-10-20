import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { OvertimeValuationService } from './overtime-valuation.service.js';
import { CreateOvertimeValuationRuleDto } from './dto/create-overtime-valuation-rule.dto.js';
@Controller('overtime-valuation-rules')
export class OvertimeValuationController {
 constructor(private service:OvertimeValuationService){}
 @Get() @Permissions('payroll.view') list(){return this.service.list()}
 @Post() @Permissions('payroll.manage') create(@Body() d:CreateOvertimeValuationRuleDto,@CurrentUser() u:AuthenticatedUser){return this.service.create(d,u.email)}
 @Patch(':id/deactivate') @Permissions('payroll.manage') deactivate(@Param('id') id:string){return this.service.deactivate(id)}
 @Post(':id/preview') @Permissions('payroll.manage') preview(@Param('id') id:string,@Body() d:{baseSalary:number;minutes:number}){return this.service.preview(id,d.baseSalary,d.minutes)}
}
