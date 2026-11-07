import { EmployerScoped, PROCESS } from '../common/security/employer-scope.js';
import { ProtectOwnRemuneration } from '../common/identity/own-remuneration.guard.js';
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
  @ProtectOwnRemuneration({ from: 'body', key: 'employeeId' }, { from: 'body', key: 'contractId', model: 'contract' })
  @EmployerScoped({ from: 'body', key: 'contractId', path: ['contract.legalEntityId'] })
  @Post() create(@Body() dto: CreatePayrollInputDto, @CurrentUser() user: AuthenticatedUser) { return this.service.create(dto, user.email); }
  @Get() findAll() { return this.service.findAll(); }
  @ProtectOwnRemuneration({ from: 'body', key: 'ids', model: 'payrollInput' })
  @EmployerScoped({ from: 'body', key: 'ids', path: ['payrollInput.contractId', 'contract.legalEntityId'] })
  @Patch('bulk/approve') approveMany(@Body() body: { ids: string[] }, @CurrentUser() user: AuthenticatedUser) { return this.service.approveMany(body.ids ?? [], user.email); }
  @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'payrollInput' })
  @EmployerScoped({ from: 'param', key: 'id', path: ['payrollInput.contractId', 'contract.legalEntityId'] })
  @Patch(':id') update(@Param('id') id: string, @Body() dto: UpdatePayrollInputDto) { return this.service.update(id, dto); }
  @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'payrollInput' })
  @EmployerScoped({ from: 'param', key: 'id', path: ['payrollInput.contractId', 'contract.legalEntityId'] })
  @Patch(':id/approve') approve(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.service.approve(id, user.email); }
  @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'payrollInput' })
  @EmployerScoped({ from: 'param', key: 'id', path: ['payrollInput.contractId', 'contract.legalEntityId'] })
  @Patch(':id/cancel') cancel(@Param('id') id: string) { return this.service.cancel(id); }
  @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'payrollInput' })
  @EmployerScoped({ from: 'param', key: 'id', path: ['payrollInput.contractId', 'contract.legalEntityId'] })
  @Delete(':id') remove(@Param('id') id: string) { return this.service.remove(id); }
}
