import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { MAX_DOCUMENT_BYTES } from '../medical-leaves/private-storage.js';
import { DocumentManagementService, type Upload } from './document-management.service.js';
import { DocumentSourcesService } from './document-sources.service.js';
import { DocumentDeliveryService } from './document-delivery.service.js';
import {
  AnnulDeliveryDto, AnnulDocumentDto, CategoryDto, ConsentDto, DeliverDto, GenerateFromTemplateDto, HistoryQuery, IssueDeliveryDto,
  ListDocumentsQuery, NewVersionDto, ReceiveDto, RevokeConsentDto, SyncDto, UpdateDocumentDto, UploadDocumentDto,
} from './dto.js';

const upload = FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES + 1, files: 1 } });

/**
 * GPR-GD — Gestión de Personas → Gestión Documental. Permisos: documents.view (consulta),
 * .download, .manage (registro, versiones, plantillas, sincronización), .annul, .delivery
 * (entregas y consentimientos), .config (categorías), .audit (historial), .simulate (copias de
 * simulación). Funciona con GPR-FE activo o desactivado.
 */
@Controller('document-management')
export class DocumentManagementController {
  constructor(private readonly gd: DocumentManagementService, private readonly sources: DocumentSourcesService, private readonly delivery: DocumentDeliveryService) {}

  // ── Expediente digital ──────────────────────────────────────────────────────────────────
  @Get('employee-files/:employeeId') @Permissions('documents.view')
  employeeFile(@Param('employeeId') employeeId: string, @Query('simulations') simulations: string | undefined, @CurrentUser() user: AuthenticatedUser) {
    return this.gd.employeeFile(employeeId, user, simulations === 'true');
  }

  @Post('employee-files/:employeeId/documents') @Permissions('documents.manage') @UseInterceptors(upload)
  upload(@Param('employeeId') employeeId: string, @Body() dto: UploadDocumentDto, @UploadedFile() file: Upload, @CurrentUser() user: AuthenticatedUser) {
    return this.gd.upload(employeeId, dto, file, user);
  }

  @Post('employee-files/:employeeId/generate') @Permissions('documents.manage')
  generate(@Param('employeeId') employeeId: string, @Body() dto: GenerateFromTemplateDto, @CurrentUser() user: AuthenticatedUser) {
    return this.gd.generateFromTemplate(employeeId, dto, user);
  }

  @Get('employee-files/:employeeId/consents') @Permissions('documents.view')
  consents(@Param('employeeId') employeeId: string, @CurrentUser() user: AuthenticatedUser) { return this.delivery.consents(employeeId, user); }

  @Post('employee-files/:employeeId/consents') @Permissions('documents.delivery')
  registerConsent(@Param('employeeId') employeeId: string, @Body() dto: ConsentDto, @CurrentUser() user: AuthenticatedUser) { return this.delivery.registerConsent(employeeId, dto, user); }

  @Post('consents/:id/revoke') @Permissions('documents.delivery')
  revokeConsent(@Param('id') id: string, @Body() dto: RevokeConsentDto, @CurrentUser() user: AuthenticatedUser) { return this.delivery.revokeConsent(id, dto, user); }

  // ── Documentos ──────────────────────────────────────────────────────────────────────────
  @Get('documents') @Permissions('documents.view')
  list(@Query() q: ListDocumentsQuery, @CurrentUser() user: AuthenticatedUser) { return this.gd.list(q, user); }

  @Get('documents/pending') @Permissions('documents.view')
  pending(@CurrentUser() user: AuthenticatedUser) { return this.gd.pending(user); }

  @Get('documents/:id') @Permissions('documents.view')
  get(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.gd.get(id, user); }

  @Patch('documents/:id') @Permissions('documents.manage')
  update(@Param('id') id: string, @Body() dto: UpdateDocumentDto, @CurrentUser() user: AuthenticatedUser) { return this.gd.update(id, dto, user); }

  @Post('documents/:id/versions') @Permissions('documents.manage') @UseInterceptors(upload)
  newVersion(@Param('id') id: string, @Body() dto: NewVersionDto, @UploadedFile() file: Upload, @CurrentUser() user: AuthenticatedUser) {
    return this.gd.newVersion(id, dto.reason, file, user);
  }

  @Post('documents/:id/annul') @Permissions('documents.annul')
  annul(@Param('id') id: string, @Body() dto: AnnulDocumentDto, @CurrentUser() user: AuthenticatedUser) { return this.gd.annul(id, dto.reason, user); }

  @Delete('documents/:id') @Permissions('documents.manage')
  remove() { throw new BadRequestException('Los documentos no se eliminan físicamente: use la anulación con motivo'); }

  @Get('documents/:id/download') @Permissions('documents.download')
  async download(@Param('id') id: string, @Query('version') version: string | undefined, @CurrentUser() user: AuthenticatedUser, @Res({ passthrough: true }) res: Response) {
    const file = await this.gd.download(id, version ? Number(version) : undefined, user);
    res.set({ 'Content-Type': file.mimeType, 'Content-Disposition': `attachment; filename="${file.fileName}"`, 'X-Document-SHA256': file.sha256, ...(file.simulation ? { 'X-Document-Simulation': 'true' } : {}) });
    return new StreamableFile(file.buffer);
  }

  @Get('documents/:id/integrity') @Permissions('documents.view')
  integrity(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.gd.integrity(id, user); }

  @Get('documents/:id/history') @Permissions('documents.view')
  documentHistory(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.gd.history({ documentId: id }, user); }

  @Post('documents/:id/simulation-copy') @Permissions('documents.simulate')
  simulationCopy(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.gd.simulationCopy(id, user); }

  // ── Entregas ────────────────────────────────────────────────────────────────────────────
  @Get('documents/:id/deliveries') @Permissions('documents.view')
  deliveries(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.delivery.list(id, user); }

  @Post('documents/:id/deliveries') @Permissions('documents.delivery')
  issue(@Param('id') id: string, @Body() dto: IssueDeliveryDto, @CurrentUser() user: AuthenticatedUser) { return this.delivery.issue(id, dto.versionId, user); }

  @Post('deliveries/:id/deliver') @Permissions('documents.delivery')
  deliver(@Param('id') id: string, @Body() dto: DeliverDto, @CurrentUser() user: AuthenticatedUser) { return this.delivery.deliver(id, dto.channel, user); }

  @Post('deliveries/:id/receive') @Permissions('documents.delivery')
  receive(@Param('id') id: string, @Body() dto: ReceiveDto, @CurrentUser() user: AuthenticatedUser) { return this.delivery.receive(id, dto.evidence, user); }

  @Post('deliveries/:id/annul') @Permissions('documents.delivery')
  annulDelivery(@Param('id') id: string, @Body() dto: AnnulDeliveryDto, @CurrentUser() user: AuthenticatedUser) { return this.delivery.annul(id, dto.reason, user); }

  // ── Configuración, plantillas, historial, sincronización ────────────────────────────────
  @Get('categories') @Permissions('documents.view')
  categories(@Query('all') all: string | undefined) { return this.gd.categories(all === 'true'); }

  @Post('categories') @Permissions('documents.config')
  createCategory(@Body() dto: CategoryDto, @CurrentUser() user: AuthenticatedUser) { return this.gd.createCategory(dto, user); }

  @Patch('categories/:id') @Permissions('documents.config')
  updateCategory(@Param('id') id: string, @Body() dto: Partial<CategoryDto>, @CurrentUser() user: AuthenticatedUser) { return this.gd.updateCategory(id, dto, user); }

  @Delete('categories/:id') @Permissions('documents.config')
  removeCategory() { throw new BadRequestException('Las categorías no se eliminan: desactívelas'); }

  @Get('templates') @Permissions('documents.view')
  templates() { return this.gd.templates(); }

  @Get('history') @Permissions('documents.audit')
  history(@Query() q: HistoryQuery, @CurrentUser() user: AuthenticatedUser) { return this.gd.history(q, user); }

  @Post('sync') @Permissions('documents.manage')
  sync(@Body() dto: SyncDto, @CurrentUser() user: AuthenticatedUser) { return this.sources.sync(dto.employeeId, user); }
}
