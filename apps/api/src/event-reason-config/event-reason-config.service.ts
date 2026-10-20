import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertValidRange, formatDay, isEffectiveOn, planEffectiveChange, toDay } from '../common/effective-dating/effective-dating.js';
import { SPECIAL_MODULES } from '../common/special-modules.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';
import { todayDay } from '../contracts/agreement-validity.js';
import { documentVariableFor, validateFieldConfigs } from './field-rules.js';
import {
  DATA_SOURCES,
  FIELD_DATA_TYPES,
  IMPUTATION_TARGETS,
  MANAGEMENT_LABELS,
  SCOPE_LABELS as SCOPES_LABELS_COMPAT,
} from './registry.js';
import {
  CreateEventReasonConfigDto,
  CreateEventReasonVersionDto,
  EventReasonFieldDto,
  UpdateEventReasonConfigDto,
  UpdateEventReasonVersionDto,
} from './dto/event-reason-config.dto.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const versionInclude = {
  fields: { orderBy: [{ sortOrder: 'asc' as const }, { code: 'asc' as const }] },
  matrix: { select: { id: true, code: true, name: true, documentType: true, status: true } },
  _count: { select: { contracts: true, annexes: true, values: true } },
};

type VersionWithCount = { _count: { contracts: number; annexes: number; values: number } };

function inUse(v: VersionWithCount): boolean {
  return v._count.contracts + v._count.annexes + v._count.values > 0;
}

function reasonValidity(r: { isActive: boolean; effectiveFrom: Date; effectiveTo: Date | null }, today = toDay(todayDay())) {
  if (!r.isActive) return 'INACTIVO';
  if (r.effectiveFrom.getTime() > today.getTime()) return 'FUTURO';
  if (r.effectiveTo && r.effectiveTo.getTime() < today.getTime()) return 'FINALIZADO';
  return 'VIGENTE';
}

/**
 * Administración del motor (UTILIDADES → Crear Motivos de Eventos).
 * Una versión ya utilizada por acuerdos no cambia de significado: solo puede
 * cerrarse su vigencia (sin dejar fuera acuerdos existentes) y los cambios se
 * hacen creando una versión nueva.
 */
@Injectable()
export class EventReasonConfigService {
  constructor(private prisma: PrismaService) {}

  registry() {
    return {
      dataTypes: FIELD_DATA_TYPES,
      dataSources: Object.fromEntries(Object.entries(DATA_SOURCES).map(([k, v]) => [k, { label: v.label, kind: v.kind }])),
      imputationTargets: Object.fromEntries(
        Object.entries(IMPUTATION_TARGETS).map(([k, v]) => [k, { label: v.label, dataTypes: v.dataTypes, dataSource: v.dataSource ?? null }]),
      ),
      scopes: SCOPES_LABELS_COMPAT,
      managementModes: MANAGEMENT_LABELS,
      specialModules: SPECIAL_MODULES,
    };
  }

  async list(eventTypeId?: string) {
    const reasons = await this.prisma.eventReason.findMany({
      where: eventTypeId ? { eventTypeId } : undefined,
      include: { eventType: true, _count: { select: { versions: true } } },
      orderBy: [{ eventType: { name: 'asc' } }, { name: 'asc' }],
    });
    return reasons.map((r) => ({ ...r, validity: reasonValidity(r) }));
  }

  async findOne(id: string) {
    const reason = await this.prisma.eventReason.findUnique({
      where: { id },
      include: { eventType: true, versions: { include: versionInclude, orderBy: { versionNumber: 'desc' } } },
    });
    if (!reason) throw new NotFoundException('Motivo de evento no encontrado');
    return {
      ...reason,
      validity: reasonValidity(reason),
      versions: reason.versions.map((v) => ({ ...v, inUse: inUse(v) })),
    };
  }

  /** "Vigente al": motivo y versión/configuración que correspondían a una fecha. */
  async definitionAt(id: string, at: string) {
    const day = toDay(at);
    const reason = await this.findOne(id);
    return {
      at: formatDay(day),
      reasonValid: reason.isActive && isEffectiveOn(reason, day),
      version: reason.versions.find((v) => isEffectiveOn(v, day)) ?? null,
    };
  }

  async create(dto: CreateEventReasonConfigDto, actor: string) {
    const data = this.reasonData(dto);
    const type = await this.prisma.eventType.findUnique({ where: { id: dto.eventTypeId } });
    if (!type) throw new BadRequestException('Tipo/categoría de evento inexistente');
    try {
      return await this.prisma.eventReason.create({ data: { ...data, code: dto.code.trim().toUpperCase(), createdBy: actor, updatedBy: actor } });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  async update(id: string, dto: UpdateEventReasonConfigDto, actor: string) {
    const current = await this.findOne(id);
    const merged = {
      effectiveFrom: dto.effectiveFrom ?? current.effectiveFrom.toISOString(),
      effectiveTo: dto.effectiveTo === undefined ? (current.effectiveTo?.toISOString() ?? null) : dto.effectiveTo,
      scope: dto.scope ?? current.scope,
      managementMode: dto.managementMode ?? current.managementMode,
      managingModule: dto.managingModule === undefined ? current.managingModule : dto.managingModule,
    };
    const data = this.reasonData({ ...dto, ...merged });
    // La vigencia del motivo no puede dejar fuera acuerdos ya registrados con él.
    const usage = await this.reasonUsageRange(id);
    if (usage.first && data.effectiveFrom.getTime() > usage.first.getTime()) {
      throw new ConflictException(`El motivo ya se utilizó desde el ${formatDay(usage.first)}; su vigencia no puede comenzar después`);
    }
    if (usage.last && data.effectiveTo && data.effectiveTo.getTime() < usage.last.getTime()) {
      throw new ConflictException(`El motivo se utilizó hasta el ${formatDay(usage.last)}; su vigencia no puede terminar antes`);
    }
    try {
      return await this.prisma.eventReason.update({ where: { id }, data: { ...data, updatedBy: actor } });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  private reasonData(dto: Partial<CreateEventReasonConfigDto>) {
    const effectiveFrom = toDay(dto.effectiveFrom as string);
    const effectiveTo = dto.effectiveTo ? toDay(dto.effectiveTo) : null;
    assertValidRange(effectiveFrom, effectiveTo);
    const special = dto.managementMode === 'SPECIAL_MODULE' || dto.scope === 'SPECIAL_MODULE';
    if (special && (!dto.managingModule || !SPECIAL_MODULES[dto.managingModule])) {
      throw new BadRequestException(`Indique un módulo especializado registrado (${Object.keys(SPECIAL_MODULES).join(', ')})`);
    }
    if (!special && dto.managingModule) throw new BadRequestException('Solo los motivos de módulo especializado indican módulo dueño');
    const { code: _code, ...rest } = dto as CreateEventReasonConfigDto;
    return { ...rest, effectiveFrom, effectiveTo, managingModule: special ? dto.managingModule : null };
  }

  /** Primera y última fecha efectiva de acuerdos/movimientos que usan el motivo. */
  private async reasonUsageRange(eventReasonId: string) {
    const [contracts, annexes, events] = await Promise.all([
      this.prisma.contract.aggregate({ where: { eventReasonId }, _min: { startDate: true }, _max: { startDate: true } }),
      this.prisma.contractAnnex.aggregate({ where: { eventReasonId }, _min: { effectiveFrom: true }, _max: { effectiveFrom: true } }),
      this.prisma.employeeEvent.aggregate({ where: { eventReasonId }, _min: { effectiveDate: true }, _max: { effectiveDate: true } }),
    ]);
    const dates = (xs: Array<Date | null>) => xs.filter((d): d is Date => !!d).map((d) => toDay(d));
    const mins = dates([contracts._min.startDate, annexes._min.effectiveFrom, events._min.effectiveDate]);
    const maxs = dates([contracts._max.startDate, annexes._max.effectiveFrom, events._max.effectiveDate]);
    return {
      first: mins.length ? new Date(Math.min(...mins.map((d) => d.getTime()))) : null,
      last: maxs.length ? new Date(Math.max(...maxs.map((d) => d.getTime()))) : null,
    };
  }

  /** Última fecha efectiva de un acuerdo creado con la versión. */
  private async versionLastUse(versionId: string): Promise<Date | null> {
    const [c, a] = await Promise.all([
      this.prisma.contract.aggregate({ where: { eventReasonVersionId: versionId }, _max: { startDate: true } }),
      this.prisma.contractAnnex.aggregate({ where: { eventReasonVersionId: versionId }, _max: { effectiveFrom: true } }),
    ]);
    const ds = [c._max.startDate, a._max.effectiveFrom].filter((d): d is Date => !!d).map((d) => toDay(d).getTime());
    return ds.length ? new Date(Math.max(...ds)) : null;
  }

  // ---------------------------------------------------------------- versiones

  async createVersion(reasonId: string, dto: CreateEventReasonVersionDto, actor: string) {
    const reason = await this.findOne(reasonId);
    const period = { effectiveFrom: toDay(dto.effectiveFrom), effectiveTo: dto.effectiveTo ? toDay(dto.effectiveTo) : null };
    this.assertWithinReason(reason, period.effectiveFrom);
    if (dto.matrixId) await this.assertMatrix(dto.matrixId, reason.scope);

    const { close } = planEffectiveChange(reason.versions, period, { allowCloseOpen: true, label: 'versión' });
    if (close) {
      const lastUse = await this.versionLastUse(close.id);
      if (lastUse && lastUse.getTime() > close.effectiveTo.getTime()) {
        throw new ConflictException(
          `La versión vigente tiene acuerdos hasta el ${formatDay(lastUse)}; la nueva versión debe comenzar después de esa fecha`,
        );
      }
    }
    const source = dto.copyFromVersionId ? reason.versions.find((v) => v.id === dto.copyFromVersionId) : undefined;
    if (dto.copyFromVersionId && !source) throw new BadRequestException('La versión a copiar no pertenece a este motivo');
    const versionNumber = Math.max(0, ...reason.versions.map((v) => v.versionNumber)) + 1;

    return this.prisma.$transaction(async (tx) => {
      // Se cierra la anterior (no se reescribe) y se crea la nueva versión.
      if (close) await tx.eventReasonVersion.update({ where: { id: close.id }, data: { effectiveTo: close.effectiveTo, updatedBy: actor } });
      return tx.eventReasonVersion.create({
        data: {
          eventReasonId: reasonId,
          versionNumber,
          ...period,
          matrixId: dto.matrixId ?? source?.matrixId ?? null,
          notes: dto.notes,
          createdBy: actor,
          updatedBy: actor,
          fields: source
            ? {
                create: source.fields.map(({ id: _id, versionId: _v, ...f }) => f),
              }
            : undefined,
        },
        include: versionInclude,
      });
    });
  }

  async updateVersion(versionId: string, dto: UpdateEventReasonVersionDto, actor: string) {
    const version = await this.findVersion(versionId);
    const reason = await this.findOne(version.eventReasonId);
    const used = inUse(version);
    if (used && (dto.effectiveFrom !== undefined || dto.matrixId !== undefined)) {
      throw new ConflictException('La versión ya fue utilizada: su inicio y su matriz no se modifican. Cree una nueva versión.');
    }
    const period = {
      effectiveFrom: dto.effectiveFrom ? toDay(dto.effectiveFrom) : version.effectiveFrom,
      effectiveTo: dto.effectiveTo === undefined ? version.effectiveTo : dto.effectiveTo ? toDay(dto.effectiveTo) : null,
    };
    this.assertWithinReason(reason, period.effectiveFrom);
    planEffectiveChange(reason.versions, { id: versionId, ...period }, { allowCloseOpen: false, label: 'versión' });
    if (used && period.effectiveTo) {
      const lastUse = await this.versionLastUse(versionId);
      if (lastUse && lastUse.getTime() > period.effectiveTo.getTime()) {
        throw new ConflictException(`La versión tiene acuerdos hasta el ${formatDay(lastUse)}; no puede cerrarse antes`);
      }
    }
    if (dto.matrixId) await this.assertMatrix(dto.matrixId, reason.scope);
    return this.prisma.eventReasonVersion.update({
      where: { id: versionId },
      data: { ...period, ...(dto.matrixId !== undefined ? { matrixId: dto.matrixId } : {}), notes: dto.notes, updatedBy: actor },
      include: versionInclude,
    });
  }

  /** Reemplaza la configuración de campos de una versión NO utilizada. */
  async replaceFields(versionId: string, fields: EventReasonFieldDto[], actor: string) {
    const version = await this.findVersion(versionId);
    if (inUse(version)) {
      throw new ConflictException('La versión ya fue utilizada por acuerdos: su configuración no se modifica. Cree una nueva versión.');
    }
    const normalized = fields.map((f) => ({ ...f, code: f.code.trim().toUpperCase(), label: f.label.trim() }));
    const errors = validateFieldConfigs(normalized);
    if (errors.length) throw new BadRequestException(errors.join('; '));
    return this.prisma.$transaction(async (tx) => {
      await tx.eventReasonField.deleteMany({ where: { versionId } });
      await tx.eventReasonField.createMany({
        data: normalized.map((f) => ({
          ...f,
          versionId,
          documentVariable: documentVariableFor(f.code),
          dataSource: f.dataSource || null,
          imputationTarget: f.impactsContract ? f.imputationTarget || null : null,
          helpText: f.helpText || null,
        })),
      });
      await tx.eventReasonVersion.update({ where: { id: versionId }, data: { updatedBy: actor } });
      return tx.eventReasonVersion.findUnique({ where: { id: versionId }, include: versionInclude });
    });
  }

  async removeVersion(versionId: string) {
    const version = await this.findVersion(versionId);
    if (inUse(version)) throw new ConflictException('La versión ya fue utilizada: se conserva como historia');
    await this.prisma.eventReasonVersion.delete({ where: { id: versionId } });
    return { deleted: true };
  }

  private async findVersion(versionId: string) {
    const version = await this.prisma.eventReasonVersion.findUnique({ where: { id: versionId }, include: versionInclude });
    if (!version) throw new NotFoundException('Versión no encontrada');
    return version;
  }

  private assertWithinReason(reason: { effectiveFrom: Date; effectiveTo: Date | null }, from: Date) {
    if (!isEffectiveOn(reason, from)) {
      throw new BadRequestException(
        `La versión debe comenzar dentro de la vigencia del motivo (${formatDay(reason.effectiveFrom)} → ${formatDay(reason.effectiveTo)})`,
      );
    }
  }

  /** Matriz compatible con el ámbito del motivo y activa al asociarla. */
  private async assertMatrix(matrixId: string, scope: string) {
    const matrix = await this.prisma.contractMatrix.findUnique({ where: { id: matrixId } });
    if (!matrix) throw new BadRequestException('Matriz inexistente');
    const allowed = scope === 'CONTRACT' ? ['CONTRATO'] : scope === 'ANNEX' ? ['ANEXO'] : ['CONTRATO', 'ANEXO'];
    if (!allowed.includes(matrix.documentType)) {
      throw new BadRequestException(`La matriz ${matrix.code} (${matrix.documentType}) no es compatible con el ámbito del motivo`);
    }
    if (matrix.status !== 'ACTIVE') throw new BadRequestException(`La matriz ${matrix.code} no está activa`);
  }
}

export const _internal = { DAY_MS };
