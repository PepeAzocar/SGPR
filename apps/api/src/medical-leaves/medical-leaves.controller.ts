import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { MedicalLeavesService } from './medical-leaves.service.js';
import { MedicalLeaveEconomicsService } from './medical-leave-economics.service.js';
import { MAX_DOCUMENT_BYTES } from './private-storage.js';
import { AnnulMedicalLeaveDto, EconomicEntryDto, EconomicReportQuery, EmployerPolicyDto, ValuateDto, CreateMedicalLeaveDto, DeterminationQuery, ListMedicalLeavesQuery, ResolvePayerDto, ReverseEntryDto, UpdateMedicalLeaveDto, UploadDocumentDto } from './dto/medical-leave.dto.js';

type Upload = { originalname: string; size: number; buffer: Buffer; mimetype: string };
const upload = FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES + 1, files: 1 } });

/**
 * LM-1 — Licencias médicas. Permisos: medical_leaves.view (consulta), .manage (registro y
 * modificación), .annul, .documents.view (respaldos: datos sensibles), .documents.manage, .audit,
 * .payer_resolution (resolución de la entidad pagadora cuando faltan antecedentes o hay excepción).
 */
@Controller('medical-leaves')
export class MedicalLeavesController {
  constructor(private readonly service: MedicalLeavesService, private readonly economics: MedicalLeaveEconomicsService) {}

  @Get('catalogs') @Permissions('medical_leaves.view')
  catalogs() { return this.service.catalogs(); }

  /** Antecedentes vigentes y entidad pagadora determinada (vista previa del formulario). */
  @Get('determination') @Permissions('medical_leaves.manage')
  preview(@Query() q: DeterminationQuery, @CurrentUser() user: AuthenticatedUser) { return this.service.preview(q, user); }

  /** Reportes acumulados de recuperación y aportes empresariales. */
  @Get('reports/economics') @Permissions('medical_leaves.finance')
  report(@Query() q: EconomicReportQuery, @CurrentUser() user: AuthenticatedUser) { return this.economics.report(q, user); }

  /** Políticas del empleador sobre carencia y complemento de tope (no se eliminan). */
  @Get('policies') @Permissions('medical_leaves.policies')
  policies() { return this.economics.policies(); }

  @Post('policies') @Permissions('medical_leaves.policies')
  createPolicy(@Body() dto: EmployerPolicyDto, @CurrentUser() user: AuthenticatedUser) { return this.economics.createPolicy(dto, user); }

  @Patch('policies/:policyId') @Permissions('medical_leaves.policies')
  updatePolicy(@Param('policyId') id: string, @Body() dto: EmployerPolicyDto, @CurrentUser() user: AuthenticatedUser) { return this.economics.updatePolicy(id, dto, user); }

  @Delete('policies/:policyId') @Permissions('medical_leaves.policies')
  deletePolicy() { throw new BadRequestException('Las políticas de aportes no se eliminan: cierre su vigencia'); }

  @Get() @Permissions('medical_leaves.view')
  list(@Query() q: ListMedicalLeavesQuery, @CurrentUser() user: AuthenticatedUser) { return this.service.list(q, user); }

  @Get('employee/:employeeId') @Permissions('medical_leaves.view')
  history(@Param('employeeId') employeeId: string, @CurrentUser() user: AuthenticatedUser) { return this.service.history(employeeId, user); }

  @Get(':id') @Permissions('medical_leaves.view')
  get(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.service.get(id, user); }

  @Get(':id/audit') @Permissions('medical_leaves.audit')
  audit(@Param('id') id: string) { return this.service.auditTrail(id); }

  @Post() @Permissions('medical_leaves.manage')
  create(@Body() dto: CreateMedicalLeaveDto, @CurrentUser() user: AuthenticatedUser) { return this.service.create(dto, user); }

  @Patch(':id') @Permissions('medical_leaves.manage')
  update(@Param('id') id: string, @Body() dto: UpdateMedicalLeaveDto, @CurrentUser() user: AuthenticatedUser) { return this.service.update(id, dto, user); }

  @Post(':id/payer/redetermine') @Permissions('medical_leaves.manage')
  redetermine(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.service.redetermine(id, user); }

  @Post(':id/payer/resolve') @Permissions('medical_leaves.payer_resolution')
  resolvePayer(@Param('id') id: string, @Body() dto: ResolvePayerDto, @CurrentUser() user: AuthenticatedUser) { return this.service.resolvePayer(id, dto, user); }

  /** Incorpora la licencia autorizada a Ausencias (alimenta la clase LIC), sin duplicar. */
  @Post(':id/leave-link') @Permissions('medical_leaves.workflow')
  linkLeave(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.service.linkLeave(id, user); }

  // ── LM-3: control económico y recuperación ──
  @Get(':id/economics') @Permissions('medical_leaves.finance')
  getEconomics(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.economics.economics(id, user); }

  @Post(':id/valuations') @Permissions('medical_leaves.finance')
  valuate(@Param('id') id: string, @Body() dto: ValuateDto, @CurrentUser() user: AuthenticatedUser) { return this.economics.valuate(id, dto, user); }

  @Post(':id/economic-entries') @Permissions('medical_leaves.finance')
  addEntry(@Param('id') id: string, @Body() dto: EconomicEntryDto, @CurrentUser() user: AuthenticatedUser) { return this.economics.addEntry(id, dto, user); }

  @Post(':id/economic-entries/:entryId/reverse') @Permissions('medical_leaves.finance')
  reverseEntry(@Param('id') id: string, @Param('entryId') entryId: string, @Body() dto: ReverseEntryDto, @CurrentUser() user: AuthenticatedUser) { return this.economics.reverse(id, entryId, dto.reason, user, dto.approval); }

  @Post(':id/annul') @Permissions('medical_leaves.annul')
  annul(@Param('id') id: string, @Body() dto: AnnulMedicalLeaveDto, @CurrentUser() user: AuthenticatedUser) { return this.service.annul(id, dto.reason, user); }

  @Post(':id/documents') @Permissions('medical_leaves.documents.manage') @UseInterceptors(upload)
  uploadDocument(@Param('id') id: string, @UploadedFile() file: Upload, @Body() dto: UploadDocumentDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.upload(id, file, dto.documentType, dto.notes, user);
  }

  @Post(':id/documents/:documentId/replace') @Permissions('medical_leaves.documents.manage') @UseInterceptors(upload)
  replaceDocument(@Param('id') id: string, @Param('documentId') documentId: string, @UploadedFile() file: Upload, @Body() dto: UploadDocumentDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.upload(id, file, dto.documentType, dto.notes, user, documentId);
  }

  @Get('documents/:documentId/:mode') @Permissions('medical_leaves.documents.view')
  async document(@Param('documentId') documentId: string, @Param('mode') mode: string, @CurrentUser() user: AuthenticatedUser, @Res({ passthrough: true }) res: Response) {
    const { stream, doc } = await this.service.open(documentId, user, mode === 'download' ? 'DOWNLOAD' : 'VIEW');
    res.set({ 'Content-Type': doc.mimeType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `${mode === 'download' ? 'attachment' : 'inline'}; filename="${encodeURIComponent(doc.originalName)}"` });
    return new StreamableFile(stream);
  }
}
