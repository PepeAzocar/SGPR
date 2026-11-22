import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';
import { toDay } from '../common/effective-dating/effective-dating.js';
import { todayDay } from '../contracts/agreement-validity.js';
import { APS_LEGAL_PARAMETERS, CATEGORY_LABELS, EMPLOYER_PENSION_STRUCTURE, getDefinition, LEGAL_PARAMETER_CATALOG, NATURE_LABELS, natureOf, scopeKeyFor, type LegalParameterDefinition } from './catalog.js';
import { assertNotDuplicate, dayKey, FAILURE_MESSAGES, LegalParameterRuleError, normalizeValidity, parseNumericValue, selectApproved, structureMismatches, validateTaxBrackets, validityStatus } from './rules.js';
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

/**
 * Fuente asignada automáticamente desde el catálogo (no se digita): UF y UTM con la página
 * del SII del año; el resto con el organismo oficial y la norma de referencia del parámetro.
 */
export function catalogSource(def: LegalParameterDefinition, day: string): { sourceName: string; sourceUrl?: string; sourceDocument?: string } {
  const year = day.slice(0, 4);
  if (def.autoSource) return { sourceName: def.autoSource.name.replace('{year}', year), sourceUrl: def.autoSource.url.replace('{year}', year) };
  return { sourceName: def.officialSource.slice(0, 150), sourceDocument: def.legalBasisHint.slice(0, 300) };
}

/** Si no se informa fuente, se usa la del catálogo para la vigencia. */
function withAutoSource<T extends LegalParameterSourceDto>(def: LegalParameterDefinition, dto: T, day: string): T {
  if (dto.sourceName || dto.sourceUrl || dto.sourceDocument) return dto;
  return { ...dto, ...catalogSource(def, day) };
}

/** Un término lejano (p. ej. 31-12-9999) es una vigencia abierta: se guarda sin término. */
const OPEN_END_FROM = '9000-01-01';
const openEnd = (to: Date | null) => (to && dayKey(to) >= OPEN_END_FROM ? null : to);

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

/** Motivo del próximo cambio registrado por la bitácora (trigger) dentro de la transacción. */
async function reason(db: Tx, text: string) {
  if (typeof (db as { $queryRaw?: unknown }).$queryRaw !== 'function') return; // bases en memoria de las pruebas
  await db.$queryRaw`SELECT set_config('gpr.legal_parameter_reason', ${text.slice(0, 500)}, true)`;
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
    const brief = (v: (typeof versions)[number]) => ({
      id: v.id, version: v.version, numericValue: v.numericValue, effectiveFrom: v.effectiveFrom, effectiveTo: v.effectiveTo, status: v.status, sourceName: v.sourceName, sourceUrl: v.sourceUrl,
    });
    return {
      asOf: dayKey(on),
      categories: CATEGORY_LABELS,
      natures: NATURE_LABELS,
      parameters: [...LEGAL_PARAMETER_CATALOG, ...APS_LEGAL_PARAMETERS].map((def) => {
        const own = versions.filter((v) => v.parameterCode === def.code);
        const nature = natureOf(def);
        return {
          ...def,
          ...nature,
          drafts: own.filter((v) => v.status === 'DRAFT' && !v.isExample).length,
          examples: own.filter((v) => v.isExample).length,
          scopes: scopes(def).map((s) => {
            const mine = own.filter((v) => v.scopeKey === scopeKeyFor(def, s.scopeRef));
            const result = selectApproved(mine, on, def.periodicity);
            // Diarios y mensuales: su historial es la serie misma (no se lista en el resumen).
            const st = def.role === 'DEPRECATED' ? null : validityStatus({ periodicity: def.periodicity, ...nature }, mine, on);
            return {
              ...s,
              history: def.periodicity === 'RANGE' && st ? st.history.map(brief) : [],
              future: st ? st.future.map(brief) : [],
              needsUpdate: def.role === 'DEPRECATED' ? [] : st?.needsUpdate ?? [],
              current: 'version' in result
                ? {
                    id: result.version.id, version: result.version.version, numericValue: result.version.numericValue,
                    effectiveFrom: result.version.effectiveFrom, effectiveTo: result.version.effectiveTo, sourceName: result.version.sourceName,
                    lockedAt: result.version.lockedAt, normativeStatus: result.version.normativeStatus, approvalOrigin: result.version.approvalOrigin,
                    loadBatch: result.version.loadBatch, ratifiedAt: result.version.ratifiedAt,
                  }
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
    if (def.role === 'DEPRECATED') throw new BadRequestException(`${def.code} es un código obsoleto: no admite versiones nuevas (${def.description})`);
    await this.assertScope(def, dto.scopeRef);
    if (def.valueType === 'NUMBER' && dto.numericValue === undefined) throw new BadRequestException(`Debe informar el valor de ${def.code}`);
    if (def.valueType === 'TABLE' && dto.numericValue !== undefined) throw new BadRequestException(`${def.code} se registra como tramos, no como valor único`);
    return guarded(async () => {
      const validity = normalizeValidity(def, toDay(dto.effectiveFrom), openEnd(dto.effectiveTo ? toDay(dto.effectiveTo) : null));
      const numericValue = def.valueType === 'NUMBER' ? parseNumericValue(def, dto.numericValue!) : null;
      const scopeKey = scopeKeyFor(def, dto.scopeRef);
      // Vigencia prolongada: un valor que ya rige (o que continúa la versión anterior) no se duplica.
      if (!dto.isExample) {
        const approved = await this.prisma.legalParameter.findMany({ where: { parameterCode: def.code, scopeKey, status: 'APPROVED', isExample: false } });
        assertNotDuplicate(def.periodicity, approved, numericValue, validity.from);
      }
      return this.prisma.$transaction(async (tx) =>
        tx.legalParameter.create({
          data: {
            parameterCode: def.code, parameterName: def.name, category: def.category, unit: def.unit, periodicity: def.periodicity,
            scopeKey, version: await this.nextVersion(tx, def.code, scopeKey), numericValue,
            effectiveFrom: validity.from, effectiveTo: validity.to, isExample: dto.isExample ?? false,
            status: 'DRAFT', createdBy: user, loadBatch: dto.loadBatch, ...sourceData(withAutoSource(def, dto, dayKey(validity.from))),
          },
          include,
        }),
      );
    });
  }

  /**
   * Alta simple de un valor (un solo paso): valor + vigencia desde (+ ámbito). La fuente se toma
   * del catálogo, se registra la verificación por quien lo ingresa y se aprueba; la versión
   * anterior abierta se cierra el día previo. Si la aprobación falla, no queda borrador.
   */
  async registerAndApprove(dto: CreateLegalParameterVersionDto, user: string) {
    const def = this.definition(dto.parameterCode);
    if (def.valueType === 'TABLE') throw new BadRequestException(`${def.code} es una tabla: registre sus tramos en un borrador`);
    const draft = await this.createVersion({ ...dto, isExample: false }, user);
    try {
      await this.verify(draft.id, user, { notes: 'Ingresado y confirmado por el usuario en el alta simple' });
      return await this.approve(draft.id, user);
    } catch (err) {
      await this.removeDraft(draft.id).catch(() => undefined);
      throw err;
    }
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
                effectiveFrom: from, effectiveTo: from, status: 'DRAFT', createdBy: user, loadBatch: dto.loadBatch, ...sourceData(withAutoSource(def, dto, dayKey(from))),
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
        openEnd(dto.effectiveTo === undefined ? row.effectiveTo : dto.effectiveTo === null ? null : toDay(dto.effectiveTo)),
      );
      return this.prisma.legalParameter.update({
        where: { id },
        data: {
          ...sourceData(dto),
          numericValue: dto.numericValue !== undefined ? parseNumericValue(def, dto.numericValue) : undefined,
          effectiveFrom: validity.from, effectiveTo: validity.to, isExample: dto.isExample, updatedBy: user,
          // Todo cambio invalida la verificación normativa previa: debe volver a verificarse.
          normativeStatus: 'UNVERIFIED', verifiedBy: null, verifiedAt: null,
        },
        include,
      });
    });
  }

  /**
   * Registra la verificación normativa de un borrador: quién contrastó el valor con
   * la fuente oficial registrada y cuándo. Es un paso distinto de la aprobación.
   */
  async verify(id: string, user: string, opts: { notes?: string; loadBatch?: string; verifierLabel?: string } = {}) {
    const row = await this.prisma.legalParameter.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Versión de parámetro no encontrada');
    if (row.status !== 'DRAFT') throw new ConflictException('Solo un borrador puede registrar verificación normativa');
    if (row.isExample) throw new BadRequestException('Un valor de ejemplo no puede verificarse');
    // Borradores registrados sin fuente: se completa la del catálogo (no se pide digitarla).
    const def = getDefinition(row.parameterCode);
    if (def && !row.sourceName && !row.sourceUrl && !row.sourceDocument) Object.assign(row, catalogSource(def, dayKey(row.effectiveFrom)));
    if (!row.sourceName || (!row.sourceUrl && !row.sourceDocument)) {
      throw new BadRequestException('Para verificar registre primero la fuente oficial (nombre y URL o documento)');
    }
    return guarded(() =>
      this.prisma.legalParameter.update({
        where: { id },
        data: {
          sourceName: row.sourceName, sourceUrl: row.sourceUrl, sourceDocument: row.sourceDocument,
          // Borrador antiguo con término lejano (31-12-9999): queda como vigencia abierta.
          ...(row.periodicity === 'RANGE' && openEnd(row.effectiveTo) === null && row.effectiveTo ? { effectiveTo: null } : {}),
          normativeStatus: 'VERIFIED',
          verifiedBy: opts.loadBatch ? (opts.verifierLabel ?? user) : user,
          verifiedAt: new Date(),
          verificationNotes: opts.notes ?? row.verificationNotes,
          loadBatch: opts.loadBatch ?? row.loadBatch,
          updatedBy: user,
        },
        include,
      }),
    );
  }

  /** Consistencia total ↔ componentes de la cotización de cargo del empleador. */
  private async assertEmployerStructure(db: Tx, row: { id: string; parameterCode: string; effectiveFrom: Date; effectiveTo: Date | null; numericValue: Prisma.Decimal | null }) {
    for (const structure of EMPLOYER_PENSION_STRUCTURE) {
      const involved = row.parameterCode === structure.total || structure.components.includes(row.parameterCode);
      if (!involved) continue;
      if (row.parameterCode === structure.total && dayKey(row.effectiveFrom) < structure.from) {
        throw new BadRequestException(`La estructura de la cotización de cargo del empleador anterior a ${structure.from} no está modelada`);
      }
      const approvedOrThis = async (code: string) =>
        (await db.legalParameter.findMany({ where: { parameterCode: code, scopeKey: 'GLOBAL', OR: [{ status: 'APPROVED' }, { id: row.id }] } }))
          .filter((v) => v.numericValue !== null)
          .map((v) => ({ effectiveFrom: v.effectiveFrom, effectiveTo: v.effectiveTo, value: v.numericValue! }));
      const totals = await approvedOrThis(structure.total);
      const components = Object.fromEntries(await Promise.all(structure.components.map(async (c) => [c, await approvedOrThis(c)] as const)));
      for (const total of totals) {
        const bad = structureMismatches(total, components);
        if (bad.length) {
          throw new BadRequestException(
            `Cotización de cargo del empleador inconsistente al ${bad[0].day}: componentes (${structure.components.join(' + ')}) suman ${bad[0].sum}% y el total es ${bad[0].total}%`,
          );
        }
      }
    }
  }

  /**
   * Tabla normativa del Impuesto Único: una versión nueva solo procede ante un cambio de
   * tramos, factores o rebajas. Si la versión aprobada por rango que la nueva cerraría
   * tiene exactamente los mismos tramos, el cambio sería solo de UTM y se rechaza (la UTM
   * se registra en su propio parámetro mensual).
   */
  private async assertNormativeChange(
    db: Tx,
    row: { id: string; parameterCode: string; scopeKey: string; effectiveFrom: Date },
    brackets: Array<{ fromUtm: Prisma.Decimal; toUtm: Prisma.Decimal | null; factor: Prisma.Decimal; deductionUtm: Prisma.Decimal }>,
  ) {
    const current = await db.legalParameter.findFirst({
      where: { id: { not: row.id }, parameterCode: row.parameterCode, scopeKey: row.scopeKey, status: 'APPROVED', periodicity: 'RANGE', effectiveFrom: { lte: row.effectiveFrom }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: row.effectiveFrom } }] },
      include,
    });
    if (!current) return;
    // Comparación exacta a 4 decimales (precisión de los tramos en la base).
    const key = (bs: typeof brackets) =>
      bs.map((x) => [x.fromUtm, x.toUtm, x.factor, x.deductionUtm].map((d) => (d === null ? 'y más' : new Prisma.Decimal(d).toFixed(4))).join('/')).sort().join('|');
    const same = (x: typeof brackets, y: typeof brackets) => key(x) === key(y);
    if (same(brackets, current.taxBrackets)) {
      throw new ConflictException(
        `Los tramos son idénticos a la tabla normativa vigente v${current.version} (desde ${dayKey(current.effectiveFrom)}): no se crea una versión cuando solo cambia la UTM. Registre y apruebe la UTM del mes; la tabla en pesos se genera automáticamente`,
      );
    }
  }

  /**
   * Sin cambios retroactivos de la tabla normativa: no puede comenzar en un período cuya
   * nómina ya fue aprobada o cerrada (esas liquidaciones conservan la tabla que usaron;
   * una corrección se trata como reliquidación del período).
   */
  private async assertNotRetroactive(db: Tx, row: { parameterCode: string; version: number; effectiveFrom: Date }) {
    const closed = await db.payrollProcess.findFirst({
      where: { status: { in: ['APPROVED', 'CLOSED'] }, payrollPeriod: { referenceDate: { gte: row.effectiveFrom } } },
      select: { payrollPeriod: { select: { code: true } } },
    });
    if (closed) {
      throw new ConflictException(
        `${row.parameterCode} v${row.version} comienza el ${dayKey(row.effectiveFrom)}, pero la nómina del período ${closed.payrollPeriod.code ?? ''} ya está aprobada o cerrada: un cambio de tabla no puede aplicarse retroactivamente`,
      );
    }
  }

  async setTaxBrackets(id: string, dto: SetTaxBracketsDto, user: string) {
    const row = await this.findOne(id);
    const def = this.definition(row.parameterCode);
    if (def.valueType !== 'TABLE') throw new BadRequestException(`${def.code} no es una tabla`);
    if (row.status !== 'DRAFT') throw new ConflictException('Los tramos de una tabla aprobada o anulada no pueden modificarse; registre una nueva versión');
    return guarded(async () => {
      const brackets = validateTaxBrackets(dto.brackets.map((b) => ({ ...b, toUtm: b.toUtm ?? null })));
      return this.prisma.$transaction(async (tx) => {
        await this.assertNormativeChange(tx, row, brackets);
        await tx.taxBracket.deleteMany({ where: { legalParameterId: id } });
        await tx.taxBracket.createMany({ data: brackets.map((b) => ({ ...b, legalParameterId: id, validFrom: row.effectiveFrom })) });
        return tx.legalParameter.update({ where: { id }, data: { updatedBy: user, normativeStatus: 'UNVERIFIED', verifiedBy: null, verifiedAt: null }, include });
      });
    });
  }

  /**
   * Aprueba una versión borrador. Exige fuente oficial y valor válido. Si existe
   * una versión aprobada anterior con vigencia abierta (o que termina después del
   * inicio de la nueva), se cierra el día anterior: así se "actualiza" un valor sin
   * editar lo aprobado. Cualquier otro traslape se rechaza.
   */
  async approve(id: string, user: string, tx?: Tx, loadBatch?: string, deferStructure = false) {
    const run = async (db: Tx) => {
      const row = await db.legalParameter.findUnique({ where: { id }, include });
      if (!row) throw new NotFoundException('Versión de parámetro no encontrada');
      if (row.status !== 'DRAFT') throw new ConflictException(`La versión ${row.parameterCode} v${row.version} no está en borrador`);
      if (row.isExample) throw new BadRequestException('Un valor marcado como ejemplo no puede aprobarse');
      const def = this.definition(row.parameterCode);
      if (def.role === 'DEPRECATED') throw new BadRequestException(`${def.code} es un código obsoleto y no puede aprobarse`);
      if (row.normativeStatus !== 'VERIFIED') {
        throw new BadRequestException(`${row.parameterCode} v${row.version} no tiene verificación normativa registrada: verifique el valor contra la fuente oficial antes de aprobar`);
      }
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
      if (def.valueType === 'TABLE') {
        await this.assertNormativeChange(db, row, row.taxBrackets);
        await this.assertNotRetroactive(db, row);
      }
      for (const prev of overlapping) {
        // Se cierra solo una versión registrada por rango: las versiones mensuales históricas
        // (p. ej. la tabla IUSC antes de ser normativa) conservan su vigencia.
        const closable =
          prev.periodicity === 'RANGE' &&
          dayKey(prev.effectiveFrom) < dayKey(row.effectiveFrom) &&
          (row.effectiveTo === null || (prev.effectiveTo !== null && dayKey(prev.effectiveTo) <= dayKey(row.effectiveTo)));
        if (!closable) {
          throw new ConflictException(
            `La vigencia se traslapa con la versión aprobada v${prev.version} (${dayKey(prev.effectiveFrom)} → ${prev.effectiveTo ? dayKey(prev.effectiveTo) : 'abierta'})`,
          );
        }
        await reason(db, `Cierre automático por aprobación de ${row.parameterCode} v${row.version} desde ${dayKey(row.effectiveFrom)}`);
        await db.legalParameter.update({ where: { id: prev.id }, data: { effectiveTo: new Date(row.effectiveFrom.getTime() - DAY_MS), updatedBy: user } });
      }
      // En bloque (p. ej. SIS y CEV que cambian juntos) la consistencia se valida al final del lote.
      if (!deferStructure) await this.assertEmployerStructure(db, row);
      await reason(db, `Aprobación ${loadBatch ? `en carga ${loadBatch}` : 'en el mantenedor'}`);
      return db.legalParameter.update({
        where: { id },
        data: {
          status: 'APPROVED', approvedBy: user, approvedAt: new Date(), updatedBy: user,
          approvalOrigin: loadBatch ? 'IMPLEMENTATION_LOAD' : 'MAINTAINER', loadBatch: loadBatch ?? row.loadBatch,
        },
        include,
      });
    };
    return guarded(() => (tx ? run(tx) : this.prisma.$transaction(run)));
  }

  /** Aprobación en bloque (ej. serie diaria de UF): todo o nada. */
  approveMany(ids: string[], user: string, loadBatch?: string) {
    return guarded(() =>
      this.prisma.$transaction(async (tx) => {
        const rows = [];
        for (const id of ids) rows.push(await this.approve(id, user, tx, loadBatch, true));
        // Componentes que cambian juntos (SIS + CEV = 2,5 %): la suma se verifica con el lote completo.
        for (const row of rows) await this.assertEmployerStructure(tx, row);
        return { approved: ids.length };
      }, { timeout: 60000 }),
    );
  }

  /**
   * Corrige el término de una versión aprobada por rango (p. ej. retirar un término artificial
   * para que la tasa rija hasta su reemplazo, o fijarlo cuando la norma lo establece). El valor,
   * el inicio y la fuente no cambian; el cambio queda en la bitácora con su motivo. No puede
   * traslaparse con otra versión aprobada ni terminar antes de lo usado en un cálculo definitivo.
   */
  async setValidityEnd(id: string, effectiveTo: string | null, why: string, user: string) {
    if (!why?.trim()) throw new BadRequestException('Indique el motivo del cambio de vigencia');
    return guarded(() =>
      this.prisma.$transaction(async (db) => {
        const row = await db.legalParameter.findUnique({ where: { id } });
        if (!row) throw new NotFoundException('Versión de parámetro no encontrada');
        if (row.status !== 'APPROVED') throw new ConflictException('Solo se ajusta el término de una versión aprobada; un borrador se edita');
        if (row.periodicity !== 'RANGE') throw new ConflictException('Los valores diarios o mensuales cubren su propio día o mes: su vigencia no se modifica');
        const to = effectiveTo ? toDay(effectiveTo) : null;
        if (to && dayKey(to) < dayKey(row.effectiveFrom)) throw new BadRequestException('El término no puede ser anterior al inicio');
        if (to && row.lockedThrough && dayKey(to) < dayKey(row.lockedThrough)) throw new ConflictException(`La versión se usó en cálculos definitivos hasta el ${dayKey(row.lockedThrough)}: el término no puede quedar antes`);
        const clash = await db.legalParameter.findFirst({
          where: { id: { not: id }, parameterCode: row.parameterCode, scopeKey: row.scopeKey, status: 'APPROVED', effectiveFrom: { gt: row.effectiveFrom, ...(to ? { lte: to } : {}) } },
          orderBy: { effectiveFrom: 'asc' },
        });
        if (clash) throw new ConflictException(`La vigencia se traslaparía con la versión aprobada v${clash.version} desde ${dayKey(clash.effectiveFrom)}`);
        await reason(db, why.trim());
        const updated = await db.legalParameter.update({ where: { id }, data: { effectiveTo: to, updatedBy: user }, include });
        await this.assertEmployerStructure(db, updated);
        return updated;
      }),
    );
  }

  /** Historial de modificaciones de una versión (bitácora append-only). */
  changes(id: string) {
    return this.prisma.legalParameterChange.findMany({ where: { legalParameterId: id }, orderBy: { changedAt: 'asc' } });
  }

  /**
   * Ratificación por un responsable de una versión aprobada en la carga de
   * implementación: deja constancia de que la aprobación fue asumida como acto
   * administrativo propio. No cambia el valor ni la vigencia.
   */
  async ratify(id: string, user: string) {
    const row = await this.findOne(id);
    if (row.status !== 'APPROVED') throw new ConflictException('Solo una versión aprobada puede ratificarse');
    if (row.approvalOrigin !== 'IMPLEMENTATION_LOAD') throw new ConflictException('Solo se ratifican aprobaciones realizadas en carga de implementación');
    if (row.ratifiedAt) throw new ConflictException(`La versión ya fue ratificada por ${row.ratifiedBy}`);
    return guarded(() => this.prisma.legalParameter.update({ where: { id }, data: { ratifiedBy: user, ratifiedAt: new Date() }, include }));
  }

  async annul(id: string, why: string, user: string) {
    const row = await this.findOne(id);
    if (row.status === 'ANNULLED') throw new ConflictException('La versión ya está anulada');
    if (row.lockedAt) throw new ConflictException('La versión fue utilizada en un cálculo definitivo y no puede anularse');
    return guarded(() =>
      this.prisma.legalParameter.update({
        where: { id },
        data: { status: 'ANNULLED', annulledBy: user, annulledAt: new Date(), annulReason: why, updatedBy: user },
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
