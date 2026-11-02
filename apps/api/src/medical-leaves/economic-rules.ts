/**
 * LM-8 — Reglas económicas puras del Control Económico y Reembolsos (sin acceso a la base):
 * saldos por componente del importe, clasificación de aportes empresariales según el catálogo
 * versionado sin duplicar importes y vencimiento de cobro parametrizado. Todo se calcula en
 * centavos enteros (pesos chilenos con dos decimales) para evitar errores de precisión.
 */

export const COMPONENTS = ['PRINCIPAL', 'COTIZACIONES', 'REAJUSTES', 'INTERESES', 'OTRO'] as const;
export type Component = (typeof COMPONENTS)[number];
export const cents = (n: unknown) => Math.round(Number(n ?? 0) * 100);
export const pesos = (c: number) => c / 100;

type Movement = { id?: string; type: string; amount: unknown; component?: string | null; reversesId?: string | null };
const comp = (e: Movement) => (e.component || 'PRINCIPAL') as Component;
/** Movimiento del componente principal (las reglas LM-3..LM-7 se aplican solo a él). */
export const isPrincipal = (e: Movement) => comp(e) === 'PRINCIPAL';

/**
 * Saldos de los componentes distintos del principal (cotizaciones, reajustes, intereses, otros):
 * cada uno solo se recupera contra lo reconocido de ese mismo componente.
 */
export function componentBalances(entries: Movement[]) {
  const out: Record<string, { recognized: number; recovered: number; pending: number; excess: number }> = {};
  for (const c of COMPONENTS.filter((x) => x !== 'PRINCIPAL')) {
    const of = (types: string[]) => entries.filter((e) => comp(e) === c && types.includes(e.type)).reduce((a, e) => a + cents(e.amount), 0);
    const recognized = of(['RECONOCIMIENTO', 'AJUSTE']) - of(['RECHAZO']);
    const recovered = of(['RECUPERACION', 'REGULARIZACION']);
    if (!recognized && !recovered) continue;
    out[c] = { recognized: pesos(recognized), recovered: pesos(recovered), pending: pesos(Math.max(0, recognized - recovered)), excess: pesos(Math.max(0, recovered - recognized)) };
  }
  return out;
}

export type CatalogVersion = {
  typeCode: string; economicCategory: string; dimension: string | null; payrollConceptCodes: string[]; staffCategoryIds: string[];
  effectiveFrom: string; effectiveTo: string | null; status: string; typeActive: boolean;
};
/** Importe de aporte efectivo (pagado o devengado) con su origen: Nómina o comprobante. */
export type ContributionSource = {
  key: string; state: 'PAGADO' | 'DEVENGADO'; category: string; amount: number; conceptCode?: string | null; typeCode?: string | null;
  /** Complemento de Nómina: proporción imputable a otras diferencias (brecha) según LM-7. */
  otherShare?: number;
};

/** Versiones aplicables a una fecha (y estamento, si la versión lo restringe). */
export function applicable(versions: CatalogVersion[], on: string, staffCategoryId?: string | null) {
  return versions.filter((v) => v.status !== 'INACTIVA' && v.effectiveFrom <= on && (!v.effectiveTo || v.effectiveTo >= on)
    && (!v.staffCategoryIds.length || (!!staffCategoryId && v.staffCategoryIds.includes(staffCategoryId))));
}

/**
 * Clasifica cada importe de aporte una sola vez. Un importe puede corresponder a dos tipos del
 * catálogo cuando son dimensiones del mismo complemento (APE-03 tope / APE-02 brecha): se reparte
 * en la proporción de la brecha cubierta y la suma de las partes es exactamente el importe. Si un
 * importe calza con varios tipos sin dimensión, se imputa al primero (por código) y se informa la
 * clasificación múltiple. Invariante: Σ tipos + sin clasificar = Σ importes.
 */
export function classifyContributions(sources: ContributionSource[], versions: CatalogVersion[]) {
  const byType = new Map<string, { paid: number; accrued: number; sources: string[] }>();
  const add = (code: string, s: ContributionSource, c: number) => {
    const t = byType.get(code) ?? { paid: 0, accrued: 0, sources: [] };
    if (s.state === 'PAGADO') t.paid += c; else t.accrued += c;
    if (!t.sources.includes(s.key)) t.sources.push(s.key);
    byType.set(code, t);
  };
  const multi: { key: string; types: string[]; assignedTo: string }[] = [];
  let unclassifiedPaid = 0, unclassifiedAccrued = 0, totalPaid = 0, totalAccrued = 0;
  for (const s of sources) {
    const c = cents(s.amount);
    if (s.state === 'PAGADO') totalPaid += c; else totalAccrued += c;
    if (s.typeCode) { add(s.typeCode, s, c); continue; }
    const byConcept = s.conceptCode ? versions.filter((v) => v.payrollConceptCodes.includes(s.conceptCode!)) : [];
    // Sin concepto de Nómina: por naturaleza, prefiriendo los tipos que no son dimensión de un complemento.
    const byCategory = versions.filter((v) => v.economicCategory === s.category), plain = byCategory.filter((v) => !v.dimension);
    const candidates = (byConcept.length ? byConcept : plain.length ? plain : byCategory).sort((a, b) => a.typeCode.localeCompare(b.typeCode));
    const tope = candidates.find((v) => v.dimension === 'TOPE'), gap = candidates.find((v) => v.dimension === 'BRECHA');
    if (tope && gap) {
      const share = Math.min(1, Math.max(0, s.otherShare ?? 0));
      const gapCents = Math.round(c * share);
      if (c - gapCents) add(tope.typeCode, s, c - gapCents);
      if (gapCents) add(gap.typeCode, s, gapCents);
      continue;
    }
    const chosen = candidates.find((v) => v.economicCategory === s.category) ?? candidates[0];
    if (!chosen) { if (s.state === 'PAGADO') unclassifiedPaid += c; else unclassifiedAccrued += c; continue; }
    if (candidates.length > 1) multi.push({ key: s.key, types: candidates.map((v) => v.typeCode), assignedTo: chosen.typeCode });
    add(chosen.typeCode, s, c);
  }
  const types = [...byType.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([code, t]) => ({ code, paid: pesos(t.paid), accrued: pesos(t.accrued), sources: t.sources }));
  const sumPaid = [...byType.values()].reduce((a, t) => a + t.paid, 0) + unclassifiedPaid, sumAccrued = [...byType.values()].reduce((a, t) => a + t.accrued, 0) + unclassifiedAccrued;
  return {
    types, unclassified: { paid: pesos(unclassifiedPaid), accrued: pesos(unclassifiedAccrued) }, multiClassified: multi,
    total: { paid: pesos(totalPaid), accrued: pesos(totalAccrued) }, consistent: sumPaid === totalPaid && sumAccrued === totalAccrued,
  };
}

export type RecoveryTerm = { payerType: string | null; issuedFrom: string; issuedTo: string | null; dueBase: string; monthOffset: number; dueDay: number | null; daysAfter: number | null; source: string; validated: boolean };

/** Plazo aplicable según la fecha de emisión (régimen de procedimiento) y la entidad pagadora. */
export function termFor(terms: RecoveryTerm[], issueDate: string, payerType: string | null) {
  return terms.filter((t) => t.issuedFrom <= issueDate && (!t.issuedTo || t.issuedTo >= issueDate) && (!t.payerType || t.payerType === payerType))
    .sort((a, b) => (b.payerType ? 1 : 0) - (a.payerType ? 1 : 0) || b.issuedFrom.localeCompare(a.issuedFrom))[0] ?? null;
}

/** Vencimiento: día fijo del mes (con desplazamiento) o días corridos desde la fecha base. */
export function dueDate(term: RecoveryTerm, base: string) {
  const d = new Date(`${base}T00:00:00Z`);
  if (term.dueDay !== null) {
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + term.monthOffset;
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return new Date(Date.UTC(y, m, Math.min(term.dueDay, last))).toISOString().slice(0, 10);
  }
  d.setUTCDate(d.getUTCDate() + (term.daysAfter ?? 0));
  return d.toISOString().slice(0, 10);
}
