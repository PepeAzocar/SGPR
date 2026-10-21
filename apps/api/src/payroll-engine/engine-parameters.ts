import { LegalParameterResolverService, type ResolvedTaxTable } from '../legal-parameters/legal-parameter-resolver.service.js';
import type { Decimal } from '../payroll-run/calculation-types.js';

const dateOf = (day: string) => new Date(`${day}T00:00:00.000Z`);

/**
 * Acceso de los algoritmos a los parámetros legales (C1): SOLO por LegalParameter
 * (versiones aprobadas y vigentes), en Decimal, registrando cada parámetro usado para
 * la trazabilidad del algoritmo que lo pidió.
 */
export class EngineParameters {
  private readonly used: Array<{ code: string; id: string; version: number; scope?: string | null }> = [];
  private readonly cache = new Map<string, Promise<{ value: Decimal; code: string; parameterId: string; version: number }>>();

  constructor(private readonly resolver: LegalParameterResolverService) {}

  async number(code: string, on: string, scopeRef?: string | null): Promise<Decimal> {
    const key = `${code}|${on}|${scopeRef ?? ''}`;
    if (!this.cache.has(key)) this.cache.set(key, this.resolver.resolveNumber(code, dateOf(on), scopeRef));
    const p = await this.cache.get(key)!;
    this.used.push({ code: p.code, id: p.parameterId, version: p.version, scope: scopeRef ?? null });
    return p.value;
  }

  async taxTable(on: string): Promise<ResolvedTaxTable> {
    const t = await this.resolver.resolveTaxTable(dateOf(on));
    this.used.push({ code: t.code, id: t.parameterId, version: t.version });
    return t;
  }

  /** Parámetros usados desde la última marca (para atribuirlos a cada algoritmo). */
  takeUsed() {
    return this.used.splice(0, this.used.length);
  }
}
