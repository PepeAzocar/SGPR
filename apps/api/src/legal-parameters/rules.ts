import { Prisma } from '../generated/prisma/client.js';
import type { LegalParameterDefinition } from './catalog.js';

type Decimal = Prisma.Decimal;
const Dec = Prisma.Decimal;

/** Días calendario como 'YYYY-MM-DD' (las fechas se guardan a medianoche UTC). */
export const dayKey = (d: Date) => d.toISOString().slice(0, 10);
export const utcDay = (key: string) => new Date(`${key}T00:00:00.000Z`);

export class LegalParameterRuleError extends Error {}

/**
 * Normaliza y valida la vigencia según la periodicidad del parámetro:
 * DAILY = un día; MONTHLY = mes calendario completo; RANGE = libre (término opcional).
 */
export function normalizeValidity(def: LegalParameterDefinition, from: Date, to: Date | null): { from: Date; to: Date | null } {
  if (def.periodicity === 'DAILY') {
    if (to && dayKey(to) !== dayKey(from)) throw new LegalParameterRuleError(`${def.code} es diario: la vigencia debe ser un solo día`);
    return { from, to: from };
  }
  if (def.periodicity === 'MONTHLY') {
    const first = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1));
    const last = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 0));
    if (dayKey(from) !== dayKey(first)) throw new LegalParameterRuleError(`${def.code} es mensual: la vigencia debe comenzar el día 1 del mes`);
    if (to && dayKey(to) !== dayKey(last)) throw new LegalParameterRuleError(`${def.code} es mensual: la vigencia debe terminar el último día del mismo mes`);
    return { from: first, to: last };
  }
  if (to && dayKey(to) < dayKey(from)) throw new LegalParameterRuleError('La vigencia hasta no puede ser anterior a la vigencia desde');
  return { from, to };
}

/** Valida un valor numérico (texto decimal) contra la definición; retorna el Decimal exacto. */
export function parseNumericValue(def: LegalParameterDefinition, raw: string): Decimal {
  if (def.valueType !== 'NUMBER') throw new LegalParameterRuleError(`${def.code} es una tabla: sus valores se registran como tramos`);
  if (!/^\d+(\.\d+)?$/.test(raw)) throw new LegalParameterRuleError(`Valor inválido para ${def.code}: use número decimal con punto (ej. 41065.38)`);
  const value = new Dec(raw);
  if (value.decimalPlaces() > def.decimals) throw new LegalParameterRuleError(`${def.code} admite como máximo ${def.decimals} decimales`);
  if (def.max !== undefined && value.greaterThan(def.max)) throw new LegalParameterRuleError(`${def.code}: el valor ${raw} excede el máximo admisible (${def.max} ${def.unit})`);
  if (def.unit !== 'PCT' && value.isZero()) throw new LegalParameterRuleError(`${def.code}: el valor no puede ser cero`);
  return value;
}

export interface BracketInput {
  fromUtm: string;
  toUtm: string | null;
  factor: string;
  deductionUtm: string;
}

/**
 * Tabla del Impuesto Único: tramos ordenados y contiguos desde 0, último sin tope,
 * factores crecientes en [0, 1) y continuidad del impuesto en cada límite
 * (factor·L − rebaja igual a ambos lados, tolerancia 0,005 UTM).
 */
export function validateTaxBrackets(rows: BracketInput[]): Array<{ fromUtm: Decimal; toUtm: Decimal | null; factor: Decimal; deductionUtm: Decimal }> {
  if (rows.length < 2) throw new LegalParameterRuleError('La tabla debe tener al menos dos tramos');
  const parse = (v: string, label: string) => {
    if (!/^\d+(\.\d+)?$/.test(v)) throw new LegalParameterRuleError(`${label} inválido: ${v}`);
    return new Dec(v);
  };
  const parsed = rows.map((r, i) => ({
    fromUtm: parse(r.fromUtm, `Tramo ${i + 1}: desde`),
    toUtm: r.toUtm === null || r.toUtm === '' ? null : parse(r.toUtm, `Tramo ${i + 1}: hasta`),
    factor: parse(r.factor, `Tramo ${i + 1}: factor`),
    deductionUtm: parse(r.deductionUtm, `Tramo ${i + 1}: rebaja`),
  }));
  if (!parsed[0].fromUtm.isZero()) throw new LegalParameterRuleError('El primer tramo debe comenzar en 0 UTM');
  parsed.forEach((r, i) => {
    const last = i === parsed.length - 1;
    if (last && r.toUtm !== null) throw new LegalParameterRuleError('El último tramo no debe tener tope ("y más")');
    if (!last && (r.toUtm === null || !r.toUtm.greaterThan(r.fromUtm))) throw new LegalParameterRuleError(`Tramo ${i + 1}: el tope debe ser mayor que el inicio`);
    if (r.factor.greaterThanOrEqualTo(1)) throw new LegalParameterRuleError(`Tramo ${i + 1}: el factor debe ser menor que 1`);
    if (i > 0) {
      const prev = parsed[i - 1];
      if (!prev.toUtm!.equals(r.fromUtm)) throw new LegalParameterRuleError(`Tramo ${i + 1}: debe comenzar donde termina el tramo ${i}`);
      if (!r.factor.greaterThan(prev.factor)) throw new LegalParameterRuleError(`Tramo ${i + 1}: el factor debe ser mayor que el del tramo anterior`);
      const left = prev.factor.times(r.fromUtm).minus(prev.deductionUtm);
      const right = r.factor.times(r.fromUtm).minus(r.deductionUtm);
      if (left.minus(right).abs().greaterThan('0.005')) {
        throw new LegalParameterRuleError(`Tramo ${i + 1}: la rebaja no da continuidad al impuesto en ${r.fromUtm.toString()} UTM (revise factor y rebaja)`);
      }
    }
  });
  return parsed;
}

export type ResolutionFailure = 'UNKNOWN_PARAMETER' | 'NOT_CALCULABLE' | 'NOT_FOUND' | 'NOT_APPROVED' | 'EXAMPLE_ONLY' | 'EXPIRED';

export interface VersionCandidate {
  id: string;
  status: 'DRAFT' | 'APPROVED' | 'ANNULLED';
  isExample: boolean;
  effectiveFrom: Date;
  effectiveTo: Date | null;
}

const covers = (v: VersionCandidate, day: string) => dayKey(v.effectiveFrom) <= day && (!v.effectiveTo || dayKey(v.effectiveTo) >= day);

/**
 * Elige la versión aprobada vigente en la fecha o explica por qué no hay una:
 * solo ejemplos, solo borradores, aprobada pero vencida, o inexistente.
 * "Vencida" solo aplica a parámetros por rango: en los diarios y mensuales cada
 * versión cubre su propio día o mes, y la falta de valor es "no registrado".
 */
export function selectApproved<T extends VersionCandidate>(
  versions: T[],
  on: Date,
  periodicity: 'DAILY' | 'MONTHLY' | 'RANGE' = 'RANGE',
): { version: T } | { failure: ResolutionFailure } {
  const day = dayKey(on);
  const approved = versions.filter((v) => v.status === 'APPROVED' && !v.isExample && covers(v, day));
  if (approved.length === 1) return { version: approved[0] };
  if (approved.length > 1) throw new LegalParameterRuleError('Existen versiones aprobadas traslapadas (violación de integridad)');
  const live = versions.filter((v) => v.status !== 'ANNULLED' && covers(v, day));
  if (live.some((v) => v.isExample) && !live.some((v) => !v.isExample)) return { failure: 'EXAMPLE_ONLY' };
  if (live.length) return { failure: 'NOT_APPROVED' };
  if (periodicity === 'RANGE' && versions.some((v) => v.status === 'APPROVED' && v.effectiveTo && dayKey(v.effectiveTo) < day)) {
    return { failure: 'EXPIRED' };
  }
  return { failure: 'NOT_FOUND' };
}

export const FAILURE_MESSAGES: Record<ResolutionFailure, string> = {
  UNKNOWN_PARAMETER: 'no existe en el catálogo de parámetros legales',
  NOT_CALCULABLE: 'es un total de control o un código obsoleto y no puede usarse en cálculos (use sus componentes)',
  NOT_FOUND: 'no tiene valor registrado para la fecha',
  NOT_APPROVED: 'tiene valor registrado para la fecha, pero no aprobado',
  EXAMPLE_ONLY: 'solo tiene valores de ejemplo para la fecha (no utilizables en cálculos)',
  EXPIRED: 'tiene versiones aprobadas, pero ninguna vigente para la fecha (vencida)',
};

export interface ValuedPeriod {
  effectiveFrom: Date;
  effectiveTo: Date | null;
  value: Decimal;
}

/**
 * Consistencia total ↔ componentes (cotización de cargo del empleador): en cada
 * fecha en que cambia algún componente dentro de la vigencia del total, si todos
 * los componentes tienen valor aprobado, su suma debe ser exactamente el total.
 * Los días sin todos los componentes no se evalúan (quedan pendientes).
 */
export function structureMismatches(total: ValuedPeriod, components: Record<string, ValuedPeriod[]>): Array<{ day: string; sum: string; total: string }> {
  const from = dayKey(total.effectiveFrom);
  const to = total.effectiveTo ? dayKey(total.effectiveTo) : '9999-12-31';
  const days = new Set([from]);
  for (const list of Object.values(components)) {
    for (const v of list) {
      const d = dayKey(v.effectiveFrom);
      if (d >= from && d <= to) days.add(d);
    }
  }
  const out: Array<{ day: string; sum: string; total: string }> = [];
  for (const day of [...days].sort()) {
    const values = Object.values(components).map((list) => list.find((v) => covers({ ...v, id: '', status: 'APPROVED', isExample: false }, day))?.value);
    if (values.some((v) => v === undefined)) continue;
    const sum = values.reduce((acc: Decimal, v) => acc.plus(v!), new Dec(0));
    if (!sum.equals(total.value)) out.push({ day, sum: sum.toString(), total: total.value.toString() });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Vigencias prolongadas: estado por parámetro y ámbito, y registro sin duplicados.
// ---------------------------------------------------------------------------

export interface StatusVersion extends VersionCandidate {
  version: number;
  numericValue: Decimal | null;
}

export type UpdateReason = 'SIN_VIGENTE' | 'VENCE' | 'BRECHA' | 'REVISION_ANUAL' | 'PERIODO_PENDIENTE' | 'BORRADORES';

export interface UpdateNeed { reason: UpdateReason; blocking: boolean; message: string }

const addDays = (day: string, n: number) => dayKey(new Date(utcDay(day).getTime() + n * 86400000));
const monthsBetween = (from: string, to: string) => {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  return (ty - fy) * 12 + (tm - fm) - (td < fd ? 1 : 0);
};
const lastDayOfMonth = (day: string) => dayKey(new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)));

/**
 * Estado de vigencia de un parámetro en una fecha: versión vigente, historial, versiones
 * futuras ya aprobadas y motivos por los que requiere actualización. Un valor de vigencia
 * prolongada sin término sigue rigiendo indefinidamente: no requiere actualización mensual.
 */
export function validityStatus<T extends StatusVersion>(
  def: { periodicity: 'DAILY' | 'MONTHLY' | 'RANGE'; nature: string; reviewAfterMonths: number | null },
  versions: T[],
  on: Date,
  warnDays = 60,
): { current: T | null; history: T[]; future: T[]; drafts: T[]; needsUpdate: UpdateNeed[] } {
  const day = dayKey(on);
  const approved = versions.filter((v) => v.status === 'APPROVED' && !v.isExample).sort((a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime());
  const sel = selectApproved(versions, on, def.periodicity);
  const current = 'version' in sel ? sel.version : null;
  const history = approved.filter((v) => v.effectiveTo && dayKey(v.effectiveTo) < day);
  const future = approved.filter((v) => dayKey(v.effectiveFrom) > day);
  const drafts = versions.filter((v) => v.status === 'DRAFT' && !v.isExample);
  const needs: UpdateNeed[] = [];
  if (!current) {
    needs.push({ reason: 'SIN_VIGENTE', blocking: true, message: 'sin versión aprobada vigente: el cálculo definitivo queda bloqueado' });
  } else if (def.periodicity === 'RANGE') {
    if (current.effectiveTo) {
      const next = addDays(dayKey(current.effectiveTo), 1);
      const successor = approved.find((v) => dayKey(v.effectiveFrom) === next);
      if (!successor && dayKey(current.effectiveTo) <= addDays(day, warnDays)) {
        needs.push({ reason: 'VENCE', blocking: false, message: `la versión v${current.version} termina el ${dayKey(current.effectiveTo)} sin versión siguiente aprobada${def.nature === 'GRADUAL' ? ' (registre el escalón siguiente)' : ' (si la norma no cambió, deje la vigencia abierta)'}` });
      }
    }
    if (def.nature === 'ANUAL' && def.reviewAfterMonths && !future.length && monthsBetween(dayKey(current.effectiveFrom), day) >= def.reviewAfterMonths) {
      needs.push({ reason: 'REVISION_ANUAL', blocking: false, message: `vigente desde ${dayKey(current.effectiveFrom)}: revise el reajuste anual (sigue rigiendo hasta aprobar el nuevo valor)` });
    }
  }
  // Brechas entre versiones aprobadas por rango (días sin valor entre una y la siguiente).
  if (def.periodicity === 'RANGE') {
    for (let i = 1; i < approved.length; i++) {
      const prev = approved[i - 1];
      if (prev.effectiveTo && addDays(dayKey(prev.effectiveTo), 1) < dayKey(approved[i].effectiveFrom) && dayKey(approved[i].effectiveFrom) > day) {
        needs.push({ reason: 'BRECHA', blocking: false, message: `sin valor entre ${addDays(dayKey(prev.effectiveTo), 1)} y ${addDays(dayKey(approved[i].effectiveFrom), -1)}` });
      }
    }
  }
  // UF: los topes del mes usan la UF del último día del período.
  if (def.periodicity === 'DAILY') {
    const eom = lastDayOfMonth(day);
    if (!approved.some((v) => dayKey(v.effectiveFrom) === eom)) needs.push({ reason: 'PERIODO_PENDIENTE', blocking: false, message: `falta el valor aprobado al ${eom} (último día del período, usado en los topes imponibles)` });
  }
  if (drafts.length) needs.push({ reason: 'BORRADORES', blocking: false, message: `${drafts.length} borrador(es) pendiente(s) de verificación y aprobación` });
  return { current, history, future, drafts, needsUpdate: needs };
}

/**
 * Registro sin duplicados (vigencia prolongada): un valor idéntico al de la versión aprobada que
 * ya rige en la fecha, o que la continúa sin interrupción, no crea otra versión: la vigente sigue
 * aplicándose (o se extiende su término).
 */
export function assertNotDuplicate(
  periodicity: 'DAILY' | 'MONTHLY' | 'RANGE',
  approved: Array<StatusVersion>,
  value: Decimal | null,
  from: Date,
) {
  if (periodicity !== 'RANGE' || value === null) return;
  const day = dayKey(from);
  const live = approved.filter((v) => v.status === 'APPROVED' && !v.isExample && v.numericValue !== null);
  const covering = live.find((v) => dayKey(v.effectiveFrom) <= day && (!v.effectiveTo || dayKey(v.effectiveTo) >= day));
  if (covering && covering.numericValue!.equals(value)) {
    throw new LegalParameterRuleError(`El valor ${value.toString()} ya está vigente en la versión v${covering.version} desde ${dayKey(covering.effectiveFrom)}${covering.effectiveTo ? ` hasta ${dayKey(covering.effectiveTo)}` : ' (vigencia abierta)'}: no se registra de nuevo`);
  }
  const previous = live.find((v) => v.effectiveTo && addDays(dayKey(v.effectiveTo), 1) === day);
  if (previous && previous.numericValue!.equals(value)) {
    throw new LegalParameterRuleError(`El valor ${value.toString()} es el mismo de la versión v${previous.version}, que termina el día anterior: extienda su vigencia en lugar de duplicarla`);
  }
}
