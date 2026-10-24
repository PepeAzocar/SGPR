/**
 * LM-5B — Cubo de Reintegros Institucionales (cálculo puro). Los hechos se derivan de las
 * licencias y sus movimientos (nunca de totales guardados) y se agregan por las dimensiones
 * pedidas, con subtotales por nivel y total general. Los montos se suman en centavos enteros: la
 * suma de los hijos es exactamente la del padre (conciliación detalle = subtotales = total).
 */
export const CUBE_DIMENSIONS = ['legalEntity', 'institution', 'institutionType', 'employee', 'leave', 'period', 'financialStatus', 'regime', 'leaveType', 'gapCoverage'] as const;
export type CubeDimension = (typeof CUBE_DIMENSIONS)[number];
export const DATE_BASES = ['LICENCIA', 'RECONOCIMIENTO', 'RECEPCION'] as const;
export type DateBasis = (typeof DATE_BASES)[number];
/** LM-7: gap = brecha remuneracional total, gapCap = por tope, gapCovered = cubierta por obligación, contributionsPending = aporte pendiente de pago. */
export const AMOUNT_MEASURES = ['projected', 'projectedRecoverable', 'recognized', 'recovered', 'pending', 'rejected', 'difference', 'contributions', 'gap', 'gapCap', 'gapCovered', 'contributionsPending'] as const;
export type AmountMeasure = (typeof AMOUNT_MEASURES)[number];
export const AGING_BUCKETS = ['notDue', 'd0_30', 'd31_60', 'd61_90', 'd91_180', 'd180'] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];

export type Label = { key: string; label: string };
export type Fact = {
  leaveId: string; employeeId: string;
  dims: Omit<Record<CubeDimension, Label>, 'period'>;
  /** Fecha del hecho según la base elegida (YYYY-MM-DD) o nula ("sin fecha" en esa base). */
  date: string | null;
  /** Montos en centavos. */
  cents: Record<AmountMeasure, number>;
  target: number; days: number;
  /** Vencimiento del saldo pendiente (base de antigüedad). */
  dueDate: string | null;
};
export type Measures = Record<AmountMeasure, number> & {
  target: number; days: number; licences: number; employees: number; recoveryPct: number | null; aging: Record<AgingBucket, number>;
};
export type CubeNode = { dimension: CubeDimension | null; key: string; label: string; level: number; measures: Measures; compare?: Measures; delta?: Partial<Record<AmountMeasure, number>>; children?: CubeNode[] };

const MS = 86_400_000;
export const toCents = (n: number) => Math.round(n * 100);
const fromCents = (c: number) => c / 100;

export function periodOf(date: string | null, granularity: 'month' | 'quarter' | 'year'): Label {
  if (!date) return { key: 'SIN_FECHA', label: 'Sin fecha en la base elegida' };
  const y = date.slice(0, 4), m = Number(date.slice(5, 7));
  if (granularity === 'year') return { key: y, label: y };
  if (granularity === 'quarter') { const q = Math.ceil(m / 3); return { key: `${y}-T${q}`, label: `${y} T${q}` }; }
  return { key: date.slice(0, 7), label: date.slice(0, 7) };
}

/** Tramo de antigüedad del saldo pendiente a la fecha de corte (desde el vencimiento parametrizado). */
export function agingBucket(dueDate: string | null, asOf: string): AgingBucket {
  if (!dueDate) return 'notDue';
  const days = Math.floor((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) / MS);
  if (days < 0) return 'notDue';
  if (days <= 30) return 'd0_30';
  if (days <= 60) return 'd31_60';
  if (days <= 90) return 'd61_90';
  if (days <= 180) return 'd91_180';
  return 'd180';
}

type Acc = { cents: Record<AmountMeasure, number>; target: number; days: number; leaves: Set<string>; employees: Set<string>; aging: Record<AgingBucket, number> };
const acc = (): Acc => ({ cents: Object.fromEntries(AMOUNT_MEASURES.map((m) => [m, 0])) as Record<AmountMeasure, number>, target: 0, days: 0, leaves: new Set(), employees: new Set(), aging: Object.fromEntries(AGING_BUCKETS.map((b) => [b, 0])) as Record<AgingBucket, number> });
function add(a: Acc, f: Fact, asOf: string) {
  for (const m of AMOUNT_MEASURES) a.cents[m] += f.cents[m];
  a.target += f.target; a.days += f.days; a.leaves.add(f.leaveId); a.employees.add(f.employeeId);
  if (f.cents.pending) a.aging[agingBucket(f.dueDate, asOf)] += f.cents.pending;
}
function measures(a: Acc): Measures {
  const amounts = Object.fromEntries(AMOUNT_MEASURES.map((m) => [m, fromCents(a.cents[m])])) as Record<AmountMeasure, number>;
  return { ...amounts, target: fromCents(a.target), days: a.days, licences: a.leaves.size, employees: a.employees.size,
    recoveryPct: a.target > 0 ? Math.round((a.cents.recovered / a.target) * 10000) / 100 : null,
    aging: Object.fromEntries(AGING_BUCKETS.map((b) => [b, fromCents(a.aging[b])])) as Record<AgingBucket, number> };
}

export type CubeOptions = { dimensions: CubeDimension[]; granularity: 'month' | 'quarter' | 'year'; asOf: string; sort?: AmountMeasure | 'days' | 'licences' | 'label'; dir?: 'asc' | 'desc' };

const labelOf = (f: Fact, d: CubeDimension, g: CubeOptions['granularity']): Label => (d === 'period' ? periodOf(f.date, g) : f.dims[d]);

/** Árbol de agregación: total general → niveles de dimensiones (con subtotales) → hojas. */
export function aggregate(facts: Fact[], o: CubeOptions): CubeNode {
  const build = (fs: Fact[], level: number, dimension: CubeDimension | null, key: string, label: string): CubeNode => {
    const a = acc(); for (const f of fs) add(a, f, o.asOf);
    const node: CubeNode = { dimension, key, label, level, measures: measures(a) };
    const d = o.dimensions[level];
    if (d) {
      const groups = new Map<string, { label: string; facts: Fact[] }>();
      for (const f of fs) { const l = labelOf(f, d, o.granularity); const g = groups.get(l.key) ?? { label: l.label, facts: [] }; g.facts.push(f); groups.set(l.key, g); }
      node.children = [...groups.entries()].map(([k, g]) => build(g.facts, level + 1, d, k, g.label));
      const s = o.sort ?? (d === 'period' ? 'label' : 'label'), dir = o.dir === 'desc' ? -1 : 1;
      node.children.sort((x, y) => {
        if (s === 'label') return dir * (d === 'period' ? x.key.localeCompare(y.key) : x.label.localeCompare(y.label));
        const vx = Number(x.measures[s]), vy = Number(y.measures[s]);
        return dir * (vx - vy) || x.label.localeCompare(y.label);
      });
    }
    return node;
  };
  return build(facts, 0, null, 'TOTAL', 'Total general');
}

/** Comparación entre períodos: adjunta las medidas del período de comparación y la variación por nodo. */
export function compare(current: CubeNode, previous: CubeNode) {
  const index = new Map<string, Measures>();
  const walk = (n: CubeNode, path: string) => { index.set(path, n.measures); for (const c of n.children ?? []) walk(c, `${path}/${c.dimension}:${c.key}`); };
  walk(previous, '');
  const attach = (n: CubeNode, path: string) => {
    const p = index.get(path);
    if (p) { n.compare = p; n.delta = Object.fromEntries(AMOUNT_MEASURES.map((m) => [m, fromCents(toCents(n.measures[m]) - toCents(p[m]))])); }
    for (const c of n.children ?? []) attach(c, `${path}/${c.dimension}:${c.key}`);
  };
  attach(current, '');
  return current;
}

/** Verificación de conciliación exacta: cada nodo es la suma de sus hijos (en centavos). */
export function reconciles(n: CubeNode): boolean {
  if (!n.children?.length) return true;
  for (const m of [...AMOUNT_MEASURES, 'days'] as const) {
    const sum = n.children.reduce((a, c) => a + (m === 'days' ? c.measures.days : toCents(c.measures[m])), 0);
    if (sum !== (m === 'days' ? n.measures.days : toCents(n.measures[m]))) return false;
  }
  return n.children.every(reconciles);
}

/** Filas planas (para Excel/CSV): una por nodo, con su ruta de dimensiones. */
export function flatten(root: CubeNode, dims: CubeDimension[]) {
  const out: Array<{ level: number; kind: 'TOTAL' | 'SUBTOTAL' | 'DETALLE'; path: string[]; node: CubeNode }> = [];
  const walk = (n: CubeNode, path: string[]) => {
    out.push({ level: n.level, kind: n.level === 0 ? 'TOTAL' : n.children?.length ? 'SUBTOTAL' : 'DETALLE', path, node: n });
    for (const c of n.children ?? []) walk(c, [...path, c.label]);
  };
  walk(root, []);
  void dims;
  return out;
}
