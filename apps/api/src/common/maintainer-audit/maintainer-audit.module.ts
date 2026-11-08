import { Controller, Get, Global, Module, Param, UseGuards } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { PrismaService } from '../../prisma/prisma.service.js';
import { Roles } from '../decorators/roles.decorator.js';
import { RolesGuard } from '../guards/roles.guard.js';
import { AUDITED_CATALOGS, CatalogAuditInterceptor } from './catalog-audit.interceptor.js';

@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('maintainer-audit')
export class MaintainerAuditController {
  constructor(private readonly prisma: PrismaService) {}

  /** Recursos con bitácora: la interfaz muestra «Historial» solo en ellos. */
  @Get('resources') resources() { return Object.keys(AUDITED_CATALOGS); }

  @Get(':entity/:id')
  history(@Param('entity') entity: string, @Param('id') entityId: string) {
    return this.prisma.maintainerAudit.findMany({ where: { entity, entityId }, orderBy: { performedAt: 'desc' } });
  }
}

@Global()
@Module({
  controllers: [MaintainerAuditController],
  providers: [{ provide: APP_INTERCEPTOR, useClass: CatalogAuditInterceptor }],
})
export class MaintainerAuditModule {}
