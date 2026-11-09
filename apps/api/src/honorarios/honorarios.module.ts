import { Body, Controller, Get, Module, Param, ParseIntPipe, Post, Put, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsEmail, IsIn, IsInt, ValidateNested, IsOptional, IsString, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import { AnyPermissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { TwoLevelModule } from '../common/two-level/two-level.module.js';
import { EmployeesModule } from '../employees/employees.module.js';
import { LegalParametersModule } from '../legal-parameters/legal-parameters.module.js';
import { DocumentManagementModule } from '../document-management/document-management.module.js';
import { SecurityModule } from '../security/security.module.js';
import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';
import { HonorariosService, type ContractDto, type ResponsibleFunction } from './honorarios.service.js';
import type { NonBusiness } from './hon-rules.js';

type U = AuthenticatedUser;
const DAY = /^\d{4}-\d{2}-\d{2}$/, MONEY = /^\d+(\.\d{1,2})?$/, PERIOD = /^\d{4}-\d{2}$/;
class ConfigDto { @IsString() legalEntityId: string; @IsInt() @Min(1) @Max(28) paymentDay: number; @IsIn(['MISMO_DIA', 'ANTERIOR', 'SIGUIENTE']) nonBusiness: NonBusiness; @IsInt() @Min(0) @Max(30) revalidationDays: number; @IsOptional() @IsBoolean() multiCostCenter?: boolean; @IsOptional() @IsString() multiCostRule?: string; }
class PersonDto { @IsString() rut: string; @IsString() @Length(1, 100) firstName: string; @IsString() @Length(1, 100) lastName: string; @IsOptional() @IsString() secondLastName?: string; @IsOptional() @IsEmail() email?: string; }
class ImputationDto { @IsString() costCenterId: string; @Matches(/^\d{1,3}(\.\d{1,2})?$/) percentage: string; }
class CreateContractDto implements ContractDto {
  @IsString() employeeId: string; @IsString() legalEntityId: string; @IsOptional() @IsString() workplaceId?: string; @IsOptional() @IsString() departmentId?: string; @IsOptional() @IsString() ministerEmployeeId?: string; @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => ImputationDto) imputations?: ImputationDto[];
  @IsOptional() @IsString() @Length(5, 500) serviceObject?: string; @IsOptional() @IsString() @Length(5, 2000) activities?: string; @IsOptional() @IsString() @Length(5, 2000) deliverables?: string;
  @Matches(DAY) startDate: string; @Matches(DAY) endDate: string; @IsOptional() @Matches(MONEY) totalAmount?: string; @IsOptional() @IsString() @Length(3, 1000) economicTerms?: string; @IsOptional() @IsString() documentId?: string;
}
class RoleHolderDto { @IsString() userId: string; @IsIn(['reception', 'activation']) fn: ResponsibleFunction; @IsBoolean() grant: boolean; }
class GrantDto { @IsString() employeeId: string; @IsString() legalEntityId: string; @IsOptional() @IsString() workplaceId?: string; @IsOptional() @IsString() departmentId?: string; @Matches(DAY) validFrom: string; @IsOptional() @Matches(DAY) validTo?: string; @IsString() @Length(5, 300) instrument: string; }
class DocLinkDto { @IsIn(['ENTREGABLE', 'AUTORIZACION', 'PAGO']) kind: string; @IsString() documentId: string; }
class ModifyDto { @IsOptional() @Matches(DAY) endDate?: string; @IsOptional() @Matches(MONEY) totalAmount?: string; @IsOptional() @IsString() ministerEmployeeId?: string; @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => ImputationDto) imputations?: ImputationDto[]; @IsOptional() @IsString() economicTerms?: string; @IsOptional() @IsString() activities?: string; @IsOptional() @IsString() deliverables?: string; @IsString() @Length(10, 500) reason: string; @IsString() documentId: string; }
class FinalizeDto { @Matches(DAY) endDate: string; @IsString() @Length(10, 500) reason: string; }
class ReasonDto { @IsString() @Length(10, 500) reason: string; }
class ObligationDto { @IsString() contractId: string; @Matches(PERIOD) periodKey: string; }
class InvoiceDto { @IsString() issuerRut: string; @IsString() @Length(1, 30) number: string; @Matches(DAY) issueDate: string; @Matches(MONEY) grossAmount: string; @Matches(MONEY) retentionAmount: string; @Matches(MONEY) netAmount: string; @IsString() documentId: string; }
class ValidateDto { @IsString() @Length(4, 120) validationRef: string; @IsString() documentId: string; @Matches(DAY) verifiedOn: string; @IsString() issuerRut: string; @IsString() number: string; @Matches(DAY) issueDate: string; @Matches(MONEY) grossAmount: string; }
class TaxReviewDto { @IsString() @Length(20, 1000) reason: string; @IsString() documentId: string; @IsOptional() @Matches(DAY) paymentDate?: string; }
class ReportDto { @IsString() @Length(10, 2000) summary: string; @IsString() documentId: string; }
class ReceptionDto { @IsIn(['CONFORME', 'RECHAZADA']) decision: 'CONFORME' | 'RECHAZADA'; @Matches(DAY) receptionDate: string; @IsOptional() @IsString() @MaxLength(1000) comment?: string; @IsString() documentId: string; }
class PayrollDto { @IsString() legalEntityId: string; @Matches(PERIOD) periodKey: string; }
class ExtraDto { @IsString() obligationId: string; @IsString() @Length(20, 1000) reason: string; }
class DecisionDto { @IsIn(['APROBAR', 'RECHAZAR']) decision: 'APROBAR' | 'RECHAZAR'; @IsOptional() @IsString() comment?: string; }

const V = ['honorarios.view', 'honorarios.contract.manage', 'honorarios.contract.activate', 'honorarios.document.register', 'honorarios.sii.validate', 'honorarios.reception', 'honorarios.enable', 'honorarios.tax.review', 'honorarios.extra.request', 'honorarios.extra.review', 'honorarios.extra.approve', 'honorarios.config'];
const MM = 'honorarios.minister.manage', M = 'honorarios.contract.manage', Do = 'honorarios.document.register', En = 'honorarios.enable';

/** Cada operación valida además su permiso propio y la segregación por persona en el servicio. */
@Controller('honorarios')
export class HonorariosController {
  constructor(private readonly s: HonorariosService) {}
  @AnyPermissions(...V) @Get('status') status() { return this.s.status(); }
  @AnyPermissions(...V) @Get('payment-readiness/:legalEntityId') readiness(@Param('legalEntityId') id: string) { return this.s.paymentReadiness(id); }
  @AnyPermissions(...V) @Get('simulation/retention') simRetention(@Query('gross') gross: string, @Query('on') on: string) { return this.s.simulateRetention(gross, on); }
  @AnyPermissions(...V) @Get('simulation/:legalEntityId/:periodKey') simulate(@Param('legalEntityId') id: string, @Param('periodKey') p: string) { return this.s.simulatePayment(id, p); }
  @AnyPermissions(...V) @Get('config/:legalEntityId') config(@Param('legalEntityId') id: string) { return this.s.config(id); }
  @AnyPermissions('honorarios.config') @Put('config') saveConfig(@Body() d: ConfigDto, @CurrentUser() u: U) { return this.s.saveConfig(d, u); }
  @AnyPermissions(...V) @Get('persons') person(@Query('rut') rut: string) { return this.s.person(rut ?? ''); }
  @AnyPermissions(...V) @Get('persons/:id/documents') documents(@Param('id') id: string) { return this.s.documents(id); }
  @AnyPermissions(...V) @Get('ministers') ministers(@Query('legalEntityId') legalEntityId: string, @Query('on') on?: string, @Query('q') q?: string, @Query('providerId') providerId?: string, @Query('candidates') candidates?: string) { return this.s.ministers({ legalEntityId, on, q, providerId, candidates: candidates === 'true' }); }
  @AnyPermissions(...V, MM) @Get('minister-authorizations/:legalEntityId') auths(@Param('legalEntityId') id: string) { return this.s.listAuthorizations(id); }
  @AnyPermissions(MM) @Post('minister-authorizations') grant(@Body() d: GrantDto, @CurrentUser() u: U) { return this.s.grantMinister(d, u); }
  @AnyPermissions(MM) @Post('minister-authorizations/:id/revoke') revoke(@Param('id') id: string, @Body() d: ReasonDto, @CurrentUser() u: U) { return this.s.revokeMinister(id, d.reason, u); }
  @AnyPermissions(...V) @Get('imputations') imputations() { return this.s.imputations(); }
  @AnyPermissions(...V) @Get('providers') providers() { return this.s.providers(); }
  @AnyPermissions(...V) @Get('providers/:id') provider(@Param('id') id: string) { return this.s.provider(id); }
  @AnyPermissions(...V) @Get('obligations') queue(@Query('periodKey') periodKey?: string, @Query('state') state?: string) { return this.s.queue({ periodKey, state }); }
  @AnyPermissions(Do) @Post('obligations/:id/documents') addDoc(@Param('id') id: string, @Body() d: DocLinkDto, @CurrentUser() u: U) { return this.s.addObligationDocument(id, d, u); }
  @AnyPermissions(...V) @Get('history') history(@Query('entity') entity?: string) { return this.s.history({ entity }); }
  @AnyPermissions(...V) @Get('reports/:legalEntityId/:year') yearReport(@Param('legalEntityId') id: string, @Param('year', ParseIntPipe) y: number) { return this.s.report(id, y); }
  @AnyPermissions('security.manage') @Get('role-holders') holders() { return this.s.roleHolders(); }
  @AnyPermissions('security.manage') @Post('role-holders') setHolder(@Body() d: RoleHolderDto, @CurrentUser() u: U) { return this.s.setRoleHolder(d, u); }
  @AnyPermissions(M) @Post('persons') register(@Body() d: PersonDto, @CurrentUser() u: U) { return this.s.registerPerson(d, u); }
  @AnyPermissions(...V) @Get('contracts') contracts(@Query('status') status?: string, @Query('employeeId') employeeId?: string) { return this.s.contracts({ status, employeeId }); }
  @AnyPermissions(M) @Post('contracts') create(@Body() d: CreateContractDto, @CurrentUser() u: U) { return this.s.createContract(d, u); }
  @AnyPermissions(...V) @Get('contracts/:id') contract(@Param('id') id: string) { return this.s.contract(id); }
  @AnyPermissions(M) @Put('contracts/:id') update(@Param('id') id: string, @Body() d: CreateContractDto, @CurrentUser() u: U) { return this.s.updateDraft(id, d, u); }
  @AnyPermissions(M) @Post('contracts/:id/request-activation') requestActivation(@Param('id') id: string, @CurrentUser() u: U) { return this.s.requestActivation(id, u); }
  @AnyPermissions('honorarios.contract.activate') @Post('contracts/:id/activate') activate(@Param('id') id: string, @CurrentUser() u: U) { return this.s.activate(id, u); }
  @AnyPermissions(M) @Post('contracts/:id/modify') modify(@Param('id') id: string, @Body() d: ModifyDto, @CurrentUser() u: U) { return this.s.modify(id, d, u); }
  @AnyPermissions(M) @Post('contracts/:id/finalize') finalize(@Param('id') id: string, @Body() d: FinalizeDto, @CurrentUser() u: U) { return this.s.finalize(id, d, u); }
  @AnyPermissions(M) @Post('contracts/:id/annul') annul(@Param('id') id: string, @Body() d: ReasonDto, @CurrentUser() u: U) { return this.s.annulContract(id, d.reason, u); }
  @AnyPermissions(Do) @Post('obligations') obligation(@Body() d: ObligationDto, @CurrentUser() u: U) { return this.s.createObligation(d, u); }
  @AnyPermissions(...V) @Get('obligations/:id') one(@Param('id') id: string, @CurrentUser() u: U) { return this.s.obligation(id, u); }
  @AnyPermissions(Do) @Post('obligations/:id/invoice') invoice(@Param('id') id: string, @Body() d: InvoiceDto, @CurrentUser() u: U) { return this.s.registerInvoice(id, d, u); }
  @AnyPermissions('honorarios.sii.validate') @Post('obligations/:id/invoice/validate') validate(@Param('id') id: string, @Body() d: ValidateDto, @CurrentUser() u: U) { return this.s.validateInvoice(id, d, u); }
  @AnyPermissions('honorarios.sii.validate') @Post('obligations/:id/invoice/revalidate') revalidate(@Param('id') id: string, @Body() d: ValidateDto, @CurrentUser() u: U) { return this.s.revalidateInvoice(id, d, u); }
  @AnyPermissions('honorarios.tax.review') @Post('obligations/:id/tax-review') review(@Param('id') id: string, @Body() d: TaxReviewDto, @CurrentUser() u: U) { return this.s.taxReview(id, d, u); }
  @AnyPermissions(Do) @Post('obligations/:id/invoice/annul') annulInv(@Param('id') id: string, @Body() d: ReasonDto, @CurrentUser() u: U) { return this.s.annulInvoice(id, d.reason, u); }
  @AnyPermissions(Do) @Post('obligations/:id/report') report(@Param('id') id: string, @Body() d: ReportDto, @CurrentUser() u: U) { return this.s.registerReport(id, d, u); }
  @AnyPermissions(Do) @Post('obligations/:id/report/annul') annulRep(@Param('id') id: string, @Body() d: ReasonDto, @CurrentUser() u: U) { return this.s.annulReport(id, d.reason, u); }
  @AnyPermissions('honorarios.reception') @Post('obligations/:id/reception') reception(@Param('id') id: string, @Body() d: ReceptionDto, @CurrentUser() u: U) { return this.s.reception(id, d, u); }
  @AnyPermissions(En) @Post('obligations/:id/enable') enable(@Param('id') id: string, @CurrentUser() u: U) { return this.s.enable(id, u); }
  @AnyPermissions(En) @Post('obligations/:id/disable') disable(@Param('id') id: string, @Body() d: ReasonDto, @CurrentUser() u: U) { return this.s.disable(id, d.reason, u); }
  @AnyPermissions(Do) @Post('payroll') generate(@Body() d: PayrollDto, @CurrentUser() u: U) { return this.s.generatePayroll(d, u); }
  @AnyPermissions(...V) @Get('payroll/:legalEntityId/:periodKey') payroll(@Param('legalEntityId') id: string, @Param('periodKey') p: string) { return this.s.payroll(id, p); }
  @AnyPermissions(...V) @Get('extra') extras() { return this.s.extras(); }
  @AnyPermissions('honorarios.extra.request') @Post('extra') request(@Body() d: ExtraDto, @CurrentUser() u: U) { return this.s.requestExtra(d, u); }
  @AnyPermissions(...V) @Get('extra/:id') extra(@Param('id') id: string, @CurrentUser() u: U) { return this.s.extra(id, u); }
  @AnyPermissions('honorarios.extra.review', 'honorarios.extra.approve', 'honorarios.extra.request', 'honorarios.view') @Post('extra/:id/decision') decide(@Param('id') id: string, @Body() d: DecisionDto, @CurrentUser() u: U) { return this.s.decideExtra(id, d, u); }
  @AnyPermissions(...V) @Get('dj1879/:legalEntityId/:year') dj(@Param('legalEntityId') id: string, @Param('year', ParseIntPipe) y: number) { return this.s.dj1879(id, y); }
}

@Module({ imports: [TwoLevelModule, EmployeesModule, LegalParametersModule, DocumentManagementModule, SecurityModule, PayrollDataModule], controllers: [HonorariosController], providers: [HonorariosService] })
export class HonorariosModule {}
