import { ForbiddenException } from '@nestjs/common';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { Body, Controller, Get, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { IsArray, IsBoolean, IsOptional, IsString } from 'class-validator';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { IntegrationProcessorService } from './integration-processor.service.js';
import { IntegrationManualService } from './integration-manual.service.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';

/** INT-003: selección de la integración manual. */
class ManualIntegrationDto {
  @IsOptional() @IsArray() @IsString({ each: true }) employeeIds?: string[];
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @IsString() laborRegimeId?: string;
  @IsOptional() @IsString() staffCategoryId?: string;
  @IsOptional() @IsString() departmentId?: string;
  @IsOptional() @IsString() costCenterId?: string;
  @IsOptional() @IsBoolean() includeCollective?: boolean;
  @IsOptional() @IsBoolean() reevaluatePending?: boolean;
}
import { CLASSIFICATION_LABELS } from './impact.js';
import type { Prisma } from '../generated/prisma/client.js';

/** Bandejas: grupos de estados que se consultan juntos. */
const TRAYS: Record<string, Prisma.IntegrationEventWhereInput['status']> = {
  pending: { in: ['PENDING', 'HELD', 'RETRY'] },
  integrated: { in: ['INTEGRATED', 'NOT_APPLICABLE'] },
  observed: 'OBSERVED',
  failed: 'FAILED',
};

const serialize = <T extends { sequence: bigint }>(e: T) => ({ ...e, sequence: e.sequence.toString() });

@UseGuards(RolesGuard)
@Controller('integration')
export class IntegrationController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly processor: IntegrationProcessorService,
    private readonly manual: IntegrationManualService,
    private readonly scope: EmployerScopeService,
  ) {}

  /** SEG-CRIT: eventos visibles = de colaboradores con contrato en las empresas del alcance o de esas empresas. */
  private async eventWhere() {
    const [entities, employees] = await Promise.all([this.scope.current(), this.scope.employeeIds()]);
    if (!entities) return {};
    return { OR: [{ aggregateType: 'EMPLOYEE', aggregateId: { in: employees ?? [] } }, { aggregateType: 'LEGAL_ENTITY', aggregateId: { in: entities } }] };
  }
  private async assertEvent(ev: { aggregateType: string; aggregateId: string }) {
    const [entities, employees] = await Promise.all([this.scope.current(), this.scope.employeeIds()]);
    if (!entities) return;
    const ok = ev.aggregateType === 'LEGAL_ENTITY' ? entities.includes(ev.aggregateId) : (employees ?? []).includes(ev.aggregateId);
    if (!ok) throw new ForbiddenException('No tiene acceso a la integración de esta empresa');
  }
  private async assertTargets(dto: ManualIntegrationDto) {
    const [entities, employees] = await Promise.all([this.scope.current(), this.scope.employeeIds()]);
    if (!entities) return;
    const targets = await this.manual.resolve(dto);
    const outside = targets.filter((t) => (t.type === 'LEGAL_ENTITY' ? !entities.includes(t.id) : !(employees ?? []).includes(t.id)));
    if (outside.length || !targets.length && !entities.length) throw new ForbiddenException('La selección incluye colaboradores o empresas fuera de su alcance');
  }

  /** Estado del servicio y conteos por estado. */
  @Roles('ADMIN', 'RRHH')
  @Get('summary')
  async summary() {
    const ew = await this.eventWhere();
    const xw = await this.exceptionWhere();
    const [byStatus, openExceptions, retroPending, oldestPending] = await Promise.all([
      this.prisma.integrationEvent.groupBy({ by: ['status'], where: ew as never, _count: { _all: true } }),
      this.prisma.integrationException.count({ where: { status: 'OPEN', ...xw } }),
      this.prisma.integrationRetroactivity.count({ where: { status: 'PENDING_CORRECTION', ...(await this.scope.where('legalEntityId').then((w) => ('legalEntityId' in w ? { process: w } : {}))) } }),
      this.prisma.integrationEvent.findFirst({ where: { status: { in: ['PENDING', 'HELD', 'RETRY'] }, ...ew } as never, orderBy: { sequence: 'asc' }, select: { occurredAt: true } }),
    ]);
    return {
      processor: this.processor.status(),
      counts: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])),
      openExceptions,
      retroPending,
      oldestPendingAt: oldestPending?.occurredAt ?? null,
      classifications: CLASSIFICATION_LABELS,
    };
  }

  @Roles('ADMIN', 'RRHH')
  @Get('events')
  async events(@Query('tray') tray?: string, @Query('employeeId') employeeId?: string, @Query('limit') limit?: string) {
    const rows = await this.prisma.integrationEvent.findMany({
      where: { ...(tray && TRAYS[tray] ? { status: TRAYS[tray] } : {}), ...(employeeId ? { aggregateId: employeeId } : {}), ...(await this.eventWhere()) } as never,
      orderBy: { sequence: 'desc' },
      take: Math.min(Number(limit) || 200, 1000),
    });
    const names = await this.names(rows.map((r) => r.aggregateId));
    return rows.map((r) => ({ ...serialize(r), aggregateName: names.get(r.aggregateId) ?? null }));
  }

  @Roles('ADMIN', 'RRHH')
  @Get('events/:id')
  async event(@Param('id') id: string) {
    const ev = await this.prisma.integrationEvent.findUnique({ where: { id } });
    if (!ev) throw new NotFoundException('Evento de integración no encontrado');
    await this.assertEvent(ev);
    const runs = await this.prisma.integrationRun.findMany({ where: { eventIds: { has: id } }, orderBy: { finishedAt: 'asc' } });
    // Trazabilidad individual: registros de Clases de Datos originados por ESTE cambio de
    // origen (su evento del colaborador o su registro fuente), incluidos los ya superados.
    const records = await this.prisma.payrollDataRecord.findMany({
      where: {
        ...(ev.aggregateType === 'EMPLOYEE' ? { employeeId: ev.aggregateId } : { legalEntityId: ev.aggregateId }),
        OR: [{ sourceEventId: ev.sourceId }, { sourceTable: ev.sourceTable, sourceId: ev.sourceId }],
      },
      include: { dataItem: { select: { code: true } } },
      orderBy: [{ recordedAt: 'asc' }, { validFrom: 'asc' }],
    });
    return {
      ...serialize(ev),
      runs,
      records: records.map(({ dataItem, ...r }) => ({ ...r, itemCode: dataItem.code })),
    };
  }

  @Roles('ADMIN', 'RRHH')
  @Get('exceptions')
  async exceptions(@Query('status') status?: string) {
    const rows = await this.prisma.integrationException.findMany({
      where: { ...(status === 'RESOLVED' ? { status: 'RESOLVED' as const } : status === 'ALL' ? {} : { status: 'OPEN' as const }), ...(await this.exceptionWhere()) },
      orderBy: [{ status: 'asc' }, { firstSeenAt: 'asc' }],
    });
    const names = await this.names(rows.map((r) => r.employeeId ?? r.legalEntityId ?? ''));
    return rows.map((r) => ({ ...r, subjectName: names.get(r.employeeId ?? r.legalEntityId ?? '') ?? null }));
  }

  @Roles('ADMIN', 'RRHH')
  @Get('retroactive')
  async retroactive() {
    const allowed = await this.scope.current();
    const rows = await this.prisma.integrationRetroactivity.findMany({
      where: allowed ? { process: { legalEntityId: { in: allowed } } } : {},
      orderBy: { createdAt: 'desc' },
      take: 500,
      include: { process: { select: { id: true, status: true, legalEntityId: true, laborRegimeId: true, payrollPeriod: { select: { year: true, month: true } } } } },
    });
    const names = await this.names(rows.map((r) => r.employeeId ?? ''));
    return rows.map((r) => ({ ...r, employeeName: names.get(r.employeeId ?? '') ?? null }));
  }

  /** INT-001: reevalúa ahora las incidencias abiertas contra el origen. */
  @Roles('ADMIN')
  @Post('exceptions/recheck')
  async recheck() {
    await this.scope.assertGlobal('Reevaluar todas las incidencias');
    return this.processor.recheckExceptions();
  }

  /**
   * INT-003: integración manual de uno o varios colaboradores o de un grupo, con el mismo
   * motor que la automática. Devuelve lo procesado, integrado, retenido y fallido.
   */
  @Roles('ADMIN')
  @Post('manual')
  async manualIntegration(@Body() dto: ManualIntegrationDto, @CurrentUser() user: AuthenticatedUser) {
    await this.assertTargets(dto);
    return this.manual.run(dto, user?.email ?? null);
  }

  /** INT-003: vista previa de los colaboradores alcanzados por una selección (sin procesar). */
  @Roles('ADMIN', 'RRHH')
  @Post('manual/preview')
  async manualPreview(@Body() dto: ManualIntegrationDto) {
    await this.assertTargets(dto);
    const targets = await this.manual.resolve(dto);
    return { aggregates: targets.length, employees: targets.filter((t) => t.type === 'EMPLOYEE').length, legalEntities: targets.filter((t) => t.type === 'LEGAL_ENTITY').length };
  }

  /** Ejecuta un ciclo ahora, reevaluando también lo retenido. */
  @Roles('ADMIN')
  @Post('process-now')
  async processNow() {
    await this.scope.assertGlobal('Procesar la cola de integración');
    // Mismo servicio y test de consistencia que la ejecución automática.
    const recheck = await this.processor.recheckExceptions();
    const cycle = await this.processor.runCycle(true);
    return { cycle, recheck };
  }

  @Roles('ADMIN')
  @Post('events/:id/retry')
  async retry(@Param('id') id: string) {
    const target = await this.prisma.integrationEvent.findUnique({ where: { id } });
    if (target) await this.assertEvent(target);
    const ev = await this.processor.retry(id);
    if (!ev) throw new NotFoundException('Solo se reintentan eventos FALLIDOS');
    return serialize(ev);
  }

  private async exceptionWhere() {
    const [entities, employees] = await Promise.all([this.scope.current(), this.scope.employeeIds()]);
    if (!entities) return {};
    return { OR: [{ employeeId: { in: employees ?? [] } }, { legalEntityId: { in: entities } }] };
  }

  private async names(ids: string[]) {
    const unique = [...new Set(ids.filter(Boolean))];
    const [employees, entities] = await Promise.all([
      this.prisma.employee.findMany({ where: { id: { in: unique } }, select: { id: true, firstName: true, lastName: true } }),
      this.prisma.legalEntity.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } }),
    ]);
    return new Map<string, string>([
      ...employees.map((e) => [e.id, `${e.firstName} ${e.lastName}`] as [string, string]),
      ...entities.map((l) => [l.id, l.name] as [string, string]),
    ]);
  }
}
