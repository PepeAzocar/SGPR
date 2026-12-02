import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PositionDocumentsService, type ApprovalAction } from './position-documents.service.js';

export class TransitionDto {
  @IsIn(['ENVIAR_REVISION', 'REVISAR', 'APROBAR', 'RECHAZAR']) action!: ApprovalAction;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

/**
 * DOC-01 — Aprobación de versiones y ficha oficial de posiciones. La consulta exige people.view; enviar a revisión,
 * people.manage; revisar y aprobar, permisos explícitos positions.review / positions.approve (sin atajo del ADMIN).
 */
@Roles()
@Controller('positions')
export class PositionDocumentsController {
  constructor(private readonly docs: PositionDocumentsService) {}

  @Get(':id/approval') @Permissions('people.view')
  approval(@Param('id') id: string, @CurrentUser() u: AuthenticatedUser) { return this.docs.approval(id, u); }

  @Post(':id/versions/:version/transition') @Permissions('people.view')
  transition(@Param('id') id: string, @Param('version', ParseIntPipe) version: number, @Body() dto: TransitionDto, @CurrentUser() u: AuthenticatedUser) {
    return this.docs.transition(id, version, dto.action, dto.note, u);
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
