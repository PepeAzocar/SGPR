import { Body, Controller, Get, Module, Param, ParseIntPipe, Post, Put, Query } from '@nestjs/common';
import { IsArray, IsIn, IsInt, IsObject, IsOptional, IsString } from 'class-validator';
import { AnyPermissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import type { LayoutSpec } from '../common/file-layout/file-layout.js';
import { TwoLevelModule } from '../common/two-level/two-level.module.js';
import { TaxDeclarationsService } from './tax-declarations.service.js';

type U = AuthenticatedUser;
class DesignDto { @IsIn(['1887', '1879']) formType: string; @IsInt() taxYear: number; @IsObject() spec: LayoutSpec; @IsOptional() @IsString() technicalSource?: string; }
class FactorsDto { @IsInt() taxYear: number; @IsString() source: string; @IsArray() factors: Array<{ month: number; factor: string }>; }
class CreateDto { @IsIn(['1887', '1879']) formType: string; @IsInt() taxYear: number; @IsString() legalEntityId: string; }
class DecisionDto { @IsIn(['APROBAR', 'RECHAZAR']) decision: 'APROBAR' | 'RECHAZAR'; @IsOptional() @IsString() comment?: string; }
const V = ['payroll.tax.manage', 'payroll.tax.design.publish', 'payroll.tax.review', 'payroll.tax.approve', 'payroll.tax.issue'];

@Controller('tax-declarations')
export class TaxDeclarationsController {
  constructor(private readonly s: TaxDeclarationsService) {}
  @AnyPermissions(...V) @Get('designs') designs(@Query('formType') f?: string) { return this.s.designs(f); }
  @AnyPermissions('payroll.tax.manage') @Put('designs') save(@Body() d: DesignDto, @CurrentUser() u: U) { return this.s.saveDesign(d, u); }
  @AnyPermissions('payroll.tax.design.publish') @Post('designs/:id/publish') publish(@Param('id') id: string, @CurrentUser() u: U) { return this.s.publishDesign(id, u); }
  @AnyPermissions(...V) @Get('factors/:year') factors(@Param('year', ParseIntPipe) y: number) { return this.s.factors(y); }
  @AnyPermissions('payroll.tax.manage') @Post('factors') load(@Body() d: FactorsDto, @CurrentUser() u: U) { return this.s.loadFactors(d, u); }
  @AnyPermissions('payroll.tax.issue') @Get('certificates/:id') cert(@Param('id') id: string, @CurrentUser() u: U) { return this.s.certificate(id, u); }
  @AnyPermissions(...V) @Get() list() { return this.s.list(); }
  @AnyPermissions('payroll.tax.manage') @Post() create(@Body() d: CreateDto, @CurrentUser() u: U) { return this.s.create(d, u); }
  @AnyPermissions(...V) @Get(':id') state(@Param('id') id: string, @CurrentUser() u: U) { return this.s.state(id, u); }
  @AnyPermissions('payroll.tax.manage') @Post(':id/refresh') refresh(@Param('id') id: string, @CurrentUser() u: U) { return this.s.refresh(id, u); }
  @AnyPermissions('payroll.tax.manage') @Post(':id/submit') submit(@Param('id') id: string, @CurrentUser() u: U) { return this.s.submit(id, u); }
  @AnyPermissions(...V) @Post(':id/decision') decide(@Param('id') id: string, @Body() d: DecisionDto, @CurrentUser() u: U) { return this.s.decide(id, d, u); }
  @AnyPermissions('payroll.tax.issue') @Post(':id/issue') issue(@Param('id') id: string, @CurrentUser() u: U) { return this.s.issue(id, u); }
  @AnyPermissions('payroll.tax.issue') @Get(':id/download') download(@Param('id') id: string, @CurrentUser() u: U) { return this.s.download(id, u); }
  @AnyPermissions('payroll.tax.manage') @Post(':id/rectify') rectify(@Param('id') id: string, @CurrentUser() u: U) { return this.s.rectify(id, u); }
}

@Module({ imports: [TwoLevelModule], controllers: [TaxDeclarationsController], providers: [TaxDeclarationsService] })
export class TaxDeclarationsModule {}
