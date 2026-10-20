import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { getDefinition, scopeKeyFor, type LegalParameterDefinition } from './catalog.js';
import { dayKey, FAILURE_MESSAGES, selectApproved, type ResolutionFailure } from './rules.js';

export class LegalParameterResolutionError extends Error {
  constructor(
    readonly code: string,
    readonly failure: ResolutionFailure,
    readonly on: Date,
  ) {
    super(`El parámetro legal ${code} ${FAILURE_MESSAGES[failure]} (${dayKey(on)})`);
  }
}

export interface ResolvedParameter {
  parameterId: string;
  code: string;
  version: number;
  scopeKey: string;
  value: Prisma.Decimal;
  unit: string;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  sourceName: string | null;
  sourceUrl: string | null;
}

export interface ResolvedTaxTable extends Omit<ResolvedParameter, 'value'> {
  brackets: Array<{ fromUtm: Prisma.Decimal; toUtm: Prisma.Decimal | null; factor: Prisma.Decimal; deductionUtm: Prisma.Decimal }>;
}

/**
 * Punto único de lectura de parámetros legales para los cálculos. Solo entrega
 * versiones APROBADAS, no de ejemplo y vigentes en la fecha; en cualquier otro
 * caso lanza LegalParameterResolutionError con el motivo. Los valores se
 * entregan como Decimal (sin redondeos de punto flotante).
 */
@Injectable()
export class LegalParameterResolverService {
  constructor(private prisma: PrismaService) {}

  private definition(code: string, on: Date): LegalParameterDefinition {
    const def = getDefinition(code);
    if (!def) throw new LegalParameterResolutionError(code, 'UNKNOWN_PARAMETER', on);
    return def;
  }

  private async select(def: LegalParameterDefinition, on: Date, scopeRef?: string | null) {
    const scopeKey = scopeKeyFor(def, scopeRef);
    const versions = await this.prisma.legalParameter.findMany({
      where: { parameterCode: def.code, scopeKey },
      include: def.valueType === 'TABLE' ? { taxBrackets: { orderBy: { fromUtm: 'asc' } } } : undefined,
      orderBy: { version: 'asc' },
    });
    const result = selectApproved(versions, on, def.periodicity);
    if ('failure' in result) throw new LegalParameterResolutionError(def.code, result.failure, on);
    return result.version;
  }

  async resolveNumber(code: string, on: Date, scopeRef?: string | null): Promise<ResolvedParameter> {
    const def = this.definition(code, on);
    if (def.valueType !== 'NUMBER') throw new Error(`${code} no es un parámetro numérico`);
    // Un total de control o un código obsoleto nunca se aplica: evita sumar el total
    // de la cotización del empleador y además sus componentes (p. ej. el SIS).
    if (def.role === 'CONTROL_TOTAL' || def.role === 'DEPRECATED') throw new LegalParameterResolutionError(code, 'NOT_CALCULABLE', on);
    const v = await this.select(def, on, scopeRef);
    if (v.numericValue === null) throw new LegalParameterResolutionError(code, 'NOT_FOUND', on);
    return {
      parameterId: v.id, code, version: v.version, scopeKey: v.scopeKey, value: v.numericValue, unit: def.unit,
      effectiveFrom: v.effectiveFrom, effectiveTo: v.effectiveTo, sourceName: v.sourceName, sourceUrl: v.sourceUrl,
    };
  }

  async resolveTaxTable(on: Date): Promise<ResolvedTaxTable> {
    const def = this.definition('IUSC_TABLA_MENSUAL', on);
    const v = (await this.select(def, on)) as Awaited<ReturnType<LegalParameterResolverService['select']>> & {
      taxBrackets: Array<{ fromUtm: Prisma.Decimal; toUtm: Prisma.Decimal | null; factor: Prisma.Decimal; deductionUtm: Prisma.Decimal }>;
    };
    if (!v.taxBrackets?.length) throw new LegalParameterResolutionError(def.code, 'NOT_FOUND', on);
    return {
      parameterId: v.id, code: def.code, version: v.version, scopeKey: v.scopeKey, unit: def.unit,
      effectiveFrom: v.effectiveFrom, effectiveTo: v.effectiveTo, sourceName: v.sourceName, sourceUrl: v.sourceUrl,
      brackets: v.taxBrackets.map((b) => ({ fromUtm: b.fromUtm, toUtm: b.toUtm, factor: b.factor, deductionUtm: b.deductionUtm })),
    };
  }
}
