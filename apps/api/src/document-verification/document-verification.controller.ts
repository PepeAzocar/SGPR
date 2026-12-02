import { Body, Controller, Get, NotFoundException, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { DocumentVerificationService } from './document-verification.service.js';

export class IssuanceDto {
  @IsString() @Matches(/^[0-9a-f]{64}$/) fileSha256!: string;
  @IsOptional() @IsInt() @Min(1) sizeBytes?: number;
  @IsOptional() @IsString() @MaxLength(40) watermark?: string;
  @IsOptional() @IsIn(['DESCARGA']) channel?: 'DESCARGA';
}

/** DOC-01 — Verificación documental interna (alcance por empresa) y registro de emisiones. */
@Roles()
@Controller('document-verification')
export class DocumentVerificationController {
  constructor(private readonly service: DocumentVerificationService) {}

  @Get(':code') @Permissions('documents.verification')
  verify(@Param('code') code: string, @Query('file') file: string | undefined, @CurrentUser() user: AuthenticatedUser, @Req() req: Request) {
    return this.service.verify(code, { user, client: `u:${user.userId}:${this.service.clientHash(req.ip)}`, fileSha256: file });
  }

  @Post(':code/issuances') @Permissions('people.view')
  issue(@Param('code') code: string, @Body() dto: IssuanceDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.issue(code, { fileSha256: dto.fileSha256, sizeBytes: dto.sizeBytes, channel: 'DESCARGA', watermark: dto.watermark ?? null }, user);
  }
}

/** DOC-01 — Consulta pública (QR): solo antecedentes no confidenciales; límites por cliente contra enumeración y abuso. */
@Controller('public/verification')
export class PublicVerificationController {
  constructor(private readonly service: DocumentVerificationService) {}

  @Public() @Get(':code')
  verify(@Param('code') code: string, @Query('file') file: string | undefined, @Req() req: Request) {
    if (!this.service.publicEnabled()) throw new NotFoundException('La verificación pública no está habilitada; ingrese a GPR para verificar el documento');
    return this.service.verify(code, { user: null, client: `p:${this.service.clientHash(req.ip)}`, fileSha256: file });
  }
}
