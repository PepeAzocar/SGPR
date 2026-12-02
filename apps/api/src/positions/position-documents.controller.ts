import { Body, Controller, Get, Param, ParseIntPipe, Post, Put, Query, Res, StreamableFile, UploadedFile, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FileFieldsInterceptor, FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { PositionOriginService, DECLARATIONS, ORIGIN_TYPE_LABEL, ORIGIN_SIGNATURE_LABEL, type OriginMeta, type UploadFile } from './position-origin.service.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PositionDocumentsService, type ApprovalAction } from './position-documents.service.js';

export class TransitionDto {
  @IsIn(['ENVIAR_REVISION', 'REVISAR', 'APROBAR', 'RECHAZAR']) action!: ApprovalAction;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  /** DOC-02: aceptación expresa de la declaración de responsabilidad (operador al enviar, revisor al revisar). */
  @IsOptional() @IsBoolean() declaration?: boolean;
  /** DOC-02: tipo de error que motiva el rechazo. */
  @IsOptional() @IsIn(['ERROR_REGISTRO', 'ERROR_DEFINICION']) rejectionKind?: string;
}
export class LinkOriginDto { @IsString() originDocumentId!: string }
export class PolicyDto {
  @IsArray() @ArrayMaxSize(6) @IsString({ each: true }) tiposAceptados!: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) rolesCompetentes?: string[];
  @IsOptional() @IsIn(['FES_TOTP', 'FEA']) modalidadFirma?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5) firmasRequeridas?: number;
  @IsOptional() @IsObject() validaciones?: Record<string, unknown>;
  @IsOptional() @IsBoolean() activo?: boolean;
}

/**
 * DOC-01 — Aprobación de versiones y ficha oficial de posiciones. La consulta exige people.view; enviar a revisión,
 * people.manage; revisar y aprobar, permisos explícitos positions.review / positions.approve (sin atajo del ADMIN).
 */
@Roles()
@Controller('positions')
export class PositionDocumentsController {
  constructor(private readonly docs: PositionDocumentsService, private readonly origin: PositionOriginService) {}

  @Get(':id/approval') @Permissions('people.view')
  approval(@Param('id') id: string, @CurrentUser() u: AuthenticatedUser) { return this.docs.approval(id, u); }

  @Post(':id/versions/:version/transition') @Permissions('people.view')
  transition(@Param('id') id: string, @Param('version', ParseIntPipe) version: number, @Body() dto: TransitionDto, @CurrentUser() u: AuthenticatedUser) {
    return this.docs.transition(id, version, dto.action, dto.note, u, { declaration: dto.declaration, rejectionKind: dto.rejectionKind });
  }

  // ── DOC-02: documento de origen, supresión, firma y ficha oficial conservada ─────────────────────────────
  @Post(':id/versions/:version/origin') @Permissions('people.manage')
  linkOrigin(@Param('id') id: string, @Param('version', ParseIntPipe) version: number, @Body() dto: LinkOriginDto, @CurrentUser() u: AuthenticatedUser) {
    return this.origin.linkVersion(id, version, dto.originDocumentId, u);
  }
  @Get(':id/suppression-check') @Permissions('people.view')
  suppression(@Param('id') id: string, @Query('on') on: string | undefined, @CurrentUser() u: AuthenticatedUser) {
    return this.origin.suppressionCheck(id, on && /^\d{4}-\d{2}-\d{2}$/.test(on) ? on : new Date().toISOString().slice(0, 10), u);
  }
  @Post(':id/versions/:version/signature-intent') @Permissions('people.view')
  intent(@Param('id') id: string, @Param('version', ParseIntPipe) version: number, @CurrentUser() u: AuthenticatedUser) { return this.docs.signatureIntent(id, version, u); }

  @Post(':id/versions/:version/approve-sign') @Permissions('people.view')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 15 * 1024 * 1024, files: 1 } }))
  approveSign(@Param('id') id: string, @Param('version', ParseIntPipe) version: number, @Body() body: { intentId?: string; totp?: string; declaration?: string | boolean }, @UploadedFile() file: { buffer: Buffer } | undefined, @CurrentUser() u: AuthenticatedUser) {
    return this.docs.approveAndSign(id, version, body, file, u);
  }
  @Get(':id/versions/:version/official-pdf') @Permissions('people.view')
  async officialPdf(@Param('id') id: string, @Param('version', ParseIntPipe) version: number, @CurrentUser() u: AuthenticatedUser, @Res({ passthrough: true }) res: Response) {
    const f = await this.docs.officialPdf(id, version, u);
    res.set({ 'Content-Type': f.mimeType, 'Content-Disposition': `attachment; filename="${f.fileName}"`, 'X-Document-SHA256': f.sha256 });
    return new StreamableFile(f.buffer);
  }

  /** Datos documentales de la ficha (código de verificación estable, aprobación, firma y empresa). No crea versiones. */
  @Get(':id/document') @Permissions('people.view')
  document(@Param('id') id: string, @Query('version') version: string | undefined, @CurrentUser() u: AuthenticatedUser) {
    return this.docs.ficha(id, version ? Number(version) : undefined, u);
  }

  @Post(':id/versions/:version/official-document') @Permissions('documents.manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 15 * 1024 * 1024, files: 1 } }))
  official(@Param('id') id: string, @Param('version', ParseIntPipe) version: number, @UploadedFile() file: { buffer: Buffer; originalname?: string; mimetype?: string } | undefined, @CurrentUser() u: AuthenticatedUser) {
    return this.docs.registerOfficial(id, version, file, u);
  }
}

/** DOC-02 — Documentos de origen, políticas documentales y regularización (rutas sin :id de posición). */
@Roles()
@Controller('position-documents')
export class PositionOriginController {
  constructor(private readonly origin: PositionOriginService) {}

  @Get('declarations') @Permissions('people.view')
  declarations() { return { declarations: DECLARATIONS, originTypes: ORIGIN_TYPE_LABEL, originSignatureModes: ORIGIN_SIGNATURE_LABEL }; }

  @Post('origin-documents') @Permissions('people.manage')
  @UseInterceptors(FileFieldsInterceptor([{ name: 'principal', maxCount: 1 }, { name: 'complementarios', maxCount: 10 }], { limits: { fileSize: 15 * 1024 * 1024, files: 11 } }))
  upload(@Body() meta: OriginMeta, @UploadedFiles() files: { principal?: UploadFile[]; complementarios?: UploadFile[] } | undefined, @CurrentUser() u: AuthenticatedUser) {
    return this.origin.upload(meta, files?.principal?.[0], files?.complementarios ?? [], u);
  }
  @Get('origin-documents') @Permissions('people.view')
  list(@Query() q: { positionId?: string; legalEntityId?: string; available?: string }, @CurrentUser() u: AuthenticatedUser) { return this.origin.list(q, u); }
  @Get('origin-documents/:oid') @Permissions('people.view')
  get(@Param('oid') oid: string, @CurrentUser() u: AuthenticatedUser) { return this.origin.get(oid, u); }

  @Get('regularization') @Permissions('people.view')
  pending(@Query('legalEntityId') le: string | undefined, @CurrentUser() u: AuthenticatedUser) { return this.origin.regularizationPending(le, u); }

  @Get('policies') @Permissions('people.view')
  policies(@Query('legalEntityId') le: string | undefined, @CurrentUser() u: AuthenticatedUser) { return this.origin.policies(le, u); }
  @Put('policies/:legalEntityId/:movimiento') @Permissions('documents.config')
  setPolicy(@Param('legalEntityId') le: string, @Param('movimiento') m: string, @Body() dto: PolicyDto, @CurrentUser() u: AuthenticatedUser) { return this.origin.upsertPolicy(le, m, dto, u); }
}
