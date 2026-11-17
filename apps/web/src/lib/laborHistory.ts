/** MOV-01: tipos y reglas puras del Historial Laboral (frontend). */

export interface Movement {
  id: string; source: string; sourceLabel: string; sourceTable: string; sourceId: string; category: string;
  event: { code: string; name: string } | null; reason: { code: string; name: string } | null;
  contractId: string | null; contractNumber: string | null; legalEntityId: string | null; legalEntityName: string | null;
  effectiveFrom: string; effectiveTo: string | null; registeredAt: string; registeredBy: string | null; sequence: number;
  status: string; statusLabel: string; active: boolean; description: string | null; document: string | null;
  changes: Array<{ field: string; label: string; before: string | null; after: string | null }>; costCenterIds: string[]; rectifiesId: string | null;
  integration: { eventId: string; status: string; operation: string; occurredAt: string; processedAt: string | null; attempts: number; lastError: string | null; statusReason: string | null; records: number } | null;
  integrationNote: string | null;
  retroactivity: Array<{ id: string; processId: string; period: string | null; processStatus: string; itemCode: string; impactFrom: string; impactTo: string | null; status: string }>;
  flags: { future: boolean; registeredAfterEffective: boolean; closedPeriodImpact: boolean; payrollImpact: boolean; rectification: boolean };
}
type Facet = Array<{ code: string; name: string }>;
export interface HistoryResponse { employeeId: string; today: string; total: number; count: number; movements: Movement[]; facets: { events: Facet; reasons: Facet; contracts: Facet; costCenters: Facet; categories: Facet } }

export interface SituationItem { itemCode: string; name: string; dataClass: string | null; value: string; validFrom: string; validTo: string | null; origin: string; recordedAt: string; knownLater: boolean; knownThen: string | null }
export interface Situation { employeeId: string; date: string; asOf: string | null; kind: 'VIGENTE' | 'HISTORICA' | 'FUTURA'; reconstructed: boolean; note: string | null; contracts: Array<{ contractId: string; contractNumber: string; legalEntityName: string; items: SituationItem[] }>; employee: SituationItem[]; hiddenContracts: number }

export interface Reconciliation {
  employeeId: string; checkedAt: string; status: 'CONCILIADO' | 'CON_DIFERENCIAS'; kept: number;
  missingInPayroll: Array<{ itemCode: string; subject: string; validFrom: string; validTo: string | null; value: string; origin: string; replaces: { validFrom: string; validTo: string | null; value: string } | null }>;
  staleInPayroll: Array<{ itemCode: string; subject: string; validFrom: string; validTo: string | null; value: string; reason: string }>;
  conflicts: Array<{ itemCode: string; subject: string; message: string }>;
  pendingIntegration: Array<{ eventId: string; sourceType: string; operation: string; status: string; statusLabel: string; attempts: number; lastError: string | null; statusReason: string | null }>;
  openExceptions: Array<{ id: string; kind: string; itemCode: string; message: string; occurrences: number }>;
  pendingCorrections: Array<{ id: string; itemCode: string; impactFrom: string; impactTo: string | null; processStatus: string; period: string | null }>;
  eventsWithoutIntegration: Array<{ id: string; sequence: number; effectiveDate: string }>;
}

export const INTEGRATION_LABEL: Record<string, string> = {
  PENDING: 'Pendiente', HELD: 'Retenido', RETRY: 'Por reintentar', INTEGRATED: 'Integrado', OBSERVED: 'Integrado con observaciones', NOT_APPLICABLE: 'Sin efecto en Nómina', FAILED: 'Error técnico',
};

export interface HistoryFilterState {
  dateMode: 'effective' | 'registered'; from?: string; to?: string; category?: string; event?: string; reason?: string; contractId?: string; costCenterId?: string;
  onlyFuture?: boolean; onlyPayroll?: boolean; onlyRectifications?: boolean;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Arma la consulta: solo parámetros con valor; fechas inválidas se descartan; el RUN acompaña siempre al ID. */
export function historyQuery(f: HistoryFilterState, rut?: string): string {
  const p = new URLSearchParams();
  if (rut) p.set('rut', rut);
  if (f.dateMode === 'registered') p.set('dateMode', 'registered');
  for (const k of ['from', 'to'] as const) if (f[k] && DAY.test(f[k]!)) p.set(k, f[k]!);
  for (const k of ['category', 'event', 'reason', 'contractId', 'costCenterId'] as const) if (f[k]) p.set(k, f[k]!);
  for (const k of ['onlyFuture', 'onlyPayroll', 'onlyRectifications'] as const) if (f[k]) p.set(k, 'true');
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** Estados de los módulos de origen en lenguaje del operador (el código se conserva si no hay traducción). */
const STATUS: Record<string, string> = {
  APPLIED: 'Aplicado', CANCELLED: 'Anulado', ACTIVE: 'Activo', ACTIVO: 'Activo', INACTIVO: 'Inactivo', INACTIVE: 'Inactivo', VIGENTE: 'Vigente', ANULADO: 'Anulado', ANULADA: 'Anulada',
  FINALIZADA: 'Finalizada', FINISHED: 'Finalizado', ANNULLED: 'Anulado', REGULARIZED: 'Regularizado', PENDING: 'Pendiente', DRAFT: 'Borrador', APPROVED: 'Aprobado',
};
export const statusLabel = (s: string) => STATUS[s] ?? s;
