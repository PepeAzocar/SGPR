import { Body, Controller, Get, Param, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { InstitutionalReimbursementsService } from './institutional-reimbursements.service.js';
import { MedicalLeaveEconomicsService } from './medical-leave-economics.service.js';
import { MAX_DOCUMENT_BYTES } from './private-storage.js';
import { AllocateReimbursementDto, AnnulMedicalLeaveDto, CreateReimbursementDto, CubeQuery, DifferenceDto, ListReimbursementsQuery, ReasonDto, ResolveDifferenceDto, UploadDocumentDto } from './dto/medical-leave.dto.js';

type Upload = { originalname: string; size: number; buffer: Buffer; mimetype: string };
const upload = FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES + 1, files: 1 } });

/**
 * LM-5B — Reintegros Institucionales. LM-8: controles diferenciados (medical_leaves.economic.*):
 * consulta (view), registro (register), conciliación (reconcile), modificación (modify),
 * aprobación de ajustes (approve) y anulación o reversión (reverse).
 */
@Controller('institutional-reimbursements')
export class InstitutionalReimbursementsController {
  constructor(private readonly service: InstitutionalReimbursementsService, private readonly economics: MedicalLeaveEconomicsService) {}

  @Get('cube') @Permissions('medical_leaves.economic.view')
  async cube(@Query() q: CubeQuery, @CurrentUser() user: AuthenticatedUser, @Res({ passthrough: true }) res: Response) {
    if (q.format === 'xlsx' || q.format === 'csv') {
      const f = await this.service.export(q, user, q.format);
      res.set({ 'Content-Type': f.type, 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${f.name}"` });
      return new StreamableFile(f.body);
    }
    return this.service.cube(q, user);
  }

  @Get('leaves/:leaveId/account') @Permissions('medical_leaves.economic.view')
  account(@Param('leaveId') leaveId: string, @CurrentUser() user: AuthenticatedUser) { return this.economics.account(leaveId, user); }

  @Get('documents/:documentId/:mode') @Permissions('medical_leaves.economic.view')
  async document(@Param('documentId') documentId: string, @Param('mode') mode: string, @CurrentUser() user: AuthenticatedUser, @Res({ passthrough: true }) res: Response) {
    const { stream, doc } = await this.service.open(documentId, user, mode === 'download' ? 'DOWNLOAD' : 'VIEW');
    res.set({ 'Content-Type': doc.mimeType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `${mode === 'download' ? 'attachment' : 'inline'}; filename="${encodeURIComponent(doc.originalName)}"` });
    return new StreamableFile(stream);
  }

  @Get() @Permissions('medical_leaves.economic.view')
  list(@Query() q: ListReimbursementsQuery, @CurrentUser() user: AuthenticatedUser) { return this.service.list(q, user); }

  @Post() @Permissions('medical_leaves.economic.register')
  create(@Body() dto: CreateReimbursementDto, @CurrentUser() user: AuthenticatedUser) { return this.service.create(dto, user); }

  @Get(':id') @Permissions('medical_leaves.economic.view')
  get(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.service.get(id, user); }

  @Post(':id/documents') @Permissions('medical_leaves.economic.register') @UseInterceptors(upload)
  uploadDocument(@Param('id') id: string, @UploadedFile() file: Upload, @Body() dto: UploadDocumentDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.upload(id, file, dto.documentType, dto.notes, user);
  }

  @Post(':id/allocations') @Permissions('medical_leaves.economic.reconcile')
  allocate(@Param('id') id: string, @Body() dto: AllocateReimbursementDto, @CurrentUser() user: AuthenticatedUser) { return this.service.allocate(id, dto, user); }

  @Post(':id/allocations/:entryId/reverse') @Permissions('medical_leaves.economic.reverse')
  reverse(@Param('id') id: string, @Param('entryId') entryId: string, @Body() dto: AnnulMedicalLeaveDto, @CurrentUser() user: AuthenticatedUser) { return this.service.reverseAllocation(id, entryId, dto.reason, user); }

  @Post(':id/differences') @Permissions('medical_leaves.economic.modify')
  addDifference(@Param('id') id: string, @Body() dto: DifferenceDto, @CurrentUser() user: AuthenticatedUser) { return this.service.addDifference(id, dto, user); }

  @Post(':id/differences/:differenceId/resolve') @Permissions('medical_leaves.economic.approve')
  resolveDifference(@Param('id') id: string, @Param('differenceId') differenceId: string, @Body() dto: ResolveDifferenceDto, @CurrentUser() user: AuthenticatedUser) { return this.service.resolveDifference(id, differenceId, dto, user); }

  @Post(':id/close') @Permissions('medical_leaves.economic.reconcile')
  close(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthenticatedUser) { return this.service.close(id, dto.reason, user); }

  @Post(':id/reopen') @Permissions('medical_leaves.economic.approve')
  reopen(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthenticatedUser) { return this.service.reopen(id, dto.reason, user); }

  @Post(':id/annul') @Permissions('medical_leaves.economic.reverse')
  annul(@Param('id') id: string, @Body() dto: AnnulMedicalLeaveDto, @CurrentUser() user: AuthenticatedUser) { return this.service.annul(id, dto.reason, user); }
}
