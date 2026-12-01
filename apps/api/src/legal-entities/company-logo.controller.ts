import { Controller, Delete, Get, Header, Param, Post, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { Roles } from '../common/decorators/roles.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { CompanyLogoService, type LogoUpload } from './company-logo.service.js';
import { LOGO_MAX_BYTES } from './logo-image.js';

const upload = FileInterceptor('file', { limits: { fileSize: LOGO_MAX_BYTES + 1, files: 1 } });

/**
 * LOGO-01 — «Logotipo corporativo» del mantenedor de empresas: consulta ADMIN y RRHH (mismos roles que la empresa, con
 * su alcance por empresa); cargar, reemplazar y eliminar solo ADMIN (los mismos que modifican la empresa).
 */
@Controller('legal-entities')
export class CompanyLogoController {
  constructor(private readonly logos: CompanyLogoService) {}

  @Roles('ADMIN', 'RRHH')
  @Get(':id/logo/meta')
  meta(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.logos.meta(id, user); }

  @Roles('ADMIN', 'RRHH')
  @Get(':id/logo')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async file(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser, @Res({ passthrough: true }) res: Response) {
    const f = await this.logos.file(id, user);
    res.setHeader('Content-Type', f.mimeType);
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.setHeader('ETag', `"${f.sha256}"`);
    return new StreamableFile(f.data);
  }

  @Roles('ADMIN', 'RRHH')
  @Get(':id/logo/history')
  history(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.logos.history(id, user); }

  @Roles('ADMIN')
  @Post(':id/logo')
  @UseInterceptors(upload)
  upload(@Param('id') id: string, @UploadedFile() file: LogoUpload | undefined, @CurrentUser() user: AuthenticatedUser) { return this.logos.upload(id, file, user); }

  @Roles('ADMIN')
  @Delete(':id/logo')
  remove(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.logos.remove(id, user); }
}
