/**
 * Reglas puras de la integración (B5): qué días cambian efectivamente al aplicar un
 * plan de conciliación, qué procesos de nómina alcanza ese cambio y si las puertas
 * permiten confirmarlo. La fecha efectiva de cada antecedente se conserva: el
 * impacto se mide sobre la vigencia de los antecedentes, no sobre el día de registro.
 */
import { addDays, sameValue, subjectKey, type DataValue, type Day, type ExistingRecord, type ReconcilePlan, type Subject } from '../payroll-data/timeline.js';
import type { ProcessStatus } from '../payroll-calendar/gates.js';

export interface ChangedRange {
  itemCode: string;
  subject: Subject;
  from: Day;
  to: Day | null;
}

interface Seg { validFrom: Day; validTo: Day | null; value: DataValue }

const valueAt = (segs: Seg[], d: Day) => segs.find((s) => s.validFrom <= d && (s.validTo === null || s.validTo >= d))?.value ?? null;

/** Rangos de días cuyo valor cambia (o aparece / desaparece) al aplicar el plan. */
export function changedRanges(existing: ExistingRecord[], plan: ReconcilePlan): ChangedRange[] {
  const superseded = new Set(plan.supersede.map((s) => s.id));
  const groups = new Map<string, { itemCode: string; subject: Subject; before: Seg[]; after: Seg[] }>();
  const group = (r: { itemCode: string } & Subject) => {
    const k = `${r.itemCode}|${subjectKey(r)}`;
    if (!groups.has(k)) {
      groups.set(k, { itemCode: r.itemCode, subject: { employeeId: r.employeeId, contractId: r.contractId, legalEntityId: r.legalEntityId, instanceKey: r.instanceKey ?? null }, before: [], after: [] });
    }
    return groups.get(k)!;
  };
  for (const e of existing) {
    const g = group(e);
    g.before.push(e);
    if (!superseded.has(e.id)) g.after.push(e);
  }
  for (const p of plan.insert) group(p).after.push(p);

  const out: ChangedRange[] = [];
  for (const g of groups.values()) {
    if (!plan.supersede.length && !plan.insert.length) break;
    const points = new Set<Day>();
    for (const s of [...g.before, ...g.after]) {
      points.add(s.validFrom);
      if (s.validTo !== null) points.add(addDays(s.validTo, 1));
    }
    const starts = [...points].sort();
    let current: ChangedRange | null = null;
    starts.forEach((start, i) => {
      const end = i + 1 < starts.length ? addDays(starts[i + 1], -1) : null;
      const a = valueAt(g.before, start);
      const b = valueAt(g.after, start);
      const differs = (a === null) !== (b === null) || (a !== null && b !== null && !sameValue(a, b));
      if (differs) {
        if (current && current.to !== null && addDays(current.to, 1) === start) current.to = end;
        else { current = { itemCode: g.itemCode, subject: g.subject, from: start, to: end }; out.push(current); }
      }
    });
  }
  return out;
}

export function rangeBounds(ranges: ChangedRange[]): { from: Day | null; to: Day | null } {
  if (!ranges.length) return { from: null, to: null };
  const from = ranges.map((r) => r.from).sort()[0];
  const to = ranges.some((r) => r.to === null) ? null : ranges.map((r) => r.to as Day).sort().at(-1)!;
  return { from, to };
}

// ---------------------------------------------------------------------------
// Procesos alcanzados por los cambios.
// ---------------------------------------------------------------------------
export interface ContractScope {
  id: string;
  employeeId: string;
  legalEntityId: string;
  laborRegimeId: string;
  startDate: Day;
  endDate: Day | null;
}

export interface PeriodRef {
  id: string;
  year: number;
  month: number;
}

export interface ProcessRef {
  id: string;
  legalEntityId: string;
  laborRegimeId: string;
  payrollPeriodId: string;
  status: ProcessStatus;
}

export interface ProcessHit {
  processId: string;
  itemCode: string;
  subject: Subject;
  from: Day;
  to: Day;
}

export const periodStart = (p: PeriodRef): Day => `${p.year}-${String(p.month).padStart(2, '0')}-01`;
export const periodEnd = (p: PeriodRef): Day => new Date(Date.UTC(p.year, p.month, 0)).toISOString().slice(0, 10);

const intersect = (a: { from: Day; to: Day | null }, b: { from: Day; to: Day | null }) => {
  const from = a.from > b.from ? a.from : b.from;
  const to = a.to === null ? b.to : b.to === null ? a.to : a.to < b.to ? a.to : b.to;
  return to !== null && to < from ? null : { from, to };
};

/**
 * Procesos REGULARES cuyo período intersecta los días cambiados, para el empleador y
 * régimen del contrato afectado (o de cada contrato del colaborador vigente en esos
 * días; o de todo el empleador para antecedentes del empleador).
 */
export function affectedProcesses(ranges: ChangedRange[], contracts: ContractScope[], periods: PeriodRef[], processes: ProcessRef[]): ProcessHit[] {
  const periodById = new Map(periods.map((p) => [p.id, p]));
  const hits: ProcessHit[] = [];
  const push = (r: ChangedRange, span: { from: Day; to: Day | null }, match: (p: ProcessRef) => boolean) => {
    for (const proc of processes.filter(match)) {
      const per = periodById.get(proc.payrollPeriodId);
      if (!per) continue;
      const hit = intersect(span, { from: periodStart(per), to: periodEnd(per) });
      if (hit) hits.push({ processId: proc.id, itemCode: r.itemCode, subject: r.subject, from: hit.from, to: hit.to! });
    }
  };
  for (const r of ranges) {
    if (r.subject.legalEntityId) {
      push(r, r, (p) => p.legalEntityId === r.subject.legalEntityId);
      continue;
    }
    const scoped = r.subject.contractId
      ? contracts.filter((c) => c.id === r.subject.contractId)
      : contracts.filter((c) => c.employeeId === r.subject.employeeId);
    for (const c of scoped) {
      const span = intersect(r, { from: c.startDate, to: c.endDate });
      if (span) push(r, span, (p) => p.legalEntityId === c.legalEntityId && p.laborRegimeId === c.laborRegimeId);
    }
  }
  return hits;
}

// ---------------------------------------------------------------------------
// Decisión de integración.
// ---------------------------------------------------------------------------
export type Classification =
  | 'INTEGRABLE'
  | 'NOT_CURRENT_PERIOD'
  | 'RETROACTIVE'
  | 'NO_PAYROLL_EFFECT'
  | 'HELD_WINDOW_CLOSED'
  | 'INVALID'
  | 'TECHNICAL_ERROR';

/** Etiquetas para la bandeja administrativa. */
export const CLASSIFICATION_LABELS: Record<Classification, string> = {
  INTEGRABLE: 'Válida e integrada al período en curso',
  NOT_CURRENT_PERIOD: 'Válida, no aplicable al período en curso (vigencia futura o sin proceso)',
  RETROACTIVE: 'Retroactiva: afecta una nómina cerrada; identificada para corrección',
  NO_PAYROLL_EFFECT: 'Válida, sin efecto en los antecedentes de Nómina',
  HELD_WINDOW_CLOSED: 'Retenida por cierre de la ventana de integración',
  INVALID: 'Información inválida: requiere regularización en el origen',
  TECHNICAL_ERROR: 'Error técnico: se reintentará',
};

/**
 * Cómo trata la integración cada proceso alcanzado:
 * - CLOSED: nómina definitiva; nunca se modifica. El cambio se integra a las Clases de
 *   Datos (bitemporal: lo conocido al corte del cierre se conserva) y queda identificado
 *   como retroactivo para corrección.
 * - PLANNED: el proceso aún no inicia; no hay nada que proteger.
 * - En curso (integración/cálculo abiertos, calculado): exige la puerta de integración
 *   abierta (estado, ventana del calendario y sin pagos autorizados).
 */
export function processTreatment(status: ProcessStatus): 'RETRO' | 'FREE' | 'GATED' {
  if (status === 'CLOSED') return 'RETRO';
  if (status === 'PLANNED') return 'FREE';
  return 'GATED';
}

export interface Decision {
  apply: boolean;
  classification: Classification;
  heldProcessIds: string[];
  retroHits: ProcessHit[];
  gatedProcessIds: string[];
  reasons: string[];
}

export function decide(
  hasChanges: boolean,
  hasConflicts: boolean,
  hits: ProcessHit[],
  processes: Map<string, ProcessRef>,
  integrationGate: Map<string, { allowed: boolean; reasons: string[] }>,
): Decision {
  if (!hasChanges) {
    return { apply: true, classification: hasConflicts ? 'INVALID' : 'NO_PAYROLL_EFFECT', heldProcessIds: [], retroHits: [], gatedProcessIds: [], reasons: [] };
  }
  const retroHits = hits.filter((h) => processTreatment(processes.get(h.processId)!.status) === 'RETRO');
  const gated = [...new Set(hits.filter((h) => processTreatment(processes.get(h.processId)!.status) === 'GATED').map((h) => h.processId))];
  const held = gated.filter((id) => !integrationGate.get(id)?.allowed);
  if (held.length) {
    const reasons = held.flatMap((id) => integrationGate.get(id)?.reasons ?? ['Puerta de integración cerrada']);
    return { apply: false, classification: 'HELD_WINDOW_CLOSED', heldProcessIds: held, retroHits, gatedProcessIds: gated, reasons: [...new Set(reasons)] };
  }
  const classification: Classification = hasConflicts ? 'INVALID' : retroHits.length ? 'RETROACTIVE' : gated.length ? 'INTEGRABLE' : 'NOT_CURRENT_PERIOD';
  return { apply: true, classification, heldProcessIds: [], retroHits, gatedProcessIds: gated, reasons: [] };
}
