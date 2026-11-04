import { LegalParameterResolutionError, LegalParameterResolverService, type ResolvedTaxTable } from '../legal-parameters/legal-parameter-resolver.service.js';
import type { Decimal } from '../payroll-run/calculation-types.js';

const dateOf = (day: string) => new Date(`${day}T00:00:00.000Z`);

/**
 * Acceso de los algoritmos a los parámetros legales: SOLO por LegalParameter
 * (versiones aprobadas y vigentes), en Decimal, registrando cada parámetro usado para
 * la trazabilidad del algoritmo que lo pidió. Nunca se usa un valor supuesto: si un
 * parámetro obligatorio falta, `required` lo registra como bloqueo del cálculo
 * definitivo y devuelve null (el algoritmo omite la línea y la liquidación queda
 * bloqueada para cierre y pago, con el motivo).
 */
export class EngineParameters {
  private readonly used: Array<{ code: string; id: string; version: number; scope?: string | null }> = [];
  readonly blocks: string[] = [];
  private readonly cache = new Map<string, Promise<{ value: Decimal; code: string; parameterId: string; version: number }>>();

  constructor(private readonly resolver: LegalParameterResolverService) {}

  async number(code: string, on: string, scopeRef?: string | null): Promise<Decimal> {
    const key = `${code}|${on}|${scopeRef ?? ''}`;
    if (!this.cache.has(key)) this.cache.set(key, this.resolver.resolveNumber(code, dateOf(on), scopeRef));
    const p = await this.cache.get(key)!;
    this.used.push({ code: p.code, id: p.parameterId, version: p.version, scope: scopeRef ?? null });
    return p.value;
  }

  /** Como `required`, pero entrega además la versión usada (para guardarla en la traza). */
  async requiredDetail(code: string, on: string, purpose: string): Promise<{ value: Decimal; parameterId: string; version: number } | null> {
    const value = await this.required(code, on, purpose);
    if (value === null) return null;
    const p = await this.cache.get(`${code}|${on}|`)!;
    return { value, parameterId: p.parameterId, version: p.version };
  }

  /** Parámetro obligatorio: si no hay versión aprobada vigente, bloquea el definitivo. */
  async required(code: string, on: string, purpose: string, scopeRef?: string | null): Promise<Decimal | null> {
    try {
      return await this.number(code, on, scopeRef);
    } catch (err) {
      if (!(err instanceof LegalParameterResolutionError)) throw err;
      this.block(`${purpose}: falta el parámetro legal ${code}${scopeRef ? ` (${scopeRef})` : ''} vigente al ${on} — ${err.message}`);
      return null;
    }
  }

  async taxTable(on: string): Promise<ResolvedTaxTable | null> {
    try {
      const t = await this.resolver.resolveTaxTable(dateOf(on));
      this.used.push({ code: t.code, id: t.parameterId, version: t.version });
      return t;
    } catch (err) {
      if (!(err instanceof LegalParameterResolutionError)) throw err;
      this.block(`Impuesto Único: falta la tabla normativa IUSC_TABLA_MENSUAL aprobada y vigente al ${on} — ${err.message}`);
      return null;
    }
  }

  block(reason: string) {
    if (!this.blocks.includes(reason)) this.blocks.push(reason);
  }

  /** Parámetros usados desde la última marca (para atribuirlos a cada algoritmo). */
  takeUsed() {
    return this.used.splice(0, this.used.length);
  }
}
