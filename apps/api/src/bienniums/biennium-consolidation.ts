/**
 * BIE-002 — Consolidación de la experiencia reconocida y determinación de bienios.
 *
 * Períodos: contratos de la empresa (históricos y vigentes, incorporados automáticamente) y
 * antecedentes de otras instituciones APROBADOS. Se unen sin duplicar días superpuestos; un
 * bienio se completa cada `daysPerBiennium` días consolidados, hasta `maxBienniums`. Un
 * período abierto (contrato vigente) proyecta los cumplimientos futuros mientras siga
 * vigente: así el siguiente bienio rige en su fecha sin registros mensuales.
 *
 * BIE-005 — Integridad cronológica: las lagunas entre períodos son válidas y no se cuentan;
 * los traslapos (también entre instituciones distintas o con contratos de la empresa) se
 * informan registro a registro con sus días, se conservan como antecedentes y se cuentan
 * una sola vez; un período que termina antes de comenzar es incoherente y no se cuenta.
 */
export type Day = string; // AAAA-MM-DD

export interface ServicePeriod { from: Day; to: Day | null; source: 'CONTRATO' | 'ANTECEDENTE'; ref: string; label: string }
export interface Policy { maxBienniums: number; daysPerBiennium: number }
export interface Completion { biennium: number; date: Day; days: number }
export interface PeriodRef { source: ServicePeriod['source']; ref: string; label: string; from: Day; to: Day | null }
export interface Overlap { a: PeriodRef; b: PeriodRef; from: Day; to: Day | null; days: number }
export interface Gap { from: Day; to: Day; days: number }
export interface BienniumSegment { biennium: number; from: Day; to: Day | null; completedOn: Day | null; days: number }

const MS = 86_400_000;
const toTime = (d: Day) => Date.parse(`${d}T00:00:00.000Z`);
const toDay = (t: number) => new Date(t).toISOString().slice(0, 10);
export const addDays = (d: Day, n: number) => toDay(toTime(d) + n * MS);
/** Días calendario de un tramo (desde y hasta inclusive). */
export const spanDays = (from: Day, to: Day) => Math.round((toTime(to) - toTime(from)) / MS) + 1;

/** Unión de períodos (sin superposición ni contigüidad duplicada), ordenada. */
export function mergePeriods(periods: Array<{ from: Day; to: Day | null }>): Array<{ from: Day; to: Day | null }> {
  const sorted = [...periods].filter((p) => p.to === null || p.to >= p.from).sort((a, b) => (a.from < b.from ? -1 : 1));
  const out: Array<{ from: Day; to: Day | null }> = [];
  for (const p of sorted) {
    const last = out[out.length - 1];
    if (last && (last.to === null || addDays(last.to, 1) >= p.from)) {
      if (last.to !== null && (p.to === null || p.to > last.to)) last.to = p.to;
    } else out.push({ from: p.from, to: p.to });
  }
  return out;
}

/** Días consolidados hasta la fecha (inclusive). */
export function daysUpTo(merged: Array<{ from: Day; to: Day | null }>, on: Day): number {
  return merged.reduce((s, p) => {
    if (p.from > on) return s;
    const end = p.to === null || p.to > on ? on : p.to;
    return s + spanDays(p.from, end);
  }, 0);
}

/** Fechas en que se completa cada bienio (1..max), según los períodos consolidados. */
export function completions(merged: Array<{ from: Day; to: Day | null }>, policy: Policy): Completion[] {
  const out: Completion[] = [];
  let acc = 0;
  let next = 1;
  for (const p of merged) {
    const len = p.to === null ? Number.POSITIVE_INFINITY : spanDays(p.from, p.to);
    while (next <= policy.maxBienniums && acc + len >= next * policy.daysPerBiennium) {
      const offset = next * policy.daysPerBiennium - acc; // día N del período (1-based)
      out.push({ biennium: next, date: addDays(p.from, offset - 1), days: next * policy.daysPerBiennium });
      next++;
    }
    if (len === Number.POSITIVE_INFINITY) break;
    acc += len;
  }
  return out;
}

/**
 * Tramos a integrar en BIE: bienio 0 desde el primer servicio; cada bienio desde el día de su
 * cumplimiento hasta el día anterior al siguiente; el último queda vigente.
 */
export function bienniumSegments(periods: ServicePeriod[], policy: Policy): BienniumSegment[] {
  const merged = mergePeriods(periods);
  if (!merged.length) return [];
  const done = completions(merged, policy);
  const segs: BienniumSegment[] = [];
  const starts = [{ biennium: 0, date: merged[0].from, days: 0 }, ...done];
  for (let i = 0; i < starts.length; i++) {
    const s = starts[i], n = starts[i + 1];
    segs.push({ biennium: s.biennium, from: s.date, to: n ? addDays(n.date, -1) : null, completedOn: s.biennium ? s.date : null, days: s.days });
  }
  return segs;
}

const refOf = (p: ServicePeriod): PeriodRef => ({ source: p.source, ref: p.ref, label: p.label, from: p.from, to: p.to });
const valid = (p: { from: Day; to: Day | null }) => p.to === null || p.to >= p.from;

/** Períodos incoherentes (terminan antes de comenzar): no se consolidan. */
export const invalidPeriods = (periods: ServicePeriod[]) => periods.filter((p) => !valid(p)).map(refOf);

/**
 * Traslapos exactos entre pares de períodos del colaborador: registros, tramo común y días
 * comunes (un tramo abierto se cuenta hasta `on`). Estos días se cuentan una sola vez.
 */
export function overlaps(periods: ServicePeriod[], on: Day): Overlap[] {
  const ok = periods.filter(valid);
  const out: Overlap[] = [];
  for (let i = 0; i < ok.length; i++) {
    for (let j = i + 1; j < ok.length; j++) {
      const a = ok[i], b = ok[j];
      const from = a.from > b.from ? a.from : b.from;
      const to = a.to === null ? b.to : b.to === null ? a.to : a.to < b.to ? a.to : b.to;
      if (to !== null && to < from) continue;
      const until = to === null || to > on ? on : to;
      out.push({ a: refOf(a), b: refOf(b), from, to, days: until < from ? 0 : spanDays(from, until) });
    }
  }
  return out.sort((x, y) => (x.from < y.from ? -1 : 1));
}

/** Lagunas entre períodos consolidados (válidas: no se cuentan como experiencia). */
export function gaps(merged: Array<{ from: Day; to: Day | null }>): Gap[] {
  const out: Gap[] = [];
  for (let i = 1; i < merged.length; i++) {
    const prevEnd = merged[i - 1].to!;
    const from = addDays(prevEnd, 1), to = addDays(merged[i].from, -1);
    if (to >= from) out.push({ from, to, days: spanDays(from, to) });
  }
  return out;
}

/** Resumen para la pantalla: períodos consolidados, días, bienios a la fecha y próximo cumplimiento. */
export function summary(periods: ServicePeriod[], policy: Policy, on: Day) {
  const merged = mergePeriods(periods);
  const total = daysUpTo(merged, on);
  const done = completions(merged, policy);
  const reached = done.filter((c) => c.date <= on);
  const rawGross = periods.filter(valid).reduce((s, p) => (p.from > on ? s : s + spanDays(p.from, p.to === null || p.to > on ? on : p.to)), 0);
  return {
    merged, consolidatedDays: total, grossDays: rawGross, overlappingDays: Math.max(0, rawGross - total),
    bienniums: reached.length ? reached[reached.length - 1].biennium : 0,
    lastCompletion: reached[reached.length - 1] ?? null,
    next: done.find((c) => c.date > on) ?? null,
    completions: done,
    maxReached: reached.length >= policy.maxBienniums,
    overlaps: overlaps(periods, on), gaps: gaps(merged), invalid: invalidPeriods(periods),
  };
}
