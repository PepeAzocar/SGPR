import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { CreatePayrollInputDto } from './dto/create-payroll-input.dto.js';
import { UpdatePayrollInputDto } from './dto/update-payroll-input.dto.js';
import { PayrollInputsService } from './payroll-inputs.service.js';

@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('payroll-inputs')
export class PayrollInputsController {
  constructor(private readonly service: PayrollInputsService) {}
  @Post() create(@Body() dto: CreatePayrollInputDto, @CurrentUser() user: AuthenticatedUser) { return this.service.create(dto, user.email); }
  @Get() findAll() { return this.service.findAll(); }
  @Patch('bulk/approve') approveMany(@Body() body: { ids: string[] }, @CurrentUser() user: AuthenticatedUser) { return this.service.approveMany(body.ids ?? [], user.email); }
  @Patch(':id') update(@Param('id') id: string, @Body() dto: UpdatePayrollInputDto) { return this.service.update(id, dto); }
  @Patch(':id/approve') approve(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.service.approve(id, user.email); }
  @Patch(':id/cancel') cancel(@Param('id') id: string) { return this.service.cancel(id); }
  @Delete(':id') remove(@Param('id') id: string) { return this.service.remove(id); }
}
