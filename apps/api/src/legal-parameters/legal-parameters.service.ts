import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';
import { toDay } from '../common/effective-dating/effective-dating.js';
import { todayDay } from '../contracts/agreement-validity.js';
import { CATEGORY_LABELS, getDefinition, LEGAL_PARAMETER_CATALOG, scopeKeyFor, type LegalParameterDefinition } from './catalog.js';
import { dayKey, FAILURE_MESSAGES, LegalParameterRuleError, normalizeValidity, parseNumericValue, selectApproved, validateTaxBrackets } from './rules.js';
import {
  CreateDailySeriesDto,
  CreateLegalParameterVersionDto,
  LegalParameterSourceDto,
  SetTaxBracketsDto,
  UpdateLegalParameterDraftDto,
} from './dto/legal-parameter.dto.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const include = { taxBrackets: { orderBy: { fromUtm: 'asc' as const } } };
type Tx = Prisma.TransactionClient;

function sourceData(dto: LegalParameterSourceDto) {
  return {
    legalReference: dto.legalReference,
    articleNumber: dto.articleNumber,
    sourceName: dto.sourceName,
    sourceUrl: dto.sourceUrl,
    sourceDocument: dto.sourceDocument,
    sourcePublishedAt: dto.sourcePublishedAt ? toDay(dto.sourcePublishedAt) : undefined,
    verificationNotes: dto.verificationNotes,
  };
}

/** Traduce errores de reglas a 400 y errores de base a HTTP. */
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof LegalParameterRuleError) throw new BadRequestException(err.message);
    rethrowAsHttpError(err);
  }
}

/**
 * Mantenedor de parámetros legales (D11): registro de versiones en borrador,
 * aprobación con fuente oficial, anulación y bloqueo por uso definitivo.
 * Una versión aprobada nunca se edita: se registra y aprueba una nueva.
 */
@Injectable()
export class LegalParametersService {
  constructor(private prisma: PrismaService) {}

  private definition(code: string): LegalParameterDefinition {
    const def = getDefinition(code);
    if (!def) throw new BadRequestException(`El parámetro ${code} no existe en el catálogo de parámetros legales`);
    return def;
  }

  private async assertScope(def: LegalParameterDefinition, scopeRef?: string) {
    if (def.scope === 'GLOBAL') {
      if (scopeRef) throw new BadRequestException(`${def.code} es un parámetro global: no admite ámbito`);
      return;
    }
    if (!scopeRef) throw new BadRequestException(`${def.code} requiere indicar ${def.scope === 'AFP' ? 'la AFP' : 'la entidad empleadora'}`);
    const exists =
      def.scope === 'AFP'
        ? await this.prisma.afpEntity.findUnique({ where: { id: scopeRef } })
        : await this.prisma.legalEntity.findUnique({ where: { id: scopeRef } });
    if (!exists) throw new BadRequestException(`${def.scope === 'AFP' ? 'AFP' : 'Entidad empleadora'} inexistente`);
  }

  private async nextVersion(tx: Tx, code: string, scopeKey: string) {
    const last = await tx.legalParameter.findFirst({ where: { parameterCode: code, scopeKey }, orderBy: { version: 'desc' }, select: { version: true } });
    return (last?.version ?? 0) + 1;
  }

  async catalog(asOf?: string) {
    // Sin fecha: hoy en Chile (zona horaria de operación).
    const on = toDay(asOf ?? todayDay());
    const [versions, afps, entities] = await Promise.all([
      this.prisma.legalParameter.findMany({ orderBy: { version: 'asc' } }),
      this.prisma.afpEntity.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.legalEntity.findMany({ orderBy: { name: 'asc' } }),
    ]);
    const scopes = (def: LegalParameterDefinition) =>
      def.scope === 'AFP'
        ? afps.map((a) => ({ scopeRef: a.id, label: a.name }))
        : def.scope === 'LEGAL_ENTITY'
          ? entities.map((e) => ({ scopeRef: e.id, label: e.name }))
          : [{ scopeRef: null as string | null, label: 'General' }];
    return {
      asOf: dayKey(on),
      categories: CATEGORY_LABELS,
      parameters: LEGAL_PARAMETER_CATALOG.map((def) => {
        const own = versions.filter((v) => v.parameterCode === def.code);
        return {
          ...def,
          drafts: own.filter((v) => v.status === 'DRAFT' && !v.isExample).length,
          examples: own.filter((v) => v.isExample).length,
          scopes: scopes(def).map((s) => {
            const result = selectApproved(own.filter((v) => v.scopeKey === scopeKeyFor(def, s.scopeRef)), on, def.periodicity);
            return {
              ...s,
              current: 'version' in result
                ? { id: result.version.id, version: result.version.version, numericValue: result.version.numericValue, effectiveFrom: result.version.effectiveFrom, effectiveTo: result.version.effectiveTo, sourceName: result.version.sourceName, lockedAt: result.version.lockedAt }
                : null,
              failure: 'failure' in result ? result.failure : null,
              failureMessage: 'failure' in result ? FAILURE_MESSAGES[result.failure] : null,
            };
          }),
        };
      }),
    };
  }

  findAll(filters: { code?: string; scopeKey?: string; status?: string }) {
    return this.prisma.legalParameter.findMany({
      where: {
        parameterCode: filters.code || undefined,
        scopeKey: filters.scopeKey || undefined,
        status: (filters.status as 'DRAFT' | 'APPROVED' | 'ANNULLED' | undefined) || undefined,
      },
      include,
      orderBy: [{ parameterCode: 'asc' }, { scopeKey: 'asc' }, { effectiveFrom: 'desc' }, { version: 'desc' }],
    });
  }

  async findOne(id: string) {
    const row = await this.prisma.legalParameter.findUnique({ where: { id }, include });
    if (!row) throw new NotFoundException('Versión de parámetro no encontrada');
    return row;
  }

  async createVersion(dto: CreateLegalParameterVersionDto, user: string) {
    const def = this.definition(dto.parameterCode);
    await this.assertScope(def, dto.scopeRef);
    if (def.valueType === 'NUMBER' && dto.numericValue === undefined) throw new BadRequestException(`Debe informar el valor de ${def.code}`);
    if (def.valueType === 'TABLE' && dto.numericValue !== undefined) throw new BadRequestException(`${def.code} se registra como tramos, no como valor único`);
    return guarded(async () => {
      const validity = normalizeValidity(def, toDay(dto.effectiveFrom), dto.effectiveTo ? toDay(dto.effectiveTo) : null);
      const numericValue = def.valueType === 'NUMBER' ? parseNumericValue(def, dto.numericValue!) : null;
      const scopeKey = scopeKeyFor(def, dto.scopeRef);
      return this.prisma.$transaction(async (tx) =>
        tx.legalParameter.create({
          data: {
            parameterCode: def.code, parameterName: def.name, category: def.category, unit: def.unit, periodicity: def.periodicity,
            scopeKey, version: await this.nextVersion(tx, def.code, scopeKey), numericValue,
            effectiveFrom: validity.from, effectiveTo: validity.to, isExample: dto.isExample ?? false,
            status: 'DRAFT', createdBy: user, ...sourceData(dto),
          },
          include,
        }),
      );
    });
  }

  async createDailySeries(dto: CreateDailySeriesDto, user: string) {
    const def = this.definition(dto.parameterCode);
    if (def.periodicity !== 'DAILY') throw new BadRequestException(`${def.code} no es un parámetro diario`);
    const days = dto.values.map((v) => v.date.slice(0, 10));
    if (new Set(days).size !== days.length) throw new BadRequestException('La serie contiene fechas repetidas');
    return guarded(() =>
      this.prisma.$transaction(async (tx) => {
        let version = await this.nextVersion(tx, def.code, 'GLOBAL');
        const created = [];
        for (const item of dto.values) {
          const from = toDay(item.date);
          created.push(
            await tx.legalParameter.create({
              data: {
                parameterCode: def.code, parameterName: def.name, category: def.category, unit: def.unit, periodicity: def.periodicity,
                scopeKey: 'GLOBAL', version: version++, numericValue: parseNumericValue(def, item.value),
                effectiveFrom: from, effectiveTo: from, status: 'DRAFT', createdBy: user, ...sourceData(dto),
              },
            }),
          );
        }
        return { created: created.length, ids: created.map((c) => c.id) };
      }),
    );
  }

  async updateDraft(id: string, dto: UpdateLegalParameterDraftDto, user: string) {
    const row = await this.findOne(id);
    if (row.status !== 'DRAFT') throw new ConflictException('Solo una versión en borrador puede modificarse; registre una nueva versión');
    const def = this.definition(row.parameterCode);
    return guarded(async () => {
      const validity = normalizeValidity(
        def,
        dto.effectiveFrom ? toDay(dto.effectiveFrom) : row.effectiveFrom,
        dto.effectiveTo === undefined ? row.effectiveTo : dto.effectiveTo === null ? null : toDay(dto.effectiveTo),
      );
      return this.prisma.legalParameter.update({
        where: { id },
        data: {
          ...sourceData(dto),
          numericValue: dto.numericValue !== undefined ? parseNumericValue(def, dto.numericValue) : undefined,
          effectiveFrom: validity.from, effectiveTo: validity.to, isExample: dto.isExample, updatedBy: user,
        },
        include,
      });
    });
  }

  async setTaxBrackets(id: string, dto: SetTaxBracketsDto, user: string) {
    const row = await this.findOne(id);
    const def = this.definition(row.parameterCode);
    if (def.valueType !== 'TABLE') throw new BadRequestException(`${def.code} no es una tabla`);
    if (row.status !== 'DRAFT') throw new ConflictException('Los tramos de una tabla aprobada o anulada no pueden modificarse; registre una nueva versión');
    return guarded(async () => {
      const brackets = validateTaxBrackets(dto.brackets.map((b) => ({ ...b, toUtm: b.toUtm ?? null })));
      return this.prisma.$transaction(async (tx) => {
        await tx.taxBracket.deleteMany({ where: { legalParameterId: id } });
        await tx.taxBracket.createMany({ data: brackets.map((b) => ({ ...b, legalParameterId: id, validFrom: row.effectiveFrom })) });
        return tx.legalParameter.update({ where: { id }, data: { updatedBy: user }, include });
      });
    });
  }

  /**
   * Aprueba una versión borrador. Exige fuente oficial y valor válido. Si existe
   * una versión aprobada anterior con vigencia abierta (o que termina después del
   * inicio de la nueva), se cierra el día anterior: así se "actualiza" un valor sin
   * editar lo aprobado. Cualquier otro traslape se rechaza.
   */
  async approve(id: string, user: string, tx?: Tx) {
    const run = async (db: Tx) => {
      const row = await db.legalParameter.findUnique({ where: { id }, include });
      if (!row) throw new NotFoundException('Versión de parámetro no encontrada');
      if (row.status !== 'DRAFT') throw new ConflictException(`La versión ${row.parameterCode} v${row.version} no está en borrador`);
      if (row.isExample) throw new BadRequestException('Un valor marcado como ejemplo no puede aprobarse');
      const def = this.definition(row.parameterCode);
      if (!row.sourceName || (!row.sourceUrl && !row.sourceDocument)) {
        throw new BadRequestException(`Para aprobar ${row.parameterCode} registre la fuente oficial (nombre y URL o documento)`);
      }
      if (def.valueType === 'NUMBER') {
        if (row.numericValue === null) throw new BadRequestException(`${row.parameterCode} no tiene valor`);
        parseNumericValue(def, row.numericValue.toString());
      } else {
        validateTaxBrackets(row.taxBrackets.map((b) => ({ fromUtm: b.fromUtm.toString(), toUtm: b.toUtm?.toString() ?? null, factor: b.factor.toString(), deductionUtm: b.deductionUtm.toString() })));
      }
      const overlapping = await db.legalParameter.findMany({
        where: {
          id: { not: id }, parameterCode: row.parameterCode, scopeKey: row.scopeKey, laborRegimeId: row.laborRegimeId, status: 'APPROVED',
          effectiveFrom: row.effectiveTo ? { lte: row.effectiveTo } : undefined,
          OR: [{ effectiveTo: null }, { effectiveTo: { gte: row.effectiveFrom } }],
        },
      });
      for (const prev of overlapping) {
        const closable =
          def.periodicity === 'RANGE' &&
          dayKey(prev.effectiveFrom) < dayKey(row.effectiveFrom) &&
          (row.effectiveTo === null || (prev.effectiveTo !== null && dayKey(prev.effectiveTo) <= dayKey(row.effectiveTo)));
        if (!closable) {
          throw new ConflictException(
            `La vigencia se traslapa con la versión aprobada v${prev.version} (${dayKey(prev.effectiveFrom)} → ${prev.effectiveTo ? dayKey(prev.effectiveTo) : 'abierta'})`,
          );
        }
        await db.legalParameter.update({ where: { id: prev.id }, data: { effectiveTo: new Date(row.effectiveFrom.getTime() - DAY_MS), updatedBy: user } });
      }
      return db.legalParameter.update({
        where: { id },
        data: { status: 'APPROVED', approvedBy: user, approvedAt: new Date(), verifiedAt: row.verifiedAt ?? new Date(), updatedBy: user },
        include,
      });
    };
    return guarded(() => (tx ? run(tx) : this.prisma.$transaction(run)));
  }

  /** Aprobación en bloque (ej. serie diaria de UF): todo o nada. */
  approveMany(ids: string[], user: string) {
    return guarded(() =>
      this.prisma.$transaction(async (tx) => {
        for (const id of ids) await this.approve(id, user, tx);
        return { approved: ids.length };
      }, { timeout: 60000 }),
    );
  }

  async annul(id: string, reason: string, user: string) {
    const row = await this.findOne(id);
    if (row.status === 'ANNULLED') throw new ConflictException('La versión ya está anulada');
    if (row.lockedAt) throw new ConflictException('La versión fue utilizada en un cálculo definitivo y no puede anularse');
    return guarded(() =>
      this.prisma.legalParameter.update({
        where: { id },
        data: { status: 'ANNULLED', annulledBy: user, annulledAt: new Date(), annulReason: reason, updatedBy: user },
        include,
      }),
    );
  }

  async removeDraft(id: string) {
    const row = await this.findOne(id);
    if (row.status !== 'DRAFT') throw new ConflictException('Solo una versión en borrador puede eliminarse; las aprobadas se anulan');
    return guarded(() =>
      this.prisma.$transaction(async (tx) => {
        await tx.taxBracket.deleteMany({ where: { legalParameterId: id } });
        return tx.legalParameter.delete({ where: { id } });
      }),
    );
  }

  /**
   * Bloquea versiones aprobadas por su uso en un cálculo definitivo: desde ese
   * momento su valor no cambia y su vigencia no puede terminar antes de `through`.
   * Lo invocará el cierre definitivo de nómina (etapa posterior).
   */
  async lockForDefinitiveUse(ids: string[], through: string, user: string) {
    const day = toDay(through);
    return guarded(() =>
      this.prisma.$transaction(async (tx) => {
        for (const id of ids) {
          const row = await tx.legalParameter.findUnique({ where: { id } });
          if (!row) throw new NotFoundException(`Versión ${id} no encontrada`);
          if (row.status !== 'APPROVED') throw new ConflictException(`Solo versiones aprobadas pueden bloquearse (${row.parameterCode} v${row.version})`);
          const lockedThrough = row.lockedThrough && row.lockedThrough > day ? row.lockedThrough : day;
          await tx.legalParameter.update({ where: { id }, data: { lockedAt: row.lockedAt ?? new Date(), lockedBy: row.lockedBy ?? user, lockedThrough } });
        }
        return { locked: ids.length, through: dayKey(day) };
      }),
    );
  }
}
