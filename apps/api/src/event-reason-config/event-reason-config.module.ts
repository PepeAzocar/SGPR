import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Global, Module, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ArrayMaxSize, IsArray, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { recordMaintainerAudit } from '../common/maintainer-audit/maintainer-audit.js';
import { EventReasonConfigService } from './event-reason-config.service.js';
import { EventReasonUsageService, type ConsumerScope } from './event-reason-usage.service.js';
import { CreateEventReasonConfigDto, CreateEventReasonVersionDto, EventReasonFieldDto, UpdateEventReasonConfigDto, UpdateEventReasonVersionDto } from './dto/event-reason-config.dto.js';

class ReplaceFieldsDto {
  @IsArray() @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => EventReasonFieldDto) fields: EventReasonFieldDto[];
}

const scopeOf = (s?: string): ConsumerScope => {
  if (s === 'CONTRACT' || s === 'ANNEX') return s;
  throw new BadRequestException('Ámbito inválido: CONTRACT o ANNEX');
};
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const dayParam = (v?: string) => {
  if (!v || !DAY.test(v)) throw new BadRequestException('Indique la fecha efectiva (AAAA-MM-DD)');
  return v;
};

/**
 * MREG-05 — Motor de Motivos de Eventos (UTILIDADES → Crear Motivos de Eventos). La configuración ya
 * existía sin publicarse: aquí se expone con permisos de Utilidades y queda auditada. Una versión en uso
 * no cambia de significado (lo garantiza el servicio).
 */
@Controller('event-reason-config')
export class EventReasonConfigController {
  constructor(private readonly service: EventReasonConfigService, private readonly prisma: PrismaService) {}

  private audit(entityId: string, action: string, user: AuthenticatedUser, after: unknown) {
    return recordMaintainerAudit(this.prisma, { entity: 'EventReasonConfig', entityId, action, performedBy: user?.email ?? 'sistema', after: after as object });
  }

  @Get('registry') @Permissions('utilities.view') registry() { return this.service.registry(); }
  @Get() @Permissions('utilities.view') list(@Query('eventTypeId') eventTypeId?: string) { return this.service.list(eventTypeId || undefined); }
  @Get(':id') @Permissions('utilities.view') findOne(@Param('id') id: string) { return this.service.findOne(id); }

  @Post() @Permissions('utilities.manage')
  async create(@Body() dto: CreateEventReasonConfigDto, @CurrentUser() user: AuthenticatedUser) {
    const r = await this.service.create(dto, user.email);
    if (r) await this.audit(r.id, 'ALTA', user, dto);
    return r;
  }

  @Patch(':id') @Permissions('utilities.manage')
  async update(@Param('id') id: string, @Body() dto: UpdateEventReasonConfigDto, @CurrentUser() user: AuthenticatedUser) {
    const r = await this.service.update(id, dto, user.email);
    await this.audit(id, 'MODIFICACION', user, dto);
    return r;
  }

  @Post(':id/versions') @Permissions('utilities.manage')
  async createVersion(@Param('id') id: string, @Body() dto: CreateEventReasonVersionDto, @CurrentUser() user: AuthenticatedUser) {
    const v = await this.service.createVersion(id, dto, user.email);
    await this.audit(id, 'ALTA_VERSION', user, dto);
    return v;
  }

  @Patch('versions/:versionId') @Permissions('utilities.manage')
  async updateVersion(@Param('versionId') versionId: string, @Body() dto: UpdateEventReasonVersionDto, @CurrentUser() user: AuthenticatedUser) {
    const v = await this.service.updateVersion(versionId, dto, user.email);
    await this.audit(versionId, 'MODIFICACION_VERSION', user, dto);
    return v;
  }

  @Put('versions/:versionId/fields') @Permissions('utilities.manage')
  async replaceFields(@Param('versionId') versionId: string, @Body() dto: ReplaceFieldsDto, @CurrentUser() user: AuthenticatedUser) {
    const v = await this.service.replaceFields(versionId, dto.fields, user.email);
    await this.audit(versionId, 'CAMPOS_VERSION', user, dto.fields);
    return v;
  }

  @Delete('versions/:versionId') @Permissions('utilities.manage')
  async removeVersion(@Param('versionId') versionId: string, @CurrentUser() user: AuthenticatedUser) {
    const v = await this.service.removeVersion(versionId);
    await this.audit(versionId, 'BAJA_VERSION', user, null);
    return v;
  }
}

/** Consumo por Contratos y Anexos: motivos disponibles a una fecha efectiva y su formulario dinámico. */
@Controller('event-reason-usage')
export class EventReasonUsageController {
  constructor(private readonly usage: EventReasonUsageService, private readonly prisma: PrismaService, private readonly scope: EmployerScopeService) {}

  @Get('available') @Permissions('people.view')
  available(@Query('scope') scope?: string, @Query('at') at?: string) { return this.usage.available(scopeOf(scope), dayParam(at)); }

  @Get('sources/:key') @Permissions('people.view')
  sources(@Param('key') key: string) { return this.usage.sourceOptions(key); }

  @Get(':reasonId/form') @Permissions('people.view')
  async form(@Param('reasonId') reasonId: string, @Query('scope') scope?: string, @Query('at') at?: string, @Query('contractId') contractId?: string) {
    if (contractId) {
      // Los valores anteriores provienen del contrato: solo dentro del alcance del usuario.
      const c = await this.prisma.contract.findUnique({ where: { id: contractId }, select: { legalEntityId: true } });
      if (!c) throw new BadRequestException('Contrato inexistente');
      await this.scope.assert([c.legalEntityId]).catch(() => { throw new ForbiddenException('No tiene acceso al contrato'); });
    }
    return this.usage.formDefinition(reasonId, scopeOf(scope), dayParam(at), contractId || undefined);
  }
}

@Global()
@Module({
  controllers: [EventReasonConfigController, EventReasonUsageController],
  providers: [EventReasonConfigService, EventReasonUsageService],
  exports: [EventReasonConfigService, EventReasonUsageService],
})
export class EventReasonConfigModule {}
