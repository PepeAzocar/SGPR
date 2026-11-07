import { hasEffectivePermission } from '../common/security/approval-permissions.js';
import { ProtectOwnRemuneration } from '../common/identity/own-remuneration.guard.js';
import { Body, Controller, ForbiddenException, Get, Param, Patch, Post, Query, Res, StreamableFile, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { MAX_DOCUMENT_BYTES } from '../medical-leaves/private-storage.js';
import { FamilyAllowanceService } from './family-allowance.service.js';
import { FamilyGroupService } from './family-group.service.js';
import {
  CaseUpdateDto, CompensationDto, ConditionDto, DirectPaymentDto, DocumentDto, ExceptionDto, ExtinguishDto, FamilyMemberDto, ImportDto, PeriodQuery, PrepareRowDto, ReasonDto,
  RecognitionDto, RowQuery, TemplateDto, UpdateFamilyMemberDto, UpdateRecognitionDto,
} from './dto.js';

type Upload = { originalname: string; size: number; buffer: Buffer };
const xlsxUpload = FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024 + 1, files: 1 } });
const docUpload = FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES + 1, files: 1 } });
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const send = (res: Response, f: { name: string; body: Buffer }) => {
  res.set({ 'Content-Type': XLSX, 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${f.name}"` });
  return new StreamableFile(f.body);
};
const actor = (u: AuthenticatedUser) => ({ email: u.email, role: u.role, permissions: u.permissions });
/** Aprobar pagos: administrador o permiso family_allowance.approve. */
const approver = (u: AuthenticatedUser) => {
  if (!hasEffectivePermission(u, 'family_allowance.approve')) throw new ForbiddenException('Requiere el permiso family_allowance.approve (asignación explícita)');
  return u.email;
};

/** Gestión de Personas → Grupo Familiar (registro, reconocimiento legal, condiciones y documentos). */
@UseGuards(RolesGuard)
@Controller('family-group')
export class FamilyGroupController {
  constructor(private readonly svc: FamilyGroupService) {}

  @Roles('ADMIN', 'RRHH') @Get('catalogs')
  catalogs(@Query('on') on?: string) { return this.svc.catalogs(on); }

  @Roles('ADMIN', 'RRHH') @Get('employees')
  search(@Query('q') q: string) { return this.svc.searchEmployees(q); }

  @Roles('ADMIN', 'RRHH') @Get('employees/:employeeId/members')
  list(@Param('employeeId') employeeId: string, @CurrentUser() u: AuthenticatedUser) { return this.svc.list(employeeId, actor(u)); }

  @Roles('ADMIN', 'RRHH') @Post('employees/:employeeId/members')
  @ProtectOwnRemuneration({ from: 'param', key: 'employeeId' })
  create(@Param('employeeId') employeeId: string, @Body() dto: FamilyMemberDto, @CurrentUser() u: AuthenticatedUser) { return this.svc.create(employeeId, dto, u.email); }

  @Roles('ADMIN', 'RRHH') @Patch('members/:id')
  @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'familyMember' })
  update(@Param('id') id: string, @Body() dto: UpdateFamilyMemberDto, @CurrentUser() u: AuthenticatedUser) { return this.svc.update(id, dto, u.email); }

  @Roles('ADMIN', 'RRHH') @Post('members/:id/extinguish')
  @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'familyMember' })
  extinguish(@Param('id') id: string, @Body() dto: ExtinguishDto, @CurrentUser() u: AuthenticatedUser) { return this.svc.extinguish(id, dto, u.email); }

  @Roles('ADMIN', 'RRHH') @Get('members/:id/history')
  history(@Param('id') id: string) { return this.svc.history(id); }

  @Roles('ADMIN', 'RRHH') @Post('members/:id/recognitions')
  @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'familyMember' })
  addRecognition(@Param('id') id: string, @Body() dto: RecognitionDto, @CurrentUser() u: AuthenticatedUser) { return this.svc.addRecognition(id, dto, u.email); }

  @Roles('ADMIN', 'RRHH') @Patch('recognitions/:id')
  @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'familyChargeRecognition', field: 'familyMemberId', via: 'familyMember' })
  updateRecognition(@Param('id') id: string, @Body() dto: UpdateRecognitionDto, @CurrentUser() u: AuthenticatedUser) { return this.svc.updateRecognition(id, dto, u.email); }

  @Roles('ADMIN', 'RRHH') @Post('employees/:employeeId/conditions')
  @ProtectOwnRemuneration({ from: 'param', key: 'employeeId' })
  addCondition(@Param('employeeId') employeeId: string, @Body() dto: ConditionDto, @CurrentUser() u: AuthenticatedUser) { return this.svc.addCondition(employeeId, dto, u.email); }

  @Roles('ADMIN', 'RRHH') @Post('conditions/:id/annul')
  @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'familyChargeCondition' })
  annulCondition(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() u: AuthenticatedUser) { return this.svc.annulCondition(id, dto.reason, u.email); }

  @Roles('ADMIN', 'RRHH') @Post('employees/:employeeId/documents') @UseInterceptors(docUpload)
  @ProtectOwnRemuneration({ from: 'param', key: 'employeeId' })
  upload(@Param('employeeId') employeeId: string, @UploadedFile() file: Upload, @Body() dto: DocumentDto, @CurrentUser() u: AuthenticatedUser) { return this.svc.uploadDocument(employeeId, file, dto, u.email); }

  @Roles('ADMIN', 'RRHH') @Get('documents/:id')
  async document(@Param('id') id: string, @CurrentUser() u: AuthenticatedUser, @Res({ passthrough: true }) res: Response) {
    const { stream, doc } = await this.svc.openDocument(id, actor(u));
    res.set({ 'Content-Type': doc.mimeType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `attachment; filename="${encodeURIComponent(doc.originalName)}"` });
    return new StreamableFile(stream);
  }
}

/** Gestión de Personas → Asignación Familiar (importación, revisión, pago, conciliación). */
@UseGuards(RolesGuard)
@Controller('family-allowance')
export class FamilyAllowanceController {
  constructor(private readonly svc: FamilyAllowanceService) {}

  @Roles('ADMIN', 'RRHH') @Get('templates')
  templates() { return this.svc.templates(); }

  @Roles('ADMIN') @Post('templates')
  saveTemplate(@Body() dto: TemplateDto, @CurrentUser() u: AuthenticatedUser) { return this.svc.saveTemplate(dto, u.email); }

  @Roles('ADMIN', 'RRHH') @Post('imports') @UseInterceptors(xlsxUpload)
  importFile(@UploadedFile() file: Upload, @Body() dto: ImportDto, @CurrentUser() u: AuthenticatedUser) { return this.svc.importFile(file, dto, u.email); }

  @Roles('ADMIN', 'RRHH') @Get('imports')
  batches() { return this.svc.batches(); }

  @Roles('ADMIN', 'RRHH') @Get('imports/:id')
  async review(@Param('id') id: string, @Query() q: RowQuery, @Res({ passthrough: true }) res: Response) {
    if (q.format === 'xlsx') return send(res, await this.svc.exportReview(id));
    return this.svc.review(id, q);
  }

  @Roles('ADMIN', 'RRHH') @Get('imports/:id/original')
  async original(@Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.svc.openOriginal(id);
    res.set({ 'Content-Type': XLSX, 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${encodeURIComponent(f.name)}"` });
    return new StreamableFile(f.stream);
  }

  @Roles('ADMIN', 'RRHH') @Post('imports/:id/approve-valid')
  approveValid(@Param('id') id: string, @CurrentUser() u: AuthenticatedUser) { return this.svc.approveValid(id, approver(u)); }

  @Roles('ADMIN', 'RRHH') @Patch('rows/:id')
  prepare(@Param('id') id: string, @Body() dto: PrepareRowDto, @CurrentUser() u: AuthenticatedUser) { return this.svc.prepareRow(id, dto, u.email); }

  @Roles('ADMIN', 'RRHH') @Post('rows/:id/approve-exception')
  approveException(@Param('id') id: string, @Body() dto: ExceptionDto, @CurrentUser() u: AuthenticatedUser) { return this.svc.approveException(id, dto.reason, approver(u), dto.payer, dto.authorizationRef); }

  @Roles('ADMIN', 'RRHH') @Post('rows/:id/exclude')
  exclude(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() u: AuthenticatedUser) { return this.svc.excludeRow(id, dto.reason, u.email); }

  @Roles('ADMIN', 'RRHH') @Get('payments')
  payments(@Query() q: PeriodQuery) { return this.svc.payments(q); }

  @Roles('ADMIN', 'RRHH') @Get('retroactives')
  retros(@Query() q: PeriodQuery) { return this.svc.retros(q); }

  @Roles('ADMIN', 'RRHH') @Post('payments/:id/annul')
  annul(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() u: AuthenticatedUser) { return this.svc.annulPayment(id, dto.reason, approver(u)); }

  @Roles('ADMIN', 'RRHH') @Get('passive')
  passive(@Query() q: PeriodQuery) { return this.svc.passive(q); }

  @Roles('ADMIN', 'RRHH') @Post('direct-payments')
  direct(@Body() dto: DirectPaymentDto, @CurrentUser() u: AuthenticatedUser) { return this.svc.approveDirect(dto, approver(u)); }

  @Roles('ADMIN', 'RRHH') @Get('source-status')
  sourceStatus(@Query() q: PeriodQuery) { return this.svc.sourceStatus(q); }

  @Roles('ADMIN', 'RRHH') @Get('reconciliation')
  reconciliation(@Query() q: PeriodQuery) { return this.svc.reconciliation(q); }

  @Roles('ADMIN', 'RRHH') @Post('cases/generate')
  generate(@Body() q: PeriodQuery, @CurrentUser() u: AuthenticatedUser) { return this.svc.generateCases(q, u.email); }

  @Roles('ADMIN', 'RRHH') @Get('cases')
  cases(@Query() q: PeriodQuery & { status?: string }) { return this.svc.cases(q); }

  @Roles('ADMIN', 'RRHH') @Patch('cases/:id')
  updateCase(@Param('id') id: string, @Body() dto: CaseUpdateDto, @CurrentUser() u: AuthenticatedUser) { return this.svc.updateCase(id, dto, u.email); }

  @Roles('ADMIN') @Post('compensations')
  compensation(@Body() dto: CompensationDto, @CurrentUser() u: AuthenticatedUser) { return this.svc.addCompensation(dto, u.email); }

  @Roles('ADMIN', 'RRHH') @Get('economic')
  economic(@Query() q: PeriodQuery) { return this.svc.economic(q); }

  @Roles('ADMIN', 'RRHH') @Get('reports/:kind')
  async report(@Param('kind') kind: string, @Query() q: PeriodQuery, @Res({ passthrough: true }) res: Response) {
    if (q.format === 'xlsx') return send(res, await this.svc.reportXlsx(kind, q));
    return this.svc.report(kind, q);
  }
}
