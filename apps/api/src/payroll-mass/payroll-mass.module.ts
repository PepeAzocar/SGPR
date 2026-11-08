import { Body, Controller, Get, Module, Param, Post } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsArray, IsIn, IsObject, IsOptional, IsString, Length, Matches, ValidateNested } from 'class-validator';
import { AnyPermissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PayrollCalendarModule } from '../payroll-calendar/payroll-calendar.module.js';
import { PayrollRunModule } from '../payroll-run/payroll-run.module.js';
import { TargetGroupsModule } from '../target-groups/target-groups.module.js';
import { TwoLevelModule } from '../common/two-level/two-level.module.js';
import { MassCorrectionsService, type MassDto } from './mass-corrections.service.js';
import { ExtraPaymentsService, type ExtraDto } from './extra-payments.service.js';
import type { MassMode } from './mass-rules.js';

type U = AuthenticatedUser;
class RowDto { @IsString() rut: string; @IsString() amount: string; row: number; }
class CreateMassDto implements MassDto {
  @IsString() legalEntityId: string; @IsString() payrollPeriodId: string; @IsString() conceptId: string; @IsIn(['FIJO', 'PORCENTAJE', 'DIFERENCIADO']) mode: MassMode;
  @IsOptional() @IsString() value?: string; @IsOptional() @IsString() baseConceptCode?: string; @IsString() @Length(10, 500) reason: string; @IsObject() criteria: MassDto['criteria'];
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => RowDto) rows?: RowDto[];
}
class ImportDto { @IsString() base64: string; @IsString() fileName: string; }
class ReasonDto { @IsString() @Length(10, 500) reason: string; }
class DecisionDto { @IsIn(['APROBAR', 'RECHAZAR']) decision: 'APROBAR' | 'RECHAZAR'; @IsOptional() @IsString() comment?: string; }
class BeneficiaryDto { @IsString() employeeId: string; @IsString() accruedAmount: string; @IsString() advanceAmount: string; }
class CreateExtraDto implements ExtraDto {
  @IsString() legalEntityId: string; @IsString() conceptId: string; @IsOptional() @IsString() advanceConceptId?: string; @Matches(/^\d{4}-\d{2}-\d{2}$/) accrualDate: string; @IsString() imputationPeriodId: string;
  @IsString() @Length(5, 300) description: string; @IsString() @Length(5, 300) legalBasis: string; @IsArray() @ValidateNested({ each: true }) @Type(() => BeneficiaryDto) beneficiaries: BeneficiaryDto[];
}

const MV = ['payroll.mass.request', 'payroll.view', 'payroll.manage'];
@Controller('payroll-mass')
export class MassCorrectionsController {
  constructor(private readonly s: MassCorrectionsService) {}
  @AnyPermissions(...MV) @Get() list() { return this.s.list(); }
  @AnyPermissions('payroll.mass.request') @Post('prevalidate') pre(@Body() d: ImportDto, @CurrentUser() u: U) { return this.s.prevalidate(d, u); }
  @AnyPermissions('payroll.mass.request') @Post() create(@Body() d: CreateMassDto, @CurrentUser() u: U) { return this.s.create(d, u); }
  @AnyPermissions(...MV) @Get(':id') state(@Param('id') id: string) { return this.s.state(id); }
  @AnyPermissions('payroll.mass.request') @Post(':id/simulate') sim(@Param('id') id: string, @CurrentUser() u: U) { return this.s.simulate(id, u); }
  @AnyPermissions('payroll.mass.request') @Post(':id/confirm') confirm(@Param('id') id: string, @CurrentUser() u: U) { return this.s.confirm(id, u); }
  @AnyPermissions('payroll.mass.request') @Post(':id/cancel') cancel(@Param('id') id: string, @Body() d: ReasonDto, @CurrentUser() u: U) { return this.s.cancel(id, d.reason, u); }
}

const EV = ['payroll.extra.request', 'payroll.extra.review', 'payroll.extra.approve', 'payroll.extra.impute', 'payroll.view', 'payroll.manage'];
@Controller('extra-payments')
export class ExtraPaymentsController {
  constructor(private readonly s: ExtraPaymentsService) {}
  @AnyPermissions(...EV) @Get() list() { return this.s.list(); }
  @AnyPermissions('payroll.extra.request') @Post() create(@Body() d: CreateExtraDto, @CurrentUser() u: U) { return this.s.create(d, u); }
  @AnyPermissions(...EV) @Get(':id') state(@Param('id') id: string, @CurrentUser() u: U) { return this.s.state(id, u); }
  @AnyPermissions('payroll.extra.request') @Post(':id/submit') submit(@Param('id') id: string, @CurrentUser() u: U) { return this.s.submit(id, u); }
  @AnyPermissions(...EV) @Post(':id/decision') decide(@Param('id') id: string, @Body() d: DecisionDto, @CurrentUser() u: U) { return this.s.decide(id, d, u); }
  @AnyPermissions('payroll.extra.impute') @Post(':id/impute') impute(@Param('id') id: string, @CurrentUser() u: U) { return this.s.impute(id, u); }
  @AnyPermissions('payroll.extra.request') @Post(':id/cancel') cancel(@Param('id') id: string, @Body() d: ReasonDto, @CurrentUser() u: U) { return this.s.cancel(id, d.reason, u); }
}

@Module({
  imports: [PayrollRunModule, PayrollCalendarModule, TargetGroupsModule, TwoLevelModule],
  controllers: [MassCorrectionsController, ExtraPaymentsController],
  providers: [MassCorrectionsService, ExtraPaymentsService],
})
export class PayrollMassModule {}
