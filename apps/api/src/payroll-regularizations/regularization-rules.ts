import { BadRequestException } from '@nestjs/common';
import { addDays, type Day } from '../employee-afp/afp-rules.js';

export type SourceType = 'EMPLOYEE_AFP' | 'HEALTH_AFFILIATION' | 'PENSION_SAVING';
export type Category = 'AFP' | 'SALUD' | 'APV' | 'COTIZACION_VOLUNTARIA';

/** Último día del mes de un día civil. */
export const monthEnd = (d: Day): Day => new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 0)).toISOString().slice(0, 10);

/** La regularización opera por meses completos: es la unidad de la nómina. */
export function assertWholeMonths(from: Day, to: Day | null) {
  if (from.slice(8) !== '01') throw new BadRequestException('«Desde» debe ser el primer día de un mes');
  if (to && to !== monthEnd(to)) throw new BadRequestException('«Hasta» debe ser el último día de un mes');
  if (to && to < from) throw new BadRequestException('«Hasta» no puede ser anterior a «Desde»');
}

export const monthsOld = (from: Day, today: Day) =>
  Math.max(0, (Number(today.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(today.slice(5, 7)) - Number(from.slice(5, 7)));

export interface AntiquityPolicy { warnMonths: number; blockMonths: number | null; legalReference: string | null; validated: boolean }

/** Antigüedad frente a la política parametrizada: bloquea, exige reconocimiento o no objeta. */
export function antiquityLevel(months: number, p: AntiquityPolicy): 'OK' | 'ADVERTENCIA' | 'BLOQUEADA' {
  if (p.blockMonths !== null && months > p.blockMonths) return 'BLOQUEADA';
  return months >= p.warnMonths ? 'ADVERTENCIA' : 'OK';
}

export interface Tramo { from: Day; to: Day | null }

/** Divide la vigencia: lo anterior y lo posterior al rango conservan sus valores. */
export function splitRange(r: Tramo, from: Day, to: Day | null) {
  if (from < r.from) throw new BadRequestException('El período pedido comienza antes de la vigencia del registro');
  if (r.to && from > r.to) throw new BadRequestException('El período pedido comienza después de la vigencia del registro');
  if (r.to && to && to > r.to) throw new BadRequestException('El período pedido termina después de la vigencia del registro');
  const end = to ?? r.to;
  return {
    head: from > r.from ? { from: r.from, to: addDays(from, -1) } : null,
    target: { from, to: end },
    tail: end && (r.to === null || end < r.to) ? { from: addDays(end, 1), to: r.to } : null,
  };
}

/**
 * La diferencia de remuneración es lo que cambia la liquidación; lo pendiente es lo que falta
 * mover realmente, descontando lo pagado y lo ya en curso. Se calculan y se guardan por separado.
 */
export function reconcileAmounts(diff: number, pagos: Array<{ status: string; amount: number; confirmed: number | null }>, receivable: number) {
  const vivos = pagos.filter((p) => p.status !== 'REJECTED');
  const pagado = vivos.filter((p) => p.status === 'PAID').reduce((t, p) => t + (p.confirmed ?? p.amount), 0);
  const enProceso = vivos.filter((p) => p.status !== 'PAID').reduce((t, p) => t + p.amount, 0);
  const aPagar = Math.max(diff, 0);
  return {
    diferenciaRemuneracion: diff, pagado, enProceso,
    pendientePago: Math.max(aPagar - pagado - enProceso, 0),
    pendienteRecuperacion: diff < 0 ? receivable : 0,
    excedente: Math.max(pagado + enProceso - aPagar, 0),
  };
}

/** Campos que cada tipo admite; el resto de la solicitud se rechaza. */
export const ALLOWED: Record<SourceType, readonly string[]> = {
  EMPLOYEE_AFP: ['afpId', 'fundType', 'additionalContributionPct'],
  HEALTH_AFFILIATION: ['healthInstitutionId', 'planUfValue'],
  PENSION_SAVING: ['institutionId', 'taxRegime', 'contributionMode', 'amount', 'percentage', 'currency', 'fundType'],
};

/** Valores propuestos que realmente difieren de los vigentes. */
export function changedValues(type: SourceType, before: Record<string, unknown>, proposed: Record<string, unknown>) {
  const extra = Object.keys(proposed).filter((k) => !ALLOWED[type].includes(k));
  if (extra.length) throw new BadRequestException(`Campos no regularizables: ${extra.join(', ')}`);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(proposed)) if ((v ?? null) !== (before[k] ?? null)) out[k] = v ?? null;
  if (!Object.keys(out).length) throw new BadRequestException('La propuesta no cambia ningún valor');
  return out;
}
