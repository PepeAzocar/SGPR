import { Body, Controller, Get, Module, Param, Post, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Transform, Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsOptional, IsString, Length, Matches, ValidateNested } from 'class-validator';
import type { Response } from 'express';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { AnyPermissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { ContractsModule } from '../contracts/contracts.module.js';
import { DocumentManagementModule } from '../document-management/document-management.module.js';
import type { Upload } from '../document-management/document-management.service.js';
import { LegalParametersModule } from '../legal-parameters/legal-parameters.module.js';
import { MAX_DOCUMENT_BYTES } from '../medical-leaves/private-storage.js';
import { PayrollResultsModule } from '../payroll-results/payroll-results.module.js';
import { PortalModule } from '../portal/portal.module.js';
import { SeparationsService, type CalcDto, type CaseDto } from './separations.service.js';
import type { Deduction, ExtraItem } from './fin-rules.js';

type U = AuthenticatedUser;
const DAY = /^\d{4}-\d{2}-\d{2}$/, MONEY = /^\d+(\.\d{1,2})?$/, PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
const upload = FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES + 1, files: 1 } });
const bool = ({ value }: { value: unknown }) => (value === 'true' || value === true ? true : value === 'false' || value === false ? false : undefined);

class CaseBody implements CaseDto { @IsString() legalEntityId: string; @IsString() employeeId: string; @IsString() contractId: string; @IsOptional() @IsString() @Length(1, 200) establishment?: string; @IsOptional() @Matches(DAY) recognizedFrom?: string; @Matches(DAY) proposedEnd: string; @IsString() @Length(2, 40) causeCode: string; @IsString() @Length(1, 4000) grounds: string; @IsOptional() @IsString() @Length(0, 2000) legalNotes?: string; }
class ChangeBody { @IsOptional() @IsString() @Length(2, 40) causeCode?: string; @IsOptional() @Matches(DAY) proposedEnd?: string; @IsOptional() @Matches(DAY) recognizedFrom?: string; @IsOptional() @IsString() @Length(1, 4000) grounds?: string; @IsString() @Length(10, 500) reason: string; }
class ReasonBody { @IsString() @Length(10, 1000) reason: string; }
class EvidenceBody { @IsString() @Length(5, 500) evidence: string; }
class ControlBody { @IsIn(['OK', 'ALERTA', 'BLOQUEA']) outcome: string; @IsString() @Length(3, 1000) detail: string; }
class DecisionBody { @IsIn(['APROBAR', 'RECHAZAR', 'OBSERVAR']) decision: 'APROBAR'; @IsOptional() @IsString() @Length(0, 1000) comment?: string; }
class PensionBody { @IsString() @Length(2, 30) institution: string; @Matches(PERIOD) periodKey: string; @IsOptional() @Transform(bool) @IsBoolean() declared?: boolean; @IsOptional() @Transform(bool) @IsBoolean() paid?: boolean; @IsOptional() @Matches(MONEY) difference?: string; }
class NoticeBody { @IsOptional() @Matches(DAY) noticeGivenOn?: string; @IsString() @Length(3, 100) settlementMode: string; }
class TaskBody { @Matches(DAY) doneOn: string; @IsString() @Length(2, 120) externalRef: string; @IsString() @Length(2, 150) responsible: string; }
class RetentionBody { @IsString() orderId: string; @IsIn(['REMUNERACION', 'INDEMNIZACION', 'FERIADO']) component: 'REMUNERACION'; @Matches(MONEY) amount: string; @IsString() @Length(5, 500) basis: string; }
class ExtraBody implements ExtraItem { @IsString() code: string; @IsString() name: string; @IsIn(['REMUNERACION', 'INDEMNIZACION']) group: 'REMUNERACION'; @Matches(MONEY) amount: string; @IsIn(['REMUNERACION_NOMINA', 'LEGAL', 'CONVENCIONAL', 'VOLUNTARIA', 'SENTENCIA', 'ESTATUTO']) kind: 'LEGAL'; @IsString() @Length(3, 300) basis: string; @IsOptional() @IsBoolean() taxReviewed?: boolean; }
class DeductionBody implements Deduction { @IsString() code: string; @IsString() name: string; @Matches(MONEY) amount: string; @IsIn(['REMUNERACION', 'FINIQUITO']) scope: 'REMUNERACION'; @IsString() @Length(3, 300) basis: string; @IsBoolean() authorized: boolean; }
class CalcBody implements CalcDto { @IsIn(['SIMULACION', 'DEFINITIVO']) kind: 'SIMULACION'; @IsOptional() @Matches(MONEY) fixedMonthly?: string; @IsOptional() @IsArray() variableLast3?: string[]; @IsOptional() @IsIn(['IMPUTA', 'NO_IMPUTA']) afcDecision?: 'IMPUTA'; @IsOptional() @Matches(MONEY) afcCertificateAmount?: string; @IsOptional() @ValidateNested({ each: true }) @Type(() => ExtraBody) extras?: ExtraBody[]; @IsOptional() @ValidateNested({ each: true }) @Type(() => DeductionBody) deductions?: DeductionBody[]; }
class RatifyBody { @IsIn(['PRESENCIAL', 'ELECTRONICA_DT', 'EXCEPCION']) mode: 'PRESENCIAL'; @IsIn(['ACEPTADO', 'CON_RESERVA', 'RECHAZADO', 'NO_FIRMADO', 'NO_EXIGIBLE']) result: 'ACEPTADO'; @Matches(DAY) ratifiedOn: string; @IsOptional() @IsString() officerName?: string; @IsOptional() @IsString() officerKind?: string; @IsOptional() @IsString() office?: string; @IsString() @Length(2, 120) reference: string; @IsOptional() @IsString() @Length(0, 2000) reservation?: string; @IsOptional() @Matches(DAY) paymentDue?: string; }
class InstallmentBody { @Matches(MONEY) amount: string; @Matches(DAY) dueDate: string; @IsOptional() @Matches(MONEY) interest?: string; @IsOptional() @IsString() readjustment?: string; }
class PrepareBody { @IsIn(['TRANSFERENCIA', 'VALE_VISTA', 'OTRO']) method: 'TRANSFERENCIA'; @IsOptional() @ValidateNested({ each: true }) @Type(() => InstallmentBody) installments?: InstallmentBody[]; @IsOptional() @IsString() @Length(5, 500) accelerationClause?: string; }
class PayBody { @Matches(MONEY) amount: string; @Matches(DAY) paidOn: string; @IsString() @Length(3, 100) operationId: string; }
class ConciliateBody extends EvidenceBody { @IsString() @Length(3, 100) operationId: string; @Matches(MONEY) bankAmount: string; }
class CloseBody { @IsOptional() @IsString() @Length(0, 1000) reason?: string; }
class LevelBody { level: number; @IsString() name: string; @IsString() permission: string; }
class ConfigBody { @IsString() legalEntityId: string; @IsArray() levels: LevelBody[]; @IsBoolean() financeRequired: boolean; }

const V = ['finiquito.view', 'finiquito.manage', 'finiquito.calculate', 'finiquito.legal.validate', 'finiquito.approve.l1', 'finiquito.approve.l2', 'finiquito.approve.finance', 'finiquito.ratify', 'finiquito.payment.prepare', 'finiquito.payment.review', 'finiquito.payment.authorize', 'finiquito.payment.register', 'finiquito.audit'];
const A = ['finiquito.approve.l1', 'finiquito.approve.l2', 'finiquito.approve.finance'];

/** Cada operación valida además su permiso propio y la segregación por persona en el servicio. */
@Controller('separations')
export class SeparationsController {
  constructor(private readonly s: SeparationsService) {}
  @AnyPermissions(...V) @Get('matrix') matrix() { return this.s.matrix(); }
  @AnyPermissions('finiquito.legal.validate') @Post('matrix/:id/validate') validate(@Param('id') id: string, @Body() d: EvidenceBody, @CurrentUser() u: U) { return this.s.validateRule(id, d.evidence, u); }
  @AnyPermissions('finiquito.legal.validate') @Post('regimes/:regime/activate') activate(@Param('regime') r: string, @Body() d: ReasonBody, @CurrentUser() u: U) { return this.s.activateRegime(r, d.reason, u); }
  @AnyPermissions(...V) @Get('config/:legalEntityId') config(@Param('legalEntityId') id: string) { return this.s.config(id); }
  @AnyPermissions('finiquito.legal.validate') @Post('config') saveConfig(@Body() d: ConfigBody, @CurrentUser() u: U) { return this.s.saveConfig(d, u); }
  @AnyPermissions(...V) @Get('cases') list(@Query() q: Record<string, string>) { return this.s.list(q); }
  @AnyPermissions('finiquito.manage') @Post('cases') create(@Body() d: CaseBody, @CurrentUser() u: U) { return this.s.create(d, u); }
  @AnyPermissions(...V) @Get('cases/:id') get(@Param('id') id: string, @CurrentUser() u: U) { return this.s.get(id, u); }
  @AnyPermissions('finiquito.manage') @Post('cases/:id/change') change(@Param('id') id: string, @Body() d: ChangeBody, @CurrentUser() u: U) { return this.s.change(id, d, u); }
  @AnyPermissions('finiquito.manage') @Post('cases/:id/submit') submit(@Param('id') id: string, @CurrentUser() u: U) { return this.s.submit(id, u); }
  @AnyPermissions('finiquito.manage') @Post('cases/:id/review') back(@Param('id') id: string, @CurrentUser() u: U) { return this.s.backToReview(id, u); }
  @AnyPermissions('finiquito.manage') @Post('cases/:id/judicialize') judicial(@Param('id') id: string, @Body() d: ReasonBody, @CurrentUser() u: U) { return this.s.judicialize(id, d.reason, u); }
  @AnyPermissions('finiquito.manage') @Post('cases/:id/controls/:code') @UseInterceptors(upload) control(@Param('id') id: string, @Param('code') code: string, @Body() d: ControlBody, @UploadedFile() f: Upload | undefined, @CurrentUser() u: U) { return this.s.setControl(id, code, d, f, u); }
  @AnyPermissions(...A) @Post('cases/:id/decide/:stage') decide(@Param('id') id: string, @Param('stage') stage: 'SOLICITUD' | 'CALCULO', @Body() d: DecisionBody, @CurrentUser() u: U) { return this.s.decide(id, stage, d, u); }
  @AnyPermissions('finiquito.manage') @Post('cases/:id/pensions') @UseInterceptors(upload) pension(@Param('id') id: string, @Body() d: PensionBody, @UploadedFile() f: Upload | undefined, @CurrentUser() u: U) { return this.s.addPension(id, d, f, u); }
  @AnyPermissions('finiquito.manage') @Post('cases/:id/notice') notice(@Param('id') id: string, @Body() d: NoticeBody, @CurrentUser() u: U) { return this.s.generateNotice(id, d, u); }
  @AnyPermissions('finiquito.manage') @Post('tasks/:id/register') @UseInterceptors(upload) task(@Param('id') id: string, @Body() d: TaskBody, @UploadedFile() f: Upload, @CurrentUser() u: U) { return this.s.registerTask(id, d, f, u); }
  @AnyPermissions('finiquito.manage') @Post('tasks/:id/skip') skip(@Param('id') id: string, @Body() d: ReasonBody, @CurrentUser() u: U) { return this.s.skipTask(id, d.reason, u); }
  @AnyPermissions('finiquito.manage') @Post('cases/:id/apply-termination') term(@Param('id') id: string, @CurrentUser() u: U) { return this.s.applyTermination(id, u); }
  @AnyPermissions('finiquito.calculate') @Post('cases/:id/retentions') retention(@Param('id') id: string, @Body() d: RetentionBody, @CurrentUser() u: U) { return this.s.addRetention(id, d, u); }
  @AnyPermissions('finiquito.manage') @Post('cases/:id/judicial-declaration') dj(@Param('id') id: string, @CurrentUser() u: U) { return this.s.judicialDeclaration(id, u); }
  @AnyPermissions('finiquito.calculate') @Post('cases/:id/calculate') calc(@Param('id') id: string, @Body() d: CalcBody, @CurrentUser() u: U) { return this.s.calculate(id, d.kind, d, u); }
  @AnyPermissions('finiquito.manage') @Post('cases/:id/settlement') settlement(@Param('id') id: string, @CurrentUser() u: U) { return this.s.generateSettlement(id, u); }
  @AnyPermissions('finiquito.ratify') @Post('cases/:id/ratify') @UseInterceptors(upload) ratify(@Param('id') id: string, @Body() d: RatifyBody, @UploadedFile() f: Upload, @CurrentUser() u: U) { return this.s.ratify(id, d, f, u); }
  @AnyPermissions('finiquito.payment.prepare') @Post('cases/:id/payments') prepare(@Param('id') id: string, @Body() d: PrepareBody, @CurrentUser() u: U) { return this.s.preparePayments(id, d, u); }
  @AnyPermissions('finiquito.approve.l2') @Post('cases/:id/close') close(@Param('id') id: string, @Body() d: CloseBody, @CurrentUser() u: U) { return this.s.close(id, d.reason, u); }
  @AnyPermissions(...V) @Get('payments') payments() { return this.s.allPayments(); }
  @AnyPermissions('finiquito.payment.review') @Post('payments/:id/review') review(@Param('id') id: string, @CurrentUser() u: U) { return this.s.review(id, u); }
  @AnyPermissions('finiquito.payment.authorize') @Post('payments/:id/authorize') authorize(@Param('id') id: string, @CurrentUser() u: U) { return this.s.authorize(id, u); }
  @AnyPermissions('finiquito.payment.register') @Post('payments/:id/pay') @UseInterceptors(upload) pay(@Param('id') id: string, @Body() d: PayBody, @UploadedFile() f: Upload, @CurrentUser() u: U) { return this.s.registerPayment(id, d, f, u); }
  @AnyPermissions('finiquito.payment.register') @Post('payments/:id/reject') reject(@Param('id') id: string, @Body() d: ReasonBody, @CurrentUser() u: U) { return this.s.rejectPayment(id, d.reason, u); }
  @AnyPermissions('finiquito.payment.register') @Post('payments/:id/conciliate') conciliate(@Param('id') id: string, @Body() d: ConciliateBody, @CurrentUser() u: U) { return this.s.conciliate(id, d, u); }
  @AnyPermissions(...V) @Get('report') report(@Query() q: Record<string, string>) { return this.s.report(q); }
  @AnyPermissions('finiquito.audit') @Post('audit/run') audit(@CurrentUser() u: U) { return this.s.runAudit(u); }
  @AnyPermissions('finiquito.audit', 'finiquito.view') @Get('audit/runs') runs() { return this.s.auditRuns(); }
  @AnyPermissions(...V) @Get('documents/:id/pdf') async pdf(@Param('id') id: string, @CurrentUser() u: U, @Res() res: Response) { const f = await this.s.downloadDoc(id, u); res.setHeader('Content-Type', f.mimeType); res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(f.fileName)}"`); res.send(f.buffer); }
}

@Module({ imports: [DocumentManagementModule, LegalParametersModule, PayrollResultsModule, PortalModule, ContractsModule], controllers: [SeparationsController], providers: [SeparationsService] })
export class SeparationsModule {}
