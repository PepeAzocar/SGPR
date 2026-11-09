import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { MAX_DOCUMENT_BYTES } from '../medical-leaves/private-storage.js';
import { UnionsService } from './unions.service.js';
import {
  AffiliationDto, AnnulDto, BenefitRequirementDto, CloseFeeDto, CorrectAffiliationDto, DisaffiliationDto, EligibilityRuleDto,
  RemittanceDto, UnionFeeDto, UnionOrganizationDto, UnionQuery, UpdateUnionOrganizationDto,
} from './dto/unions.dto.js';

type Upload = { originalname: string; size: number; buffer: Buffer; mimetype: string };
const upload = FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES + 1, files: 1 } });

/** SG-01 — Sindicatos, gremios y afiliaciones. Consulta people.view; registro people.manage. */
@Controller('unions')
export class UnionsController {
  constructor(private readonly service: UnionsService) {}

  // Organizaciones y cuotas
  @Get('organizations') @Permissions('people.union.view')
  organizations(@Query() q: UnionQuery, @CurrentUser() user: AuthenticatedUser) { return this.service.organizations(q, user); }
  @Get('organizations/:id') @Permissions('people.union.view')
  organization(@Param('id') id: string) { return this.service.organization(id); }
  @Post('organizations') @Permissions('people.union.manage')
  createOrganization(@Body() dto: UnionOrganizationDto, @CurrentUser() user: AuthenticatedUser) { return this.service.createOrganization(dto, user); }
  @Patch('organizations/:id') @Permissions('people.union.manage')
  updateOrganization(@Param('id') id: string, @Body() dto: UpdateUnionOrganizationDto, @CurrentUser() user: AuthenticatedUser) { return this.service.updateOrganization(id, dto, user); }
  @Delete('organizations/:id') @Permissions('people.union.manage')
  deleteOrganization(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.service.deleteOrganization(id, user); }
  @Post('organizations/:id/fees') @Permissions('people.union.manage')
  addFee(@Param('id') id: string, @Body() dto: UnionFeeDto, @CurrentUser() user: AuthenticatedUser) { return this.service.addFee(id, dto, user); }
  @Post('fees/:id/close') @Permissions('people.union.manage')
  closeFee(@Param('id') id: string, @Body() dto: CloseFeeDto, @CurrentUser() user: AuthenticatedUser) { return this.service.closeFee(id, dto, user); }

  // Matriz de elegibilidad y requisitos
  @Get('eligibility-rules') @Permissions('people.union.view')
  eligibilityRules() { return this.service.eligibilityRules(); }
  @Post('eligibility-rules') @Permissions('people.union.manage')
  createRule(@Body() dto: EligibilityRuleDto, @CurrentUser() user: AuthenticatedUser) { return this.service.saveEligibilityRule(dto, user); }
  @Patch('eligibility-rules/:id') @Permissions('people.union.manage')
  updateRule(@Param('id') id: string, @Body() dto: EligibilityRuleDto, @CurrentUser() user: AuthenticatedUser) { return this.service.saveEligibilityRule(dto, user, id); }
  @Get('benefit-requirements') @Permissions('people.union.view')
  requirements() { return this.service.benefitRequirements(); }
  @Post('benefit-requirements') @Permissions('people.union.manage')
  createRequirement(@Body() dto: BenefitRequirementDto, @CurrentUser() user: AuthenticatedUser) { return this.service.saveBenefitRequirement(dto, user); }
  @Patch('benefit-requirements/:id') @Permissions('people.union.manage')
  updateRequirement(@Param('id') id: string, @Body() dto: BenefitRequirementDto, @CurrentUser() user: AuthenticatedUser) { return this.service.saveBenefitRequirement(dto, user, id); }

  // Afiliaciones
  @Get('affiliations') @Permissions('people.union.view')
  affiliations(@Query() q: UnionQuery, @CurrentUser() user: AuthenticatedUser) { return this.service.affiliations(q, user); }
  @Get('affiliations/:id') @Permissions('people.union.view')
  affiliation(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.service.affiliation(id, user); }
  @Post('affiliations') @Permissions('people.union.manage')
  affiliate(@Body() dto: AffiliationDto, @CurrentUser() user: AuthenticatedUser) { return this.service.affiliate(dto, user); }
  @Post('affiliations/:id/disaffiliate') @Permissions('people.union.manage')
  disaffiliate(@Param('id') id: string, @Body() dto: DisaffiliationDto, @CurrentUser() user: AuthenticatedUser) { return this.service.disaffiliate(id, dto, user); }
  @Post('affiliations/:id/annul') @Permissions('people.union.manage')
  annul(@Param('id') id: string, @Body() dto: AnnulDto, @CurrentUser() user: AuthenticatedUser) { return this.service.annul(id, dto, user); }
  @Post('affiliations/:id/correct') @Permissions('people.union.manage')
  correct(@Param('id') id: string, @Body() dto: CorrectAffiliationDto, @CurrentUser() user: AuthenticatedUser) { return this.service.correct(id, dto, user); }
  @Post('affiliations/:id/document') @Permissions('people.union.manage') @UseInterceptors(upload)
  uploadDocument(@Param('id') id: string, @UploadedFile() file: Upload, @CurrentUser() user: AuthenticatedUser) { return this.service.uploadDocument(id, file, user); }
  @Get('affiliations/:id/document') @Permissions('people.union.view')
  async document(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser, @Res({ passthrough: true }) res: Response) {
    const d = await this.service.document(id, user);
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `attachment; filename="${encodeURIComponent(d.name)}"` });
    return new StreamableFile(d.stream);
  }

  // Antigüedad, remesas y reportes
  @Get('seniority/:employeeId') @Permissions('people.union.view')
  seniority(@Param('employeeId') employeeId: string, @Query('date') date: string | undefined, @CurrentUser() user: AuthenticatedUser) { return this.service.seniority(employeeId, date, user); }
  @Get('remittances') @Permissions('people.union.view')
  remittances(@Query() q: UnionQuery, @CurrentUser() user: AuthenticatedUser) { return this.service.remittances(q, user); }
  @Post('remittances') @Permissions('people.union.manage')
  addRemittance(@Body() dto: RemittanceDto, @CurrentUser() user: AuthenticatedUser) { return this.service.addRemittance(dto, user); }
  @Get('reports') @Permissions('people.union.view')
  async report(@Query() q: UnionQuery, @CurrentUser() user: AuthenticatedUser, @Res({ passthrough: true }) res: Response) {
    if (q.format === 'xlsx') {
      const f = await this.service.exportReport(q, user);
      res.set({ 'Content-Type': f.type, 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${f.name}"` });
      return new StreamableFile(f.body);
    }
    return this.service.report(q, user);
  }
}
