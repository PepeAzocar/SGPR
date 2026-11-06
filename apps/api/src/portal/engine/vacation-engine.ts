import { addYears, type Day, minDay, monthsAndDays, round2 } from './days.js';

/**
 * Motor del feriado legal (Código del Trabajo, arts. 67 a 76). Funciones puras: reciben los datos
 * oficiales ya leídos (contratos, normas versionadas, movimientos aprobados y solicitudes) y derivan
 * los saldos. Ningún saldo se almacena: siempre se reconstruye desde registros inmutables.
 */
export interface VacationNorms {
  baseDays: number;          // art. 67 inc. 1 (15)
  extremeZoneDays: number;   // art. 67 inc. 2 (20)
  progThresholdYears: number; // art. 68 (10)
  progEveryYears: number;    // art. 68 (3)
  progMaxPreviousYears: number; // art. 68 (10)
  proportionalMonths: number; // art. 73 inc. 3 (12)
}

export interface Annuality {
  index: number;
  from: Day;            // inicio de la anualidad
  to: Day;              // último día de la anualidad
  acquiredOn: Day;      // día en que se adquiere el derecho (aniversario)
  baseDays: number;
  progressiveDays: number;
  totalDays: number;
  status: 'ADQUIRIDA' | 'EN_CURSO';
}

/** Días de feriado progresivo de la anualidad que se completa con `yearsWithEmployer` años de servicio. */
export function progressiveDays(yearsWithEmployer: number, previousYears: number, n: VacationNorms): number {
  const prev = Math.floor(Math.min(Math.max(previousYears, 0), n.progMaxPreviousYears));
  const total = yearsWithEmployer + prev;
  if (total < n.progThresholdYears) return 0;
  return Math.floor((total - n.progThresholdYears) / n.progEveryYears);
}

/**
 * Anualidades desde la fecha de referencia (ingreso o antigüedad reconocida) hasta `asOf`, acotadas por
 * el término del contrato. La anualidad en curso se informa para calcular el saldo devengado.
 */
export function annualities(reference: Day, asOf: Day, contractEnd: Day | null, previousYears: number, n: VacationNorms, extremeZone: boolean): Annuality[] {
  const limit = contractEnd ? minDay(asOf, contractEnd) : asOf;
  const base = extremeZone ? n.extremeZoneDays : n.baseDays;
  const out: Annuality[] = [];
  for (let i = 1; i < 200; i++) {
    const from = addYears(reference, i - 1);
    if (from > limit) break;
    const acquiredOn = addYears(reference, i);
    const to = addYearsMinusOne(reference, i);
    const prog = progressiveDays(i, previousYears, n);
    out.push({ index: i, from, to, acquiredOn, baseDays: base, progressiveDays: prog, totalDays: base + prog, status: acquiredOn <= limit ? 'ADQUIRIDA' : 'EN_CURSO' });
  }
  return out;
}
function addYearsMinusOne(reference: Day, i: number): Day {
  const next = addYears(reference, i);
  const d = new Date(`${next}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** Feriado proporcional devengado en la anualidad en curso: días anuales / 12 por mes y treintavos por día. */
export function proportional(from: Day, untilExclusive: Day, annualDays: number, n: VacationNorms): number {
  const { months, days } = monthsAndDays(from, untilExclusive);
  return round2((annualDays / n.proportionalMonths) * (months + days / 30));
}

export interface Consumption {
  id: string;
  number: string;
  startDate: Day;
  endDate: Day;
  businessDays: number;
  status: 'APROBADA' | 'ENVIADA' | 'OBSERVADA';
  /** Días hábiles de la solicitud aprobada transcurridos hasta ayer (disfrutados). */
  elapsedBusinessDays: number;
}

export interface Adjustment { days: number; kind: string; effectiveDate: Day }

export interface ImputationPart { bucket: string; annuality: number | null; days: number; anticipated: boolean }

export interface VacationBalance {
  referenceDate: Day;
  asOf: Day;
  previousYears: number;
  annualities: Array<Annuality & { usedDays: number; remainingDays: number }>;
  acquired: number;            // derecho adquirido (anualidades cumplidas + ajustes aprobados)
  progressiveAcquired: number; // parte progresiva del derecho adquirido
  adjustments: number;
  accrued: number;             // saldo devengado de la anualidad en curso (proporcional)
  enjoyed: number;             // días disfrutados (aprobados y transcurridos)
  committed: number;           // días comprometidos (aprobados, aún no transcurridos)
  inRequest: number;           // días en solicitudes pendientes de resolución
  advanced: number;            // días anticipados (usados por sobre el derecho adquirido)
  available: number;           // derecho adquirido − disfrutados − comprometidos − en solicitud
  advanceCapacity: number;     // días que aún podrían anticiparse (devengado − anticipado)
  accumulatedPeriods: number;  // anualidades adquiridas con saldo
  warnings: string[];
}

/** Buckets FIFO: ajustes/saldo inicial (más antiguo), luego cada anualidad adquirida (base y progresivo). */
function buckets(annual: Annuality[], adjustmentsTotal: number) {
  const list: Array<{ bucket: string; annuality: number | null; days: number }> = [];
  if (adjustmentsTotal > 0) list.push({ bucket: 'SALDO_INICIAL_Y_AJUSTES', annuality: null, days: adjustmentsTotal });
  for (const a of annual.filter((x) => x.status === 'ADQUIRIDA')) {
    list.push({ bucket: 'BASE', annuality: a.index, days: a.baseDays });
    if (a.progressiveDays > 0) list.push({ bucket: 'PROGRESIVO', annuality: a.index, days: a.progressiveDays });
  }
  return list;
}

/** Imputa `days` a los buckets en orden, después de `alreadyUsed` días; lo que exceda queda como anticipado. */
export function imputeFifo(annual: Annuality[], adjustmentsTotal: number, alreadyUsed: number, days: number): ImputationPart[] {
  const parts: ImputationPart[] = [];
  let skip = Math.max(alreadyUsed + Math.min(adjustmentsTotal, 0) * -1, 0);
  let pending = days;
  for (const b of buckets(annual, Math.max(adjustmentsTotal, 0))) {
    if (pending <= 0) break;
    const free = Math.max(b.days - skip, 0);
    skip = Math.max(skip - b.days, 0);
    if (free <= 0) continue;
    const take = Math.min(free, pending);
    parts.push({ bucket: b.bucket, annuality: b.annuality, days: round2(take), anticipated: false });
    pending = round2(pending - take);
  }
  if (pending > 0) {
    const current = annual.find((a) => a.status === 'EN_CURSO');
    parts.push({ bucket: 'ANTICIPADO', annuality: current?.index ?? null, days: round2(pending), anticipated: true });
  }
  return parts;
}

export function computeBalance(input: {
  reference: Day; asOf: Day; contractEnd: Day | null; previousYears: number; norms: VacationNorms; extremeZone: boolean;
  consumptions: Consumption[]; adjustments: Adjustment[];
}): VacationBalance {
  const { reference, asOf, contractEnd, previousYears, norms } = input;
  const annual = annualities(reference, asOf, contractEnd, previousYears, norms, input.extremeZone);
  const acquiredAnnual = annual.filter((a) => a.status === 'ADQUIRIDA');
  const adjustments = round2(input.adjustments.reduce((s, a) => s + a.days, 0));
  const acquired = round2(acquiredAnnual.reduce((s, a) => s + a.totalDays, 0) + adjustments);
  const progressiveAcquired = acquiredAnnual.reduce((s, a) => s + a.progressiveDays, 0);
  const current = annual.find((a) => a.status === 'EN_CURSO');
  const limit = contractEnd && contractEnd < asOf ? contractEnd : asOf;
  const accrued = current ? proportional(current.from, nextDay(limit), current.totalDays, norms) : 0;

  const approved = input.consumptions.filter((c) => c.status === 'APROBADA');
  const pending = input.consumptions.filter((c) => c.status !== 'APROBADA');
  const used = round2(approved.reduce((s, c) => s + c.businessDays, 0));
  const enjoyed = round2(approved.reduce((s, c) => s + Math.min(c.elapsedBusinessDays, c.businessDays), 0));
  const committed = round2(used - enjoyed);
  const inRequest = round2(pending.reduce((s, c) => s + c.businessDays, 0));
  const advanced = round2(Math.max(used - acquired, 0));
  const available = round2(acquired - used - inRequest);

  // Saldo por anualidad (FIFO): para informar acumulación (art. 70) y la imputación de cada solicitud.
  let toConsume = Math.max(used - Math.max(adjustments, 0), 0) + Math.max(-adjustments, 0);
  const rows = annual.map((a) => {
    if (a.status !== 'ADQUIRIDA') return { ...a, usedDays: 0, remainingDays: 0 };
    const take = Math.min(a.totalDays, toConsume);
    toConsume = round2(toConsume - take);
    return { ...a, usedDays: round2(take), remainingDays: round2(a.totalDays - take) };
  });
  const accumulatedPeriods = rows.filter((r) => r.status === 'ADQUIRIDA' && r.remainingDays > 0).length;

  const warnings: string[] = [];
  if (accumulatedPeriods >= 2) warnings.push(`Tienes ${accumulatedPeriods} períodos de vacaciones acumulados. La ley permite acumular hasta dos; conversa con tu empleador para programar al menos el más antiguo. Tus días no se pierden.`);
  if (available < 0) warnings.push('Tienes días anticipados: se descontarán de las vacaciones que adquieras al cumplir tu próxima anualidad.');
  return {
    referenceDate: reference, asOf, previousYears, annualities: rows, acquired, progressiveAcquired, adjustments, accrued,
    enjoyed, committed, inRequest, advanced, available, advanceCapacity: round2(Math.max(accrued - advanced, 0)), accumulatedPeriods, warnings,
  };
}

function nextDay(d: Day): Day {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
}

/** Proyección del saldo a una fecha futura (p. ej. inicio de una solicitud o término del contrato). */
export function projectedAt(input: Parameters<typeof computeBalance>[0], at: Day) {
  const b = computeBalance({ ...input, asOf: at });
  return round2(b.acquired + b.accrued - b.enjoyed - b.committed - b.inRequest);
}
