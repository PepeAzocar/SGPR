import { LegalParameterResolutionError, type LegalParameterResolverService } from './legal-parameter-resolver.service.js';
import { monthlyTaxTable } from '../payroll-engine/ct-rules.js';
import { LegalParameterRuleError, dayKey } from './rules.js';

/**
 * Tabla mensual del Impuesto Único en pesos de un período (AAAA-MM), generada — nunca
 * digitada — con la UTM aprobada del mes y la tabla normativa vigente el día 1, igual que
 * la usa CT-08. Sirve para consultarla y contrastarla con la publicación mensual del SII.
 * Si falta la UTM o la tabla normativa, informa ambas carencias (no entrega una tabla vacía).
 */
export async function iuscMonthlyTable(resolver: Pick<LegalParameterResolverService, 'resolveNumber' | 'resolveTaxTable'>, period: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period ?? '')) throw new LegalParameterRuleError('Indique el período como AAAA-MM');
  const on = new Date(`${period}-01T00:00:00.000Z`);
  const [utm, normative] = await Promise.all([
    resolver.resolveNumber('UTM', on).catch((e: unknown) => (e instanceof LegalParameterResolutionError ? e : Promise.reject(e))),
    resolver.resolveTaxTable(on).catch((e: unknown) => (e instanceof LegalParameterResolutionError ? e : Promise.reject(e))),
  ]);
  const missing = [utm, normative].filter((x): x is LegalParameterResolutionError => x instanceof LegalParameterResolutionError);
  if (missing.length) throw new LegalParameterRuleError(`No se puede generar la tabla del Impuesto Único de ${period}: ${missing.map((m) => m.message).join('; ')}`);
  const u = utm as Exclude<typeof utm, LegalParameterResolutionError>;
  const n = normative as Exclude<typeof normative, LegalParameterResolutionError>;
  const rows = monthlyTaxTable(u.value, n.brackets);
  return {
    period,
    utm: { value: u.value.toFixed(0), parameterId: u.parameterId, version: u.version, sourceName: u.sourceName },
    normative: {
      parameterId: n.parameterId, version: n.version, effectiveFrom: dayKey(n.effectiveFrom), effectiveTo: n.effectiveTo ? dayKey(n.effectiveTo) : null,
      sourceName: n.sourceName, sourceUrl: n.sourceUrl,
    },
    rounding: 'Límites y cantidades a rebajar = valor en UTM × UTM del mes, en pesos con 2 decimales (mitad hacia arriba); el impuesto se redondea a pesos enteros',
    rows: rows.map((r) => ({
      order: r.order, fromUtm: r.fromUtm.toString(), toUtm: r.toUtm?.toString() ?? null, factor: r.factor.toString(), deductionUtm: r.deductionUtm.toString(),
      fromClp: r.fromClp.toFixed(2), toClp: r.toClp?.toFixed(2) ?? null, deductionClp: r.deductionClp.toFixed(2), exempt: r.factor.isZero(),
    })),
  };
}
