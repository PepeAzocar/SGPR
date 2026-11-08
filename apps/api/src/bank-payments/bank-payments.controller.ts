import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsArray, IsIn, IsObject, IsOptional, IsString, Length, Matches, ValidateNested } from 'class-validator';
import { AnyPermissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import type { LayoutSpec } from '../common/file-layout/file-layout.js';
import { BankPaymentsService } from './bank-payments.service.js';
import type { BankOutcome } from './bank-rules.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
class FormatDto { @IsString() @Length(2, 40) code: string; @IsString() @Length(2, 150) name: string; @IsString() payerBankId: string; }
class DraftDto { @IsObject() spec: LayoutSpec; @IsOptional() @IsString() technicalSource?: string; }
class BatchDto { @IsIn(['NOMINA', 'CORRECCION', 'EXTRAORDINARIO', 'HONORARIOS']) sourceType: string; @IsString() sourceId: string; @IsString() formatId: string; @Matches(DAY) paymentDate: string; }
class DecisionDto { @IsIn(['APROBAR', 'RECHAZAR']) decision: 'APROBAR' | 'RECHAZAR'; @IsOptional() @IsString() comment?: string; }
class ReasonDto { @IsString() @Length(10, 500) reason: string; }
class EvidenceDto { @IsString() @Length(5, 300) evidence: string; }
class LineDto { @IsString() transferId: string; @IsIn(['ACEPTADA', 'RECHAZADA', 'EJECUTADA', 'DEVUELTA']) outcome: BankOutcome; @IsOptional() @IsString() confirmedAmount?: string; @IsOptional() @IsString() bankReference?: string; @IsOptional() @Matches(DAY) executedOn?: string; }
class ResponseDto extends EvidenceDto { @IsArray() @ValidateNested({ each: true }) @Type(() => LineDto) lines: LineDto[]; }
class RetryDto { @IsOptional() @IsArray() @IsString({ each: true }) transferIds?: string[]; @Matches(DAY) paymentDate: string; }

const VIEW = ['payroll.bank.view', 'payroll.bank.generate', 'payroll.bank.review', 'payroll.bank.approve', 'payroll.bank.download', 'payroll.bank.reconcile'];
type U = AuthenticatedUser;

/** Cada operación valida además su permiso propio y la segregación en el servicio. */
@Controller('bank-payments')
export class BankPaymentsController {
  constructor(private readonly s: BankPaymentsService) {}
  @AnyPermissions(...VIEW, 'payroll.bank.format.manage', 'payroll.bank.format.publish') @Get('formats') formats() { return this.s.formats(); }
  @AnyPermissions('payroll.bank.format.manage') @Post('formats') createFormat(@Body() d: FormatDto, @CurrentUser() u: U) { return this.s.createFormat(d, u); }
  @AnyPermissions('payroll.bank.format.manage') @Put('formats/:id/draft') draft(@Param('id') id: string, @Body() d: DraftDto, @CurrentUser() u: U) { return this.s.saveDraft(id, d, u); }
  @AnyPermissions('payroll.bank.format.manage', 'payroll.bank.format.publish') @Get('format-versions/:id/preview') preview(@Param('id') id: string) { return this.s.preview(id); }
  @AnyPermissions('payroll.bank.format.publish') @Post('format-versions/:id/publish') publish(@Param('id') id: string, @CurrentUser() u: U) { return this.s.publish(id, u); }
  @AnyPermissions(...VIEW) @Get('batches') list(@Query('status') st?: string) { return this.s.list(st); }
  @AnyPermissions('payroll.bank.generate') @Post('batches') create(@Body() d: BatchDto, @CurrentUser() u: U) { return this.s.create(d, u); }
  @AnyPermissions(...VIEW) @Get('batches/:id') state(@Param('id') id: string, @CurrentUser() u: U) { return this.s.state(id, u); }
  @AnyPermissions('payroll.bank.generate') @Post('batches/:id/submit') submit(@Param('id') id: string, @CurrentUser() u: U) { return this.s.submit(id, u); }
  @AnyPermissions('payroll.bank.review', 'payroll.bank.approve', 'payroll.bank.generate', 'payroll.bank.view') @Post('batches/:id/decision') decide(@Param('id') id: string, @Body() d: DecisionDto, @CurrentUser() u: U) { return this.s.decide(id, d, u); }
  @AnyPermissions('payroll.bank.generate') @Post('batches/:id/cancel') cancel(@Param('id') id: string, @Body() d: ReasonDto, @CurrentUser() u: U) { return this.s.cancel(id, d.reason, u); }
  @AnyPermissions('payroll.bank.download') @Post('batches/:id/file') file(@Param('id') id: string, @CurrentUser() u: U) { return this.s.generateFile(id, u); }
  @AnyPermissions('payroll.bank.download') @Get('batches/:id/download') download(@Param('id') id: string, @CurrentUser() u: U) { return this.s.download(id, u); }
  @AnyPermissions('payroll.bank.reconcile') @Post('batches/:id/uploaded') uploaded(@Param('id') id: string, @Body() d: EvidenceDto, @CurrentUser() u: U) { return this.s.markUploaded(id, d, u); }
  @AnyPermissions('payroll.bank.reconcile') @Post('batches/:id/response') response(@Param('id') id: string, @Body() d: ResponseDto, @CurrentUser() u: U) { return this.s.bankResponse(id, d, u); }
  @AnyPermissions('payroll.bank.reconcile') @Post('batches/:id/reconcile') reconcile(@Param('id') id: string, @Body() d: EvidenceDto, @CurrentUser() u: U) { return this.s.reconcile(id, d, u); }
  @AnyPermissions('payroll.bank.generate') @Post('batches/:id/retry') retry(@Param('id') id: string, @Body() d: RetryDto, @CurrentUser() u: U) { return this.s.retry(id, d, u); }
}
