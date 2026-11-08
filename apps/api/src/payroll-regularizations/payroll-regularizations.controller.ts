import { Body, Controller, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { Roles } from '../common/decorators/roles.decorator.js';
import { AnyPermissions } from '../common/decorators/permissions.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PayrollRegularizationsService } from './payroll-regularizations.service.js';
import { ConfigDto, CreateRegularizationDto, DecisionDto, ImpactDto, ReasonDto, SupportDto } from './dto.js';

type U = AuthenticatedUser;
/** Quien solo revisa o aprueba consulta y decide, sin ganar ninguna otra operación. */
const DECIDERS = ['payroll.regularization.review', 'payroll.regularization.approve'];
const READERS = [...DECIDERS, 'payroll.view', 'payroll.manage'];

/** Cada operación valida además su permiso propio y la segregación de funciones en el servicio. */
@UseGuards(RolesGuard)
@Controller('payroll-regularizations')
export class PayrollRegularizationsController {
  constructor(private readonly service: PayrollRegularizationsService) {}

  @AnyPermissions(...READERS) @Get() list(@Query('status') status?: string) { return this.service.list(status); }
  @Roles('ADMIN', 'RRHH') @Get('config') config() { return this.service.config(); }
  @Roles('ADMIN', 'RRHH') @Put('config') saveConfig(@Body() dto: ConfigDto, @CurrentUser() u: U) { return this.service.saveConfig(dto, u); }
  @Roles('ADMIN', 'RRHH') @Post() create(@Body() dto: CreateRegularizationDto, @CurrentUser() u: U) { return this.service.create(dto, u); }
  @AnyPermissions(...READERS) @Get(':id') state(@Param('id') id: string, @CurrentUser() u: U) { return this.service.state(id, u); }
  @Roles('ADMIN', 'RRHH') @Get(':id/support-options') supportOptions(@Param('id') id: string, @CurrentUser() u: U) { return this.service.supportOptions(id, u); }
  @Roles('ADMIN', 'RRHH') @Post(':id/support') support(@Param('id') id: string, @Body() dto: SupportDto, @CurrentUser() u: U) { return this.service.setSupport(id, dto, u); }
  @Roles('ADMIN', 'RRHH') @Post(':id/simulate') simulate(@Param('id') id: string, @CurrentUser() u: U) { return this.service.simulate(id, u); }
  @Roles('ADMIN', 'RRHH') @Post(':id/submit') submit(@Param('id') id: string, @CurrentUser() u: U) { return this.service.submit(id, u); }
  @AnyPermissions(...DECIDERS, 'payroll.view', 'payroll.manage') @Post(':id/decision') decide(@Param('id') id: string, @Body() dto: DecisionDto, @CurrentUser() u: U) { return this.service.decide(id, dto, u); }
  @Roles('ADMIN', 'RRHH') @Post(':id/apply') apply(@Param('id') id: string, @CurrentUser() u: U) { return this.service.apply(id, u); }
  @Roles('ADMIN', 'RRHH') @Post(':id/corrections') corrections(@Param('id') id: string, @CurrentUser() u: U) { return this.service.createCorrections(id, u); }
  @Roles('ADMIN', 'RRHH') @Post(':id/reconcile') reconcile(@Param('id') id: string, @CurrentUser() u: U) { return this.service.reconcile(id, u); }
  @Roles('ADMIN', 'RRHH') @Post(':id/impacts/:impactId') impact(@Param('id') id: string, @Param('impactId') impactId: string, @Body() dto: ImpactDto, @CurrentUser() u: U) { return this.service.resolveImpact(id, impactId, dto, u); }
  @Roles('ADMIN', 'RRHH') @Post(':id/cancel') cancel(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() u: U) { return this.service.cancel(id, dto, u); }
}
