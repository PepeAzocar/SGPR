import { Global, Module } from '@nestjs/common';
import { CompanyLogoController } from './company-logo.controller.js';
import { CompanyLogoService } from './company-logo.service.js';

/** LOGO-01 — Logotipo corporativo: global para que todos los generadores de documentos lo incrusten. */
@Global()
@Module({ controllers: [CompanyLogoController], providers: [CompanyLogoService], exports: [CompanyLogoService] })
export class CompanyLogoModule {}
