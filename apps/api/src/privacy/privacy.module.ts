import { Body, Controller, Get, Module, Param, Post, Query } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { AnyPermissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { PrivacyAccessInterceptor } from './privacy-access.interceptor.js';
import { PrivacyService } from './privacy.service.js';
import { DSR_KINDS, type DsrKind } from './privacy-rules.js';

type U = AuthenticatedUser;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
class CompanyBody { @IsString() legalEntityId: string; @IsIn(['PRIVADO', 'PUBLICO']) regime: 'PRIVADO'; @IsString() @Length(3, 200) controllerName: string; @IsOptional() @IsString() legalRepresentative?: string; @IsOptional() @IsString() dpoName?: string; @IsString() @Length(5, 300) contactChannel: string; @IsOptional() @IsString() processorName?: string; @IsOptional() @IsString() processorContractRef?: string; }
class EntityBody { @IsString() legalEntityId: string; }
class EvidenceBody { @IsString() @Length(10, 500) evidence: string; }
class TreatmentBody { @IsOptional() @IsString() name?: string; @IsOptional() @IsString() purpose?: string; @IsOptional() @IsString() legalBasis?: string; @IsOptional() @IsString() legalReference?: string; @IsOptional() @IsString() dataCategories?: string; @IsOptional() @IsIn(['NORMAL', 'SENSIBLE', 'ESPECIAL']) sensitivity?: string; @IsOptional() @IsString() dataSubjects?: string; @IsOptional() @IsString() recipients?: string; @IsOptional() @IsString() transfers?: string; @IsOptional() @IsInt() @Min(1) @Max(100) retentionYears?: number; @IsOptional() @IsString() retentionBasis?: string; }
class ClassBody { @IsString() treatmentCode: string; @IsIn(['INTERNA', 'CONFIDENCIAL', 'SENSIBLE']) confidentiality: 'INTERNA'; @IsString() permission: string; @IsString() @Length(3, 300) retentionNote: string; }
class PolicyBody { @IsString() legalEntityId: string; @IsString() @Length(3, 30) kind: string; @IsString() @Length(3, 200) title: string; @IsString() @Length(50, 200000) content: string; }
class RequestBody { @IsString() legalEntityId: string; @IsString() employeeId: string; @IsIn([...DSR_KINDS]) kind: DsrKind; @IsString() @Length(10, 2000) description: string; @IsIn(['PRESENCIAL', 'CORREO']) channel: 'PRESENCIAL'; @IsString() @Length(5, 200) identityMethod: string; }
class ReasonBody { @IsString() @Length(10, 500) reason: string; }
class ProposeBody { @IsIn(['ACOGIDA', 'ACOGIDA_PARCIAL', 'RECHAZADA']) decision: 'ACOGIDA'; @IsString() @Length(20, 20000) response: string; @IsOptional() @IsString() grounds?: string; @IsOptional() @IsBoolean() requiresCorrection?: boolean; @IsOptional() @IsString() correctionRef?: string; }
class DecideBody { @IsBoolean() approve: boolean; }
class IncidentBody { @IsString() legalEntityId: string; @IsString() @Length(5, 200) title: string; @IsString() @Length(10, 4000) description: string; @Matches(/^\d{4}-\d{2}-\d{2}(T.*)?$/) detectedAt: string; @IsString() @Length(3, 500) categories: string; @IsOptional() @IsInt() @Min(0) titularesCount?: number; @IsBoolean() sensitive: boolean; @IsBoolean() minors: boolean; @IsBoolean() financial: boolean; @IsBoolean() riskReasonable: boolean; }
class IncidentUpdate { @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}/) reportedAgencyAt?: string; @IsOptional() @IsString() agencyReference?: string; @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}/) notifiedTitularesAt?: string; @IsOptional() @IsString() notificationEvidence?: string; @IsOptional() @IsString() measures?: string; @IsOptional() @IsBoolean() riskReasonable?: boolean; }
class AssessmentBody { @IsString() legalEntityId: string; @IsString() treatmentId: string; @IsString() @Length(10, 4000) description: string; @IsString() @Length(10, 4000) risks: string; @IsString() @Length(10, 4000) measures: string; @IsIn(['BAJO', 'MEDIO', 'ALTO']) residualRisk: 'BAJO'; }
class MeasureBody { @IsOptional() @IsString() id?: string; @IsOptional() @IsString() legalEntityId?: string; @IsString() @Length(2, 60) source: string; @IsString() @Length(5, 300) title: string; @IsString() @Length(2, 150) owner: string; @IsOptional() @Matches(DAY) dueOn?: string; @IsOptional() @IsIn(['PENDIENTE', 'EN_CURSO', 'CUMPLIDA']) status?: 'PENDIENTE'; @IsOptional() @IsString() evidence?: string; }
class AuditBody { @IsOptional() @IsString() legalEntityId?: string; }

const V = ['privacy.view', 'privacy.manage', 'privacy.dsr.manage', 'privacy.dsr.approve', 'privacy.incident.manage', 'privacy.audit'];

@Controller('privacy')
export class PrivacyController {
  constructor(private readonly s: PrivacyService) {}
  @AnyPermissions(...V) @Get('overview') overview(@Query('legalEntityId') id?: string) { return this.s.overview(id); }
  @AnyPermissions('privacy.manage') @Post('companies') company(@Body() d: CompanyBody, @CurrentUser() u: U) { return this.s.saveCompany(d, u); }
  @AnyPermissions('privacy.manage') @Post('treatments/adopt') adopt(@Body() d: EntityBody, @CurrentUser() u: U) { return this.s.adoptTreatments(d.legalEntityId, u); }
  @AnyPermissions('privacy.manage') @Post('treatments/:id/version') version(@Param('id') id: string, @Body() d: TreatmentBody, @CurrentUser() u: U) { return this.s.newTreatmentVersion(id, d, u); }
  @AnyPermissions('privacy.manage') @Post('treatments/:id/validate') validate(@Param('id') id: string, @Body() d: EvidenceBody, @CurrentUser() u: U) { return this.s.validateTreatment(id, d.evidence, u); }
  @AnyPermissions('privacy.manage') @Post('classes/:code') mapClass(@Param('code') code: string, @Body() d: ClassBody, @CurrentUser() u: U) { return this.s.mapClass(code, d, u); }
  @AnyPermissions('privacy.manage') @Post('policies') policy(@Body() d: PolicyBody, @CurrentUser() u: U) { return this.s.savePolicy(d, u); }
  @AnyPermissions(...V) @Get('policies/:id') getPolicy(@Param('id') id: string) { return this.s.policy(id); }
  @AnyPermissions('privacy.manage') @Post('policies/:id/publish') publish(@Param('id') id: string, @CurrentUser() u: U) { return this.s.publishPolicy(id, u); }
  @AnyPermissions(...V) @Get('requests') requests(@Query('status') status?: string, @Query('legalEntityId') legalEntityId?: string) { return this.s.requests({ status, legalEntityId }); }
  @AnyPermissions('privacy.dsr.manage') @Post('requests') create(@Body() d: RequestBody, @CurrentUser() u: U) { return this.s.createRequestByOperator(d, u); }
  @AnyPermissions(...V) @Get('requests/:id') request(@Param('id') id: string) { return this.s.request(id); }
  @AnyPermissions('privacy.dsr.manage') @Post('requests/:id/analyze') analyze(@Param('id') id: string, @CurrentUser() u: U) { return this.s.analyze(id, u); }
  @AnyPermissions('privacy.dsr.manage') @Post('requests/:id/extend') extend(@Param('id') id: string, @Body() d: ReasonBody, @CurrentUser() u: U) { return this.s.extendRequest(id, d.reason, u); }
  @AnyPermissions('privacy.dsr.manage') @Post('requests/:id/propose') propose(@Param('id') id: string, @Body() d: ProposeBody, @CurrentUser() u: U) { return this.s.propose(id, d, u); }
  @AnyPermissions('privacy.dsr.approve') @Post('requests/:id/decide') decide(@Param('id') id: string, @Body() d: DecideBody, @CurrentUser() u: U) { return this.s.decide(id, d.approve, u); }
  @AnyPermissions('privacy.dsr.manage') @Post('requests/:id/close') close(@Param('id') id: string, @CurrentUser() u: U) { return this.s.close(id, u); }
  @AnyPermissions(...V) @Get('incidents') incidents() { return this.s.incidents(); }
  @AnyPermissions('privacy.incident.manage') @Post('incidents') createIncident(@Body() d: IncidentBody, @CurrentUser() u: U) { return this.s.createIncident(d, u); }
  @AnyPermissions('privacy.incident.manage') @Post('incidents/:id') updateIncident(@Param('id') id: string, @Body() d: IncidentUpdate, @CurrentUser() u: U) { return this.s.updateIncident(id, d, u); }
  @AnyPermissions('privacy.incident.manage') @Post('incidents/:id/close') closeIncident(@Param('id') id: string, @CurrentUser() u: U) { return this.s.closeIncident(id, u); }
  @AnyPermissions(...V) @Get('assessments') assessments() { return this.s.assessments(); }
  @AnyPermissions('privacy.manage') @Post('assessments') assessment(@Body() d: AssessmentBody, @CurrentUser() u: U) { return this.s.createAssessment(d, u); }
  @AnyPermissions('privacy.manage') @Post('assessments/:id/approve') approveAssessment(@Param('id') id: string, @CurrentUser() u: U) { return this.s.approveAssessment(id, u); }
  @AnyPermissions(...V) @Get('measures') measures() { return this.s.measures(); }
  @AnyPermissions('privacy.manage') @Post('measures') measure(@Body() d: MeasureBody, @CurrentUser() u: U) { return this.s.saveMeasure(d, u); }
  @AnyPermissions('privacy.audit') @Get('access') access(@Query('userId') userId?: string, @Query('employeeId') employeeId?: string, @Query('category') category?: string) { return this.s.accessLog({ userId, employeeId, category }); }
  @AnyPermissions('privacy.audit', 'privacy.view') @Get('decisions') decisions(@Query('employeeId') employeeId?: string) { return this.s.decisions(employeeId); }
  @AnyPermissions('privacy.audit') @Post('audit/run') audit(@Body() d: AuditBody, @CurrentUser() u: U) { return this.s.runAudit(d.legalEntityId, u); }
  @AnyPermissions('privacy.audit', 'privacy.view') @Get('audit/runs') runs() { return this.s.auditRuns(); }
}

@Module({ controllers: [PrivacyController], providers: [PrivacyService, { provide: APP_INTERCEPTOR, useClass: PrivacyAccessInterceptor }], exports: [PrivacyService] })
export class PrivacyModule {}
