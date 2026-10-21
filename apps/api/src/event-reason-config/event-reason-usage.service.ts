import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { formatDay, isEffectiveOn, toDay } from '../common/effective-dating/effective-dating.js';
import { specialModuleLabel } from '../common/special-modules.js';
import { validateSubmittedValues, type FieldConfig, type RawInput } from './field-rules.js';
import { DATA_SOURCES, IMPUTATION_TARGETS, type FieldDataType, type StateValue } from './registry.js';

export type ConsumerScope = 'CONTRACT' | 'ANNEX';

const DAY_MS = 24 * 60 * 60 * 1000;
const SCOPES_FOR: Record<ConsumerScope, string[]> = {
  CONTRACT: ['CONTRACT', 'CONTRACT_AND_ANNEX'],
  ANNEX: ['ANNEX', 'CONTRACT_AND_ANNEX'],
};
const DOCUMENT_TYPE_FOR: Record<ConsumerScope, string> = { CONTRACT: 'CONTRATO', ANNEX: 'ANEXO' };

const versionInclude = {
  fields: { orderBy: [{ sortOrder: 'asc' as const }, { code: 'asc' as const }] },
  matrix: { select: { id: true, code: true, name: true, documentType: true, status: true } },
};

type Tx = Prisma.TransactionClient | PrismaService;

export interface ResolvedDefinition {
  reason: { id: string; code: string; name: string; eventType: { code: string; name: string } };
  version: {
    id: string;
    versionNumber: number;
    effectiveFrom: Date;
    effectiveTo: Date | null;
    matrixId: string | null;
    matrix: { id: string; code: string; name: string; documentType: string; status: string } | null;
    fields: Array<FieldConfig & { id: string; documentVariable: string }>;
  } | null;
}

/**
 * Consumo del motor configurable (Contratos y Anexos). Toda resolución parte
 * de la FECHA EFECTIVA DEL ACUERDO, nunca de la fecha de registro:
 * fecha → motivo vigente → versión vigente → campos → imputación → matriz.
 */
/** Cambios de eventos de colaborador que imputan un atributo contractual con vigencia (B4). */
const EVENT_FIELD_TARGETS: Record<string, string> = { BASE_SALARY: 'CONTRACT_BASE_SALARY', WEEKLY_HOURS: 'CONTRACT_WEEKLY_HOURS' };
const EVENT_FIELD_LABEL: Record<string, (v: string | null) => string | null> = {
  BASE_SALARY: (v) => (v == null ? null : `${Number(v).toLocaleString('es-CL')}`),
  WEEKLY_HOURS: (v) => (v == null ? null : `${v} hrs`),
};

@Injectable()
export class EventReasonUsageService {
  constructor(private prisma: PrismaService) {}

  /** Motivos utilizables en un ámbito a una fecha efectiva. */
  async available(scope: ConsumerScope, at: string) {
    const day = toDay(at);
    const reasons = await this.prisma.eventReason.findMany({
      where: {
        isActive: true,
        managementMode: 'GENERAL',
        scope: { in: SCOPES_FOR[scope] as never },
        effectiveFrom: { lte: day },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }],
      },
      include: { eventType: true, versions: { select: { effectiveFrom: true, effectiveTo: true } } },
      orderBy: [{ eventType: { name: 'asc' } }, { name: 'asc' }],
    });
    // Un motivo con versiones solo es utilizable si alguna cubre la fecha.
    return reasons
      .filter((r) => r.versions.length === 0 || r.versions.some((v) => isEffectiveOn(v, day)))
      .map(({ versions, ...r }) => ({ ...r, hasConfiguration: versions.length > 0 }));
  }

  /**
   * Resuelve y VALIDA la definición aplicable: motivo existente, activo,
   * vigente a la fecha, ámbito compatible, gestionable aquí y con versión
   * vigente (si el motivo tiene configuración).
   */
  async resolve(reasonId: string, scope: ConsumerScope, at: Date | string, tx: Tx = this.prisma): Promise<ResolvedDefinition> {
    const day = toDay(at);
    const reason = await tx.eventReason.findUnique({ where: { id: reasonId }, include: { eventType: true } });
    if (!reason) throw new BadRequestException('Motivo de evento inexistente');
    if (!reason.isActive) throw new BadRequestException(`El motivo ${reason.name} está inactivo`);
    if (!isEffectiveOn(reason, day)) {
      throw new BadRequestException(`El motivo ${reason.name} no está vigente al ${formatDay(day)}`);
    }
    if (reason.managementMode === 'SPECIAL_MODULE' || reason.scope === 'SPECIAL_MODULE') {
      throw new ForbiddenException(`El motivo ${reason.name} es administrado por ${specialModuleLabel(reason.managingModule)}`);
    }
    if (reason.managementMode === 'READ_ONLY') throw new ForbiddenException(`El motivo ${reason.name} es de solo lectura`);
    if (!SCOPES_FOR[scope].includes(reason.scope)) {
      throw new BadRequestException(`El motivo ${reason.name} no está habilitado para ${scope === 'CONTRACT' ? 'Contratos' : 'Anexos'}`);
    }

    const versions = await tx.eventReasonVersion.findMany({ where: { eventReasonId: reasonId }, include: versionInclude });
    const version = versions.find((v) => isEffectiveOn(v, day)) ?? null;
    if (versions.length > 0 && !version) {
      throw new BadRequestException(`El motivo ${reason.name} no tiene una configuración vigente al ${formatDay(day)}`);
    }
    return {
      reason: { id: reason.id, code: reason.code, name: reason.name, eventType: { code: reason.eventType.code, name: reason.eventType.name } },
      version: version && {
        ...version,
        fields: version.fields.map((f) => ({ ...f, dataType: f.dataType as FieldDataType })),
      },
    };
  }

  /** Definición + metadata del formulario dinámico, con valores anteriores cuando el sistema los conoce. */
  async formDefinition(reasonId: string, scope: ConsumerScope, at: string, contractId?: string) {
    const definition = await this.resolve(reasonId, scope, at);
    const previous = contractId ? await this.previousValues(definition, contractId, toDay(at)) : {};
    return {
      ...definition,
      fields: (definition.version?.fields ?? [])
        .filter((f) => f.visible)
        .map((f) => ({ ...f, previous: previous[f.code] ?? null })),
    };
  }

  /** Matriz de la versión aplicable al consumidor, si es compatible y está activa. */
  matrixFor(definition: ResolvedDefinition, scope: ConsumerScope) {
    const matrix = definition.version?.matrix;
    return matrix && matrix.documentType === DOCUMENT_TYPE_FOR[scope] && matrix.status === 'ACTIVE' ? matrix : null;
  }

  /**
   * Valida los valores capturados (tipos, obligatoriedad, solo lectura,
   * referencias contra su fuente controlada) y arma las filas estructuradas.
   */
  async buildValueRows(
    definition: ResolvedDefinition,
    submitted: Record<string, RawInput> | undefined,
    ctx: { contractId?: string; effectiveFrom: Date; effectiveTo: Date | null; actor: string },
  ) {
    const fields = definition.version?.fields ?? [];
    if (!definition.version) {
      if (submitted && Object.keys(submitted).length) throw new BadRequestException('Este motivo no tiene campos configurados');
      return [];
    }
    const { errors, values } = validateSubmittedValues(fields, submitted ?? {});
    const labels = new Map<string, string | null>();
    for (const field of fields) {
      const v = values.get(field.code);
      if (!v?.referenceId || !field.dataSource) continue;
      const option = await DATA_SOURCES[field.dataSource]?.find(this.prisma, v.referenceId);
      if (!option) errors.push(`${field.label}: el registro seleccionado no existe`);
      else if (!option.active) errors.push(`${field.label}: ${option.label} no está activo`);
      else labels.set(field.code, option.label);
    }
    if (errors.length) throw new BadRequestException(errors.join('; '));

    const previous = ctx.contractId ? await this.previousValues(definition, ctx.contractId, ctx.effectiveFrom) : {};
    return fields
      .filter((f) => values.get(f.code)?.value != null || (f.showPrevious && previous[f.code]))
      .map((f) => {
        const v = values.get(f.code);
        const prev = f.showPrevious ? previous[f.code] : undefined;
        return {
          versionId: definition.version!.id,
          fieldId: f.id,
          fieldCode: f.code,
          dataType: f.dataType,
          documentVariable: f.documentVariable,
          imputationTarget: f.impactsContract ? (f.imputationTarget ?? null) : null,
          previousValue: prev?.value ?? null,
          previousReferenceId: prev?.referenceId ?? null,
          previousLabel: prev?.label ?? null,
          newValue: v?.value ?? null,
          newReferenceId: v?.referenceId ?? null,
          newLabel: labels.get(f.code) ?? v?.value ?? null,
          effectiveFrom: ctx.effectiveFrom,
          effectiveTo: ctx.effectiveTo,
          createdBy: ctx.actor,
        };
      });
  }

  /** Valor anterior = estado contractual efectivo el día previo a la fecha del acuerdo. */
  private async previousValues(definition: ResolvedDefinition, contractId: string, day: Date) {
    const fields = (definition.version?.fields ?? []).filter((f) => f.showPrevious && f.imputationTarget);
    if (!fields.length) return {} as Record<string, StateValue>;
    const state = await this.effectiveContractState(contractId, new Date(day.getTime() - DAY_MS));
    return Object.fromEntries(fields.map((f) => [f.code, state[f.imputationTarget as string]])) as Record<string, StateValue>;
  }

  /**
   * Estado contractual efectivo a una fecha: atributo base del Contrato
   * sobrescrito por el último valor imputado por un Anexo ACTIVO cuya vigencia
   * cubre la fecha, o por un evento APLICADO del colaborador sobre ese contrato
   * (B4: sueldo base y jornada rigen desde la fecha del evento). A igual fecha
   * prevalece el registrado después. No reescribe el Contrato.
   */
  async effectiveContractState(contractId: string, at: Date | string) {
    const day = toDay(at);
    const contract = await this.prisma.contract.findUnique({ where: { id: contractId }, include: { costCenter: true, position: true } });
    if (!contract) throw new NotFoundException('Contrato no encontrado');
    const imputed = await this.prisma.agreementEventValue.findMany({
      where: {
        imputationTarget: { not: null },
        contractAnnex: { contractId, status: 'ACTIVE' },
        effectiveFrom: { lte: day },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }],
      },
      orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
    });
    const eventChanges = await this.prisma.employeeEventChange.findMany({
      where: {
        fieldCode: { in: Object.keys(EVENT_FIELD_TARGETS) },
        employeeEvent: { contractId, status: 'APPLIED', effectiveDate: { lte: day } },
      },
      include: { employeeEvent: { select: { id: true, effectiveDate: true, createdAt: true } } },
    });
    const candidates = [
      ...imputed.map((v) => ({ target: v.imputationTarget, value: v.newValue, referenceId: v.newReferenceId, label: v.newLabel, source: 'ANEXO', annexId: v.contractAnnexId, since: v.effectiveFrom, at: v.createdAt })),
      ...eventChanges.map((c) => ({
        target: EVENT_FIELD_TARGETS[c.fieldCode], value: c.newValue, referenceId: null, label: EVENT_FIELD_LABEL[c.fieldCode](c.newValue),
        source: 'EVENTO', annexId: null, since: c.employeeEvent.effectiveDate, at: c.employeeEvent.createdAt,
      })),
    ].sort((a, b) => b.since.getTime() - a.since.getTime() || b.at.getTime() - a.at.getTime());
    const state: Record<string, StateValue & { source: string; annexId?: string | null; since?: Date }> = {};
    for (const [key, target] of Object.entries(IMPUTATION_TARGETS)) {
      const hit = candidates.find((v) => v.target === key);
      state[key] = hit
        ? { value: hit.value, referenceId: hit.referenceId, label: hit.label, source: hit.source, annexId: hit.annexId, since: hit.since }
        : { ...target.readFromContract(contract), source: 'CONTRATO' };
    }
    return state;
  }

  /** Variables documentales del acuerdo: event.<variable> y event.<variable>_previous. */
  documentTokens(
    reason: { code: string; name: string } | null | undefined,
    effectiveFrom: Date,
    values: Array<{ documentVariable: string; newLabel: string | null; newValue: string | null; previousLabel: string | null; previousValue: string | null }>,
  ): Record<string, unknown> {
    const tokens: Record<string, unknown> = {
      'event.effective_date': formatDay(effectiveFrom),
    };
    if (reason) {
      tokens['event.reason'] = reason.name;
      tokens['event.reason_code'] = reason.code;
    }
    for (const v of values) {
      tokens[`event.${v.documentVariable}`] = v.newLabel ?? v.newValue ?? undefined;
      tokens[`event.${v.documentVariable}_previous`] = v.previousLabel ?? v.previousValue ?? undefined;
    }
    return tokens;
  }

  async sourceOptions(key: string) {
    const source = DATA_SOURCES[key];
    if (!source) throw new NotFoundException('Fuente de datos no registrada');
    return (await source.list(this.prisma)).filter((o) => o.active);
  }
}
