import { Body, Controller, Get, Param, Post, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { AnyPermissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { Upload } from '../document-management/document-management.service.js';
import { MAX_DOCUMENT_BYTES } from '../medical-leaves/private-storage.js';
import { JudicialPaymentsService, type AccountDto, type BeneficiaryDto } from './judicial-payments.service.js';
import { MODALITIES, PRODUCTS, type PayModality } from './rj-payment-rules.js';

type U = AuthenticatedUser;
const DAY = /^\d{4}-\d{2}-\d{2}$/, MONEY = /^\d+(\.\d{1,2})?$/, PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/, RUN = /^[0-9.]{7,12}-[0-9kK]$/, PCT = /^\d{1,3}(\.\d{1,2})?$/;
const upload = FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES + 1, files: 1 } });

class BeneficiaryBody implements BeneficiaryDto { @IsString() orderId: string; @IsString() resolutionId: string; @IsString() @Length(3, 60) relation: string; @IsString() @Length(3, 150) alimentaryName: string; @Matches(RUN) alimentaryRun: string; @IsString() @Length(3, 150) receiverName: string; @Matches(RUN) receiverRun: string; @IsOptional() @Matches(PCT) sharePct?: string; @Matches(DAY) validFrom: string; @IsOptional() @Matches(DAY) validTo?: string; @IsOptional() @IsString() replacesId?: string; }
class AccountBody implements AccountDto { @IsString() beneficiaryId: string; @IsString() resolutionId: string; @IsIn([...MODALITIES]) modality: PayModality; @IsOptional() @IsIn([...PRODUCTS]) productType?: string; @IsOptional() @IsString() bankId?: string; @IsOptional() @IsString() @Length(4, 30) accountNumber?: string; @IsString() @Length(3, 150) holderName: string; @Matches(RUN) holderRun: string; @IsOptional() @IsString() @Length(5, 500) equivalentInstrument?: string; @Matches(DAY) authorizedOn: string; @Matches(DAY) validFrom: string; @IsOptional() @Matches(DAY) validTo?: string; }
class ReasonBody { @IsString() @Length(10, 500) reason: string; }
class GenerateBody { @IsString() orderId: string; @Matches(PERIOD) periodKey: string; }
class PayBody { @Matches(MONEY) amount: string; @Matches(DAY) paidOn: string; @IsString() @Length(3, 100) operationId: string; }
class RejectBody extends ReasonBody { @IsOptional() @IsString() @Length(1, 100) operationId?: string; }
class ConciliateBody { @IsString() @Length(3, 100) operationId: string; @Matches(MONEY) bankAmount: string; @IsString() @Length(5, 300) evidence: string; }
class ResolveBody { @IsString() @Length(10, 500) resolution: string; }
class CertificateBody { @IsString() employeeId: string; @IsOptional() @IsString() orderId?: string; @IsOptional() @Matches(PERIOD) periodKey?: string; }

const V = ['judicial.view', 'judicial.manage', 'judicial.verify', 'judicial.approve', 'judicial.payment.prepare', 'judicial.payment.review', 'judicial.payment.authorize', 'judicial.payment.register', 'judicial.legal.review', 'judicial.audit', 'judicial.sensitive'];

/** Cada operación valida además su permiso propio y la segregación por persona en el servicio. */
@Controller('judicial-retentions')
export class JudicialPaymentsController {
  constructor(private readonly s: JudicialPaymentsService) {}
  @AnyPermissions(...V) @Get('destinations') overview(@Query('orderId') orderId?: string) { return this.s.overview(orderId); }
  @AnyPermissions('judicial.manage') @Post('beneficiaries') addB(@Body() d: BeneficiaryBody, @CurrentUser() u: U) { return this.s.addBeneficiary(d, u); }
  @AnyPermissions('judicial.manage') @Post('beneficiaries/:id/document') @UseInterceptors(upload) docB(@Param('id') id: string, @UploadedFile() f: Upload, @CurrentUser() u: U) { return this.s.attachBeneficiaryDocument(id, f, u); }
  @AnyPermissions('judicial.verify') @Post('beneficiaries/:id/review') revB(@Param('id') id: string, @CurrentUser() u: U) { return this.s.reviewBeneficiary(id, u); }
  @AnyPermissions('judicial.approve') @Post('beneficiaries/:id/approve') apB(@Param('id') id: string, @CurrentUser() u: U) { return this.s.approveBeneficiary(id, u); }
  @AnyPermissions('judicial.approve') @Post('beneficiaries/:id/reject') rejB(@Param('id') id: string, @Body() d: ReasonBody, @CurrentUser() u: U) { return this.s.rejectRecord('beneficiary', id, d.reason, u); }
  @AnyPermissions('judicial.sensitive') @Post('beneficiaries/:id/reveal') showB(@Param('id') id: string, @CurrentUser() u: U) { return this.s.reveal('beneficiary', id, u); }
  @AnyPermissions('judicial.manage') @Post('accounts') addA(@Body() d: AccountBody, @CurrentUser() u: U) { return this.s.addAccount(d, u); }
  @AnyPermissions('judicial.manage') @Post('accounts/:id/document') @UseInterceptors(upload) docA(@Param('id') id: string, @UploadedFile() f: Upload, @CurrentUser() u: U) { return this.s.attachAccountDocument(id, f, u); }
  @AnyPermissions('judicial.verify') @Post('accounts/:id/review') revA(@Param('id') id: string, @CurrentUser() u: U) { return this.s.reviewAccount(id, u); }
  @AnyPermissions('judicial.approve') @Post('accounts/:id/approve') apA(@Param('id') id: string, @CurrentUser() u: U) { return this.s.approveAccount(id, u); }
  @AnyPermissions('judicial.approve') @Post('accounts/:id/reject') rejA(@Param('id') id: string, @Body() d: ReasonBody, @CurrentUser() u: U) { return this.s.rejectRecord('account', id, d.reason, u); }
  @AnyPermissions('judicial.sensitive') @Post('accounts/:id/reveal') showA(@Param('id') id: string, @CurrentUser() u: U) { return this.s.reveal('account', id, u); }

  @AnyPermissions(...V) @Get('payments') payments(@Query('status') status?: string) { return this.s.payments(status); }
  @AnyPermissions('judicial.payment.prepare') @Post('payments/generate') generate(@Body() d: GenerateBody, @CurrentUser() u: U) { return this.s.generate(d, u); }
  @AnyPermissions('judicial.payment.prepare') @Post('payments/:id/prepare') prepare(@Param('id') id: string, @CurrentUser() u: U) { return this.s.prepare(id, u); }
  @AnyPermissions('judicial.payment.review') @Post('payments/:id/review') review(@Param('id') id: string, @CurrentUser() u: U) { return this.s.review(id, u); }
  @AnyPermissions('judicial.payment.authorize') @Post('payments/:id/authorize') authorize(@Param('id') id: string, @CurrentUser() u: U) { return this.s.authorize(id, u); }
  @AnyPermissions('judicial.payment.register') @Post('payments/:id/send') send(@Param('id') id: string, @CurrentUser() u: U) { return this.s.send(id, u); }
  @AnyPermissions('judicial.payment.register') @Post('payments/:id/pay') @UseInterceptors(upload) pay(@Param('id') id: string, @Body() d: PayBody, @UploadedFile() f: Upload, @CurrentUser() u: U) { return this.s.registerPayment(id, d, f, u); }
  @AnyPermissions('judicial.payment.register') @Post('payments/:id/reject') reject(@Param('id') id: string, @Body() d: RejectBody, @CurrentUser() u: U) { return this.s.reject(id, d, u); }
  @AnyPermissions('judicial.payment.register') @Post('payments/:id/conciliate') conciliate(@Param('id') id: string, @Body() d: ConciliateBody, @CurrentUser() u: U) { return this.s.conciliate(id, d, u); }
  @AnyPermissions('judicial.payment.authorize') @Post('payments/:id/close') close(@Param('id') id: string, @CurrentUser() u: U) { return this.s.close(id, u); }
  @AnyPermissions('judicial.payment.prepare') @Post('payments/:id/cancel') cancel(@Param('id') id: string, @Body() d: ReasonBody, @CurrentUser() u: U) { return this.s.cancel(id, d.reason, u); }
  @AnyPermissions(...V) @Get('incidents') incidents(@Query('status') status?: string) { return this.s.incidents(status); }
  @AnyPermissions('judicial.manage') @Post('incidents/:id/resolve') resolve(@Param('id') id: string, @Body() d: ResolveBody, @CurrentUser() u: U) { return this.s.resolveIncident(id, d.resolution, u); }
  @AnyPermissions('judicial.audit') @Post('certificates') certificate(@Body() d: CertificateBody, @CurrentUser() u: U) { return this.s.certificate(d, u); }
  @AnyPermissions('judicial.audit') @Get('certificates/:id/pdf') async pdf(@Param('id') id: string, @CurrentUser() u: U, @Res() res: Response) { const f = await this.s.downloadCertificate(id, u); res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(f.fileName)}"`); res.send(f.buffer); }
}
