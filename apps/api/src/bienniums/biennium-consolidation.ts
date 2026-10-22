/**
 * BIE-002 — Consolidación de la experiencia reconocida y determinación de bienios.
 *
 * Períodos: contratos de la empresa (históricos y vigentes, incorporados automáticamente) y
 * antecedentes de otras instituciones APROBADOS. Se unen sin duplicar días superpuestos; un
 * bienio se completa cada `daysPerBiennium` días consolidados, hasta `maxBienniums`. Un
 * período abierto (contrato vigente) proyecta los cumplimientos futuros mientras siga
 * vigente: así el siguiente bienio rige en su fecha sin registros mensuales.
 */
export type Day = string; // AAAA-MM-DD

export interface ServicePeriod { from: Day; to: Day | null; source: 'CONTRATO' | 'ANTECEDENTE'; ref: string; label: string }
export interface Policy { maxBienniums: number; daysPerBiennium: number }
export interface Completion { biennium: number; date: Day; days: number }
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

/** Resumen para la pantalla: períodos consolidados, días, bienios a la fecha y próximo cumplimiento. */
export function summary(periods: ServicePeriod[], policy: Policy, on: Day) {
  const merged = mergePeriods(periods);
  const total = daysUpTo(merged, on);
  const done = completions(merged, policy);
  const reached = done.filter((c) => c.date <= on);
  const rawGross = periods.reduce((s, p) => s + spanDays(p.from, p.to === null || p.to > on ? on : p.to), 0);
  return {
    merged, consolidatedDays: total, grossDays: rawGross, overlappingDays: Math.max(0, rawGross - total),
    bienniums: reached.length ? reached[reached.length - 1].biennium : 0,
    lastCompletion: reached[reached.length - 1] ?? null,
    next: done.find((c) => c.date > on) ?? null,
    completions: done,
    maxReached: reached.length >= policy.maxBienniums,
  };
}
