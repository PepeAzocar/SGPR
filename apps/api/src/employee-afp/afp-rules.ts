import { BadRequestException } from '@nestjs/common';

/**
 * Reglas puras del historial AFP (sin base de datos), probadas en afp-rules.spec.ts.
 *
 * Las fechas de afiliación son fechas civiles (sin hora ni zona horaria): se reciben como
 * AAAA-MM-DD (o DD-MM-AAAA), se guardan a las 00:00 UTC y se devuelven y muestran con el mismo
 * día, mes y año ingresados. Nunca se reemplazan por la fecha del servidor.
 */
export type Day = string; // AAAA-MM-DD

const DAY_MS = 86_400_000;
export const MIN_YEAR = 1900;
export const MAX_YEAR = 2200;

export const dayOf = (d: Date): Day => d.toISOString().slice(0, 10);
export const toDate = (d: Day): Date => new Date(`${d}T00:00:00.000Z`);
export const addDays = (d: Day, n: number): Day => dayOf(new Date(toDate(d).getTime() + n * DAY_MS));
export const fmt = (d: Day | null) => (d ? `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}` : 'vigente');

/** Convierte la fecha ingresada en un día civil exacto, o rechaza el valor (nunca lo "corrige"). */
export function parseDay(value: unknown, label: string): Day {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new BadRequestException(`${label}: fecha inválida`);
    value = value.toISOString();
  }
  if (typeof value !== 'string' || !value.trim()) throw new BadRequestException(`${label}: la fecha es obligatoria`);
  const v = value.trim();
  let y: number, m: number, d: number;
  let mt = /^(\d{4})-(\d{2})-(\d{2})(?:T00:00(?::00(?:\.000)?)?Z?)?$/.exec(v);
  if (mt) [y, m, d] = [Number(mt[1]), Number(mt[2]), Number(mt[3])];
  else if ((mt = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(v))) [d, m, y] = [Number(mt[1]), Number(mt[2]), Number(mt[3])];
  else throw new BadRequestException(`${label}: formato no reconocido (use AAAA-MM-DD o DD-MM-AAAA)`);
  const day = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  if (m < 1 || m > 12 || dayOf(toDate(day)) !== day) throw new BadRequestException(`${label}: ${fmt(day)} no es una fecha del calendario`);
  if (y < MIN_YEAR || y > MAX_YEAR) throw new BadRequestException(`${label}: el año ${y} está fuera del rango admitido (${MIN_YEAR}-${MAX_YEAR})`);
  return day;
}

export interface AfpDates { affiliationDate: Day; afpJoinDate: Day; effectiveFrom: Day; effectiveTo: Day | null }

/** Orden cronológico de las tres fechas y de la vigencia. Devuelve los errores (vacío si es coherente). */
export function chronologyErrors(d: AfpDates, today: Day): string[] {
  const e: string[] = [];
  if (d.affiliationDate > today) e.push(`La fecha de afiliación al sistema (${fmt(d.affiliationDate)}) no puede ser futura`);
  if (d.afpJoinDate > today) e.push(`La fecha de incorporación a esta AFP (${fmt(d.afpJoinDate)}) no puede ser futura`);
  if (d.afpJoinDate < d.affiliationDate) e.push(`La incorporación a esta AFP (${fmt(d.afpJoinDate)}) no puede ser anterior a la afiliación al sistema (${fmt(d.affiliationDate)})`);
  if (d.effectiveFrom < d.afpJoinDate) e.push(`«Vigente desde» (${fmt(d.effectiveFrom)}) no puede ser anterior a la incorporación a esta AFP (${fmt(d.afpJoinDate)})`);
  if (d.effectiveTo && d.effectiveTo < d.effectiveFrom) e.push(`«Vigente hasta» (${fmt(d.effectiveTo)}) no puede ser anterior a «Vigente desde» (${fmt(d.effectiveFrom)})`);
  return e;
}

export interface Interval { id: string; from: Day; to: Day | null }
export const intersects = (a: { from: Day; to: Day | null }, b: { from: Day; to: Day | null }) => a.from <= (b.to ?? '9999-12-31') && b.from <= (a.to ?? '9999-12-31');

/** Registros válidos que se superponen con la vigencia propuesta. */
export const overlapping = (candidate: Interval, others: Interval[]) => others.filter((o) => o.id !== candidate.id && intersects(candidate, o));

/** Períodos (AAAA-MM) con liquidación cerrada que caen dentro de una vigencia. */
export function closedPeriodsIn(range: { from: Day; to: Day | null }, closed: Array<{ year: number; month: number }>) {
  return closed
    .map((p) => ({ ...p, first: `${p.year}-${String(p.month).padStart(2, '0')}-01`, last: addDays(`${p.month === 12 ? p.year + 1 : p.year}-${String(p.month === 12 ? 1 : p.month + 1).padStart(2, '0')}-01`, -1) }))
    .filter((p) => intersects({ from: p.first, to: p.last }, range))
    .map((p) => `${p.year}-${String(p.month).padStart(2, '0')}`);
}

/** Anomalías de un registro existente (informe de integridad; no modifica nada). */
export function recordIssues(r: { affiliationDate: Date; afpJoinDate: Date; effectiveFrom: Date; effectiveTo: Date | null; status: string; afpCommissionPct: unknown; mandatoryContributionPct: unknown; fundType: string | null }, today: Day): string[] {
  const out: string[] = [];
  const hasTime = (d: Date | null) => !!d && d.getTime() % DAY_MS !== 0;
  for (const [k, v] of [['afiliación', r.affiliationDate], ['incorporación', r.afpJoinDate], ['vigente desde', r.effectiveFrom], ['vigente hasta', r.effectiveTo]] as const) {
    if (hasTime(v)) out.push(`La fecha de ${k} tiene hora (${v!.toISOString()}): no es una fecha civil exacta`);
    if (v && (v.getUTCFullYear() < MIN_YEAR || v.getUTCFullYear() > MAX_YEAR)) out.push(`La fecha de ${k} tiene un año fuera de rango (${v.getUTCFullYear()})`);
  }
  const d = { affiliationDate: dayOf(r.affiliationDate), afpJoinDate: dayOf(r.afpJoinDate), effectiveFrom: dayOf(r.effectiveFrom), effectiveTo: r.effectiveTo ? dayOf(r.effectiveTo) : null };
  out.push(...chronologyErrors(d, today));
  if (r.status === 'ACTIVE' && d.effectiveTo && d.effectiveTo < today) out.push(`Figura ACTIVA pero su vigencia terminó el ${fmt(d.effectiveTo)}`);
  if (r.status === 'FINISHED' && !d.effectiveTo) out.push('Figura FINALIZADA sin fecha de término');
  if (r.afpCommissionPct === null || Number(r.afpCommissionPct) === 0) out.push('Comisión AFP vacía o en 0 %');
  if (r.mandatoryContributionPct === null) out.push('Cotización obligatoria vacía');
  if (!r.fundType) out.push('Tipo de fondo no informado');
  return out;
}
