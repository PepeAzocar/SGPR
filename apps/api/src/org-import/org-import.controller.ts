import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { OrgImportService } from './org-import.service.js';

/**
 * ORG-IMP — Exportar / importar estructuras organizacionales (paquete GPR-ESTRUCTURA-1).
 * Exportar: consulta de estructura (people.view). Previsualizar e importar: administrador (ADMIN) con people.manage,
 * los mismos requisitos que crear empresas, cargos y unidades en sus mantenedores.
 */
@Controller('org-import')
export class OrgImportController {
  constructor(private readonly service: OrgImportService) {}

  @Get('export') @Permissions('people.view')
  export(@Query('legalEntityId') legalEntityId: string, @Query('excluir') excluir: string | undefined, @CurrentUser() user: AuthenticatedUser) {
    return this.service.exportPackage(legalEntityId, user, excluir === undefined ? 'PRUEBA' : excluir);
  }

  @Post('preview') @Roles('ADMIN') @Permissions('people.manage')
  preview(@Body() body: { paquete: unknown }, @CurrentUser() user: AuthenticatedUser) {
    return this.service.preview(body?.paquete, user);
  }

  @Post('apply') @Roles('ADMIN') @Permissions('people.manage')
  apply(@Body() body: { paquete: unknown; huella: string }, @CurrentUser() user: AuthenticatedUser) {
    return this.service.apply(body?.paquete, body?.huella, user);
  }
}
