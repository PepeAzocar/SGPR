import { Body, Controller, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PayrollRegularizationsService } from './payroll-regularizations.service.js';
import { ConfigDto, CreateRegularizationDto, DecisionDto, ImpactDto, ReasonDto, SupportDto } from './dto.js';

type U = AuthenticatedUser;

/** Cada operación valida además su permiso propio y la segregación de funciones en el servicio. */
@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('payroll-regularizations')
export class PayrollRegularizationsController {
  constructor(private readonly service: PayrollRegularizationsService) {}

  @Get() list(@Query('status') status?: string) { return this.service.list(status); }
  @Get('config') config() { return this.service.config(); }
  @Put('config') saveConfig(@Body() dto: ConfigDto, @CurrentUser() u: U) { return this.service.saveConfig(dto, u); }
  @Post() create(@Body() dto: CreateRegularizationDto, @CurrentUser() u: U) { return this.service.create(dto, u); }
  @Get(':id') state(@Param('id') id: string, @CurrentUser() u: U) { return this.service.state(id, u); }
  @Get(':id/support-options') supportOptions(@Param('id') id: string, @CurrentUser() u: U) { return this.service.supportOptions(id, u); }
  @Post(':id/support') support(@Param('id') id: string, @Body() dto: SupportDto, @CurrentUser() u: U) { return this.service.setSupport(id, dto, u); }
  @Post(':id/simulate') simulate(@Param('id') id: string, @CurrentUser() u: U) { return this.service.simulate(id, u); }
  @Post(':id/submit') submit(@Param('id') id: string, @CurrentUser() u: U) { return this.service.submit(id, u); }
  @Post(':id/decision') decide(@Param('id') id: string, @Body() dto: DecisionDto, @CurrentUser() u: U) { return this.service.decide(id, dto, u); }
  @Post(':id/apply') apply(@Param('id') id: string, @CurrentUser() u: U) { return this.service.apply(id, u); }
  @Post(':id/corrections') corrections(@Param('id') id: string, @CurrentUser() u: U) { return this.service.createCorrections(id, u); }
  @Post(':id/reconcile') reconcile(@Param('id') id: string, @CurrentUser() u: U) { return this.service.reconcile(id, u); }
  @Post(':id/impacts/:impactId') impact(@Param('id') id: string, @Param('impactId') impactId: string, @Body() dto: ImpactDto, @CurrentUser() u: U) { return this.service.resolveImpact(id, impactId, dto, u); }
  @Post(':id/cancel') cancel(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() u: U) { return this.service.cancel(id, dto, u); }
}
