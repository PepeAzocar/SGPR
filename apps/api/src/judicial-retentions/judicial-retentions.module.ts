import { Body, Controller, Get, Module, Param, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Length, Matches, Min, ValidateNested } from 'class-validator';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { AnyPermissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { DocumentManagementModule } from '../document-management/document-management.module.js';
import type { Upload } from '../document-management/document-management.service.js';
import { LegalParametersModule } from '../legal-parameters/legal-parameters.module.js';
import { MAX_DOCUMENT_BYTES } from '../medical-leaves/private-storage.js';
import { JudicialRetentionsService, type OrderDto, type PayeeDto, type ResolutionDto, type SimulationDto } from './judicial-retentions.service.js';
import { BASES, MODALITIES, ORDER_STATES, ORDER_TYPES, RESOLUTION_KINDS, type BaseCode, type Modality, type OrderState, type OrderType, type ResolutionKind } from './rj-rules.js';

type U = AuthenticatedUser;
const DAY = /^\d{4}-\d{2}-\d{2}$/, MONEY = /^\d+(\.\d{1,4})?$/, PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
const upload = FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES + 1, files: 1 } });

class ResolutionBody implements ResolutionDto {
  @IsIn([...RESOLUTION_KINDS]) kind: ResolutionKind; @IsString() @Length(1, 60) resolutionNumber: string; @Matches(DAY) resolutionDate: string; @Matches(DAY) notificationDate: string; @Matches(DAY) legalEffectDate: string; @Matches(PERIOD) firstPayrollPeriod: string;
  @IsOptional() @Matches(DAY) validTo?: string; @IsOptional() @IsIn([...MODALITIES]) modality?: Modality; @IsOptional() @Matches(MONEY) value?: string; @IsOptional() @IsIn([...BASES]) baseCode?: BaseCode; @IsOptional() @IsInt() @Min(1) installments?: number; @IsOptional() @IsString() @Length(0, 1000) conditions?: string;
}
class OrderBody implements OrderDto {
  @IsString() legalEntityId: string; @IsString() employeeId: string; @IsOptional() @IsString() contractId?: string; @IsIn([...ORDER_TYPES]) type: OrderType; @IsString() @Length(3, 200) court: string; @IsOptional() @IsString() @Length(1, 40) rit?: string; @IsOptional() @IsString() @Length(1, 40) ruc?: string;
  @IsOptional() @IsBoolean() appliesToFees?: boolean; @IsOptional() @IsString() replacesOrderId?: string; @ValidateNested() @Type(() => ResolutionBody) resolution: ResolutionBody;
}
class PayeeBody implements PayeeDto { @IsString() @Length(3, 150) holderName: string; @IsString() @Length(8, 12) holderRut: string; @IsString() bankId: string; @IsString() @Length(2, 30) accountType: string; @IsString() @Length(4, 30) accountNumber: string; @IsString() @Length(5, 300) evidence: string; }
class ReasonBody { @IsString() @Length(10, 500) reason: string; }
class StateBody extends ReasonBody { @IsIn([...ORDER_STATES]) to: OrderState; }
class SimBody implements SimulationDto { @IsString() orderId: string; @Matches(PERIOD) period: string; @Matches(MONEY) totalHaberes: string; @Matches(MONEY) imponible: string; @Matches(MONEY) tributable: string; @Matches(MONEY) legalDeductions: string; }
class AccrualBody { @IsString() orderId: string; @Matches(PERIOD) periodKey: string; @IsString() @Length(1, 50) debitAccount: string; @IsString() @Length(1, 50) creditAccount: string; @IsString() @Length(5, 300) evidence: string; }
class PaymentBody { @IsString() orderId: string; @Matches(PERIOD) periodKey: string; @Matches(/^\d+(\.\d{1,2})?$/) amount: string; }
class RegisterBody { @IsString() @Length(3, 100) bankReference: string; @Matches(DAY) transferDate: string; }
class EvidenceBody { @IsString() @Length(5, 300) evidence: string; }
class ReviewBody { @IsString() employeeId: string; @IsOptional() @IsString() orderId?: string; @IsIn(['PRELACION', 'ART_36', 'FINIQUITO', 'HONORARIOS', 'LICENCIA', 'OTRO']) kind: string; @IsString() @Length(10, 1000) detail: string; }
class ResolveBody { @IsString() @Length(10, 1000) resolution: string; }
class AuditBody { @IsOptional() @IsString() legalEntityId?: string; }

const V = ['judicial.view', 'judicial.manage', 'judicial.verify', 'judicial.approve', 'judicial.payment.prepare', 'judicial.payment.review', 'judicial.payment.authorize', 'judicial.payment.register', 'judicial.legal.review', 'judicial.audit'];

/** Cada operación valida además su permiso propio y la segregación por persona en el servicio. */
@Controller('judicial-retentions')
export class JudicialRetentionsController {
  constructor(private readonly s: JudicialRetentionsService) {}
  @AnyPermissions(...V) @Get('orders') list(@Query('employeeId') employeeId?: string, @Query('status') status?: string) { return this.s.list({ employeeId, status }); }
  @AnyPermissions(...V) @Get('orders/:id') get(@Param('id') id: string, @CurrentUser() u: U) { return this.s.get(id, u); }
  @AnyPermissions('judicial.manage') @Post('orders') create(@Body() d: OrderBody, @CurrentUser() u: U) { return this.s.create(d, u); }
  @AnyPermissions('judicial.manage') @Post('orders/:id/resolutions') addResolution(@Param('id') id: string, @Body() d: ResolutionBody, @CurrentUser() u: U) { return this.s.addResolution(id, d, u); }
  @AnyPermissions('judicial.manage') @Post('orders/:id/state') state(@Param('id') id: string, @Body() d: StateBody, @CurrentUser() u: U) { return this.s.changeState(id, d.to, d.reason, u); }
  @AnyPermissions('judicial.manage') @Post('orders/:id/payees') addPayee(@Param('id') id: string, @Body() d: PayeeBody, @CurrentUser() u: U) { return this.s.addPayee(id, d, u); }
  @AnyPermissions('judicial.verify') @Post('payees/:id/verify') verifyPayee(@Param('id') id: string, @CurrentUser() u: U) { return this.s.verifyPayee(id, u); }
  @AnyPermissions('judicial.manage') @Post('resolutions/:id/document') @UseInterceptors(upload) attach(@Param('id') id: string, @UploadedFile() f: Upload, @CurrentUser() u: U) { return this.s.attachDocument(id, f, u); }
  @AnyPermissions('judicial.verify') @Post('resolutions/:id/verify') verify(@Param('id') id: string, @CurrentUser() u: U) { return this.s.verifyDocument(id, u); }
  @AnyPermissions('judicial.approve') @Post('resolutions/:id/approve') approve(@Param('id') id: string, @CurrentUser() u: U) { return this.s.approve(id, u); }
  @AnyPermissions('judicial.approve') @Post('resolutions/:id/reject') reject(@Param('id') id: string, @Body() d: ReasonBody, @CurrentUser() u: U) { return this.s.reject(id, d.reason, u); }
  @AnyPermissions(...V) @Post('simulate') simulate(@Body() d: SimBody) { return this.s.simulate(d); }
  @AnyPermissions(...V) @Get('ledger') ledger(@Query('legalEntityId') legalEntityId?: string, @Query('period') period?: string) { return this.s.ledger({ legalEntityId, period }); }
  @AnyPermissions('judicial.payment.prepare') @Post('accruals') accrue(@Body() d: AccrualBody, @CurrentUser() u: U) { return this.s.accrue(d, u); }
  @AnyPermissions(...V) @Get('payments') payments(@Query('status') status?: string) { return this.s.payments(status); }
  @AnyPermissions('judicial.payment.prepare') @Post('payments') prepare(@Body() d: PaymentBody, @CurrentUser() u: U) { return this.s.preparePayment(d, u); }
  @AnyPermissions('judicial.payment.review') @Post('payments/:id/review') review(@Param('id') id: string, @CurrentUser() u: U) { return this.s.review(id, u); }
  @AnyPermissions('judicial.payment.authorize') @Post('payments/:id/authorize') authorize(@Param('id') id: string, @CurrentUser() u: U) { return this.s.authorize(id, u); }
  @AnyPermissions('judicial.payment.register') @Post('payments/:id/register') @UseInterceptors(upload) register(@Param('id') id: string, @Body() d: RegisterBody, @UploadedFile() f: Upload, @CurrentUser() u: U) { return this.s.register(id, d, f, u); }
  @AnyPermissions('judicial.payment.register') @Post('payments/:id/conciliate') conciliate(@Param('id') id: string, @Body() d: EvidenceBody, @CurrentUser() u: U) { return this.s.conciliate(id, d.evidence, u); }
  @AnyPermissions('judicial.payment.prepare') @Post('payments/:id/cancel') cancel(@Param('id') id: string, @Body() d: ReasonBody, @CurrentUser() u: U) { return this.s.cancelPayment(id, d.reason, u); }
  @AnyPermissions(...V) @Get('reviews') reviews(@Query('status') status?: string) { return this.s.reviews(status); }
  @AnyPermissions('judicial.manage') @Post('reviews') addReview(@Body() d: ReviewBody, @CurrentUser() u: U) { return this.s.addReview(d, u); }
  @AnyPermissions('judicial.legal.review') @Post('reviews/:id/resolve') resolve(@Param('id') id: string, @Body() d: ResolveBody, @CurrentUser() u: U) { return this.s.resolveReview(id, d.resolution, u); }
  @AnyPermissions('judicial.audit') @Post('audit/run') audit(@Body() d: AuditBody, @CurrentUser() u: U) { return this.s.runAudit(d.legalEntityId, u); }
  @AnyPermissions('judicial.audit', 'judicial.view') @Get('audit/runs') runs() { return this.s.auditRuns(); }
  @AnyPermissions('judicial.audit', 'judicial.view') @Get('events') events() { return this.s.events(); }
}

@Module({ imports: [DocumentManagementModule, LegalParametersModule], controllers: [JudicialRetentionsController], providers: [JudicialRetentionsService] })
export class JudicialRetentionsModule {}
