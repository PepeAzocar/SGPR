/**
 * MOV-01 — Historial laboral integral de un colaborador (reglas puras, sin Prisma).
 *
 * No hay una tabla nueva de «movimientos»: cada movimiento ya vive en su módulo de origen
 * (Contrato, Evento del colaborador, Anexo, Afiliación sindical, Antecedente complementario,
 * Novedad de nómina, AFP, Salud), con su Fecha Efectiva, su fecha de registro y su historia.
 * Aquí se normalizan a una forma común para consultarlos juntos, sin copiarlos ni modificarlos.
 */

export type Day = string;
export type MovementSource = 'CONTRATO' | 'TERMINO_CONTRATO' | 'EVENTO' | 'ANEXO' | 'AFILIACION_SINDICAL' | 'ANTECEDENTE' | 'NOVEDAD' | 'AFP' | 'SALUD';
export type MovementCategory = 'INGRESO' | 'CONTRACTUAL' | 'ORGANIZACIONAL' | 'JORNADA' | 'REMUNERACIONAL' | 'PREVISIONAL' | 'ADMINISTRATIVO';

export const CATEGORY_LABEL: Record<MovementCategory, string> = {
  INGRESO: 'Ingreso', CONTRACTUAL: 'Contractual', ORGANIZACIONAL: 'Organizacional', JORNADA: 'Jornada',
  REMUNERACIONAL: 'Remuneracional', PREVISIONAL: 'Previsional', ADMINISTRATIVO: 'Administrativo',
};
export const SOURCE_LABEL: Record<MovementSource, string> = {
  CONTRATO: 'Contrato', TERMINO_CONTRATO: 'Término de contrato', EVENTO: 'Evento del colaborador', ANEXO: 'Anexo de contrato',
  AFILIACION_SINDICAL: 'Afiliación sindical', ANTECEDENTE: 'Antecedente complementario', NOVEDAD: 'Novedad de nómina', AFP: 'AFP', SALUD: 'Salud',
};

export interface MovementChange { field: string; label: string; before: string | null; after: string | null }
export interface IntegrationInfo { eventId: string; status: string; operation: string; occurredAt: string; processedAt: string | null; attempts: number; lastError: string | null; statusReason: string | null; records: number }
export interface RetroInfo { id: string; processId: string; period: string | null; processStatus: string; itemCode: string; impactFrom: Day; impactTo: Day | null; status: string }

export interface Movement {
  id: string;
  source: MovementSource;
  sourceLabel: string;
  sourceTable: string;
  sourceId: string;
  category: MovementCategory;
  event: { code: string; name: string } | null;
  reason: { code: string; name: string } | null;
  contractId: string | null;
  contractNumber: string | null;
  legalEntityId: string | null;
  legalEntityName: string | null;
  effectiveFrom: Day;
  effectiveTo: Day | null;
  registeredAt: string;
  registeredBy: string | null;
  /** Orden determinista dentro de una misma Fecha Efectiva (secuencia o versión del origen). */
  sequence: number;
  status: string;
  statusLabel: string;
  active: boolean;
  description: string | null;
  document: string | null;
  changes: MovementChange[];
  costCenterIds: string[];
  rectifiesId: string | null;
  integration: IntegrationInfo | null;
  /** Fuentes que no se integran por outbox de colaborador (la Clase de Datos las reconstruye por conciliación). */
  integrationNote: string | null;
  retroactivity: RetroInfo[];
  flags: { future: boolean; registeredAfterEffective: boolean; closedPeriodImpact: boolean; payrollImpact: boolean; rectification: boolean };
}

export const INTEGRATION_STATUS_LABEL: Record<string, string> = {
  PENDING: 'Pendiente de integración', HELD: 'Retenido (ventana o dependencia)', RETRY: 'Pendiente de reintento',
  INTEGRATED: 'Integrado y aplicado', OBSERVED: 'Integrado con observaciones', NOT_APPLICABLE: 'Sin efecto en Nómina', FAILED: 'Error técnico (reintentos agotados)',
};

const END_OF_TIME = '9999';
export const dayOf = (d: Date | string | null | undefined): Day | null => {
  if (!d) return null;
  const s = typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10);
  return s.startsWith(END_OF_TIME) ? null : s;
};

/** Categoría de un evento según los atributos que cambia (los cambios mandan sobre el nombre). */
export function categoryOfFields(fields: string[], fallback: MovementCategory = 'ADMINISTRATIVO'): MovementCategory {
  const f = fields.map((x) => x.toUpperCase());
  if (f.some((x) => /SALARY|SUELDO|RENTA|AMOUNT/.test(x))) return 'REMUNERACIONAL';
  if (f.some((x) => /HOURS|JORNADA|SCHEDULE/.test(x))) return 'JORNADA';
  if (f.some((x) => /COST_CENTER|POSITION|DEPARTMENT|CARGO|WORKPLACE|ESTABLISHMENT|LOCATION|SUPERVISOR/.test(x))) return 'ORGANIZACIONAL';
  if (f.some((x) => /END_DATE|START_DATE|CONTRACT_TYPE|TERM/.test(x))) return 'CONTRACTUAL';
  return fallback;
}

export const FIELD_LABEL: Record<string, string> = {
  BASE_SALARY: 'Sueldo base', WEEKLY_HOURS: 'Jornada semanal', CONTRACT_BASE_SALARY: 'Sueldo base', CONTRACT_WEEKLY_HOURS: 'Jornada semanal',
  CONTRACT_COST_CENTER: 'Centro de costo', CONTRACT_POSITION: 'Posición', COST_CENTER: 'Centro de costo', POSITION: 'Posición', END_DATE: 'Fecha de término', START_DATE: 'Fecha de inicio',
};

/** Orden cronológico determinista: Fecha Efectiva, luego secuencia/versión del origen, luego registro e id. */
export function compareMovements(a: Movement, b: Movement): number {
  return a.effectiveFrom.localeCompare(b.effectiveFrom) || a.sequence - b.sequence || a.registeredAt.localeCompare(b.registeredAt) || a.id.localeCompare(b.id);
}

export interface HistoryFilters {
  from?: Day; to?: Day; dateMode?: 'effective' | 'registered';
  event?: string; reason?: string; contractId?: string; costCenterId?: string; category?: string; source?: string;
  onlyFuture?: boolean; onlyPayroll?: boolean; onlyRectifications?: boolean; includeInactive?: boolean;
}

export function applyFilters(rows: Movement[], f: HistoryFilters): Movement[] {
  const key = (m: Movement) => (f.dateMode === 'registered' ? m.registeredAt.slice(0, 10) : m.effectiveFrom);
  return rows.filter((m) =>
    (!f.from || key(m) >= f.from) && (!f.to || key(m) <= f.to) &&
    (!f.event || m.event?.code === f.event) && (!f.reason || m.reason?.code === f.reason) &&
    (!f.contractId || m.contractId === f.contractId) && (!f.costCenterId || m.costCenterIds.includes(f.costCenterId)) &&
    (!f.category || m.category === f.category) && (!f.source || m.source === f.source) &&
    (!f.onlyFuture || m.flags.future) && (!f.onlyPayroll || m.flags.payrollImpact) &&
    (!f.onlyRectifications || m.flags.rectification) && (f.includeInactive !== false || m.active),
  );
}

/** Marca de cada movimiento según hoy y su registro (no depende del orden de llegada). */
export function flagsOf(m: Pick<Movement, 'effectiveFrom' | 'registeredAt' | 'retroactivity' | 'integration' | 'rectifiesId' | 'active'>, today: Day, payrollSource: boolean) {
  return {
    future: m.effectiveFrom > today,
    registeredAfterEffective: m.registeredAt.slice(0, 10) > m.effectiveFrom,
    closedPeriodImpact: m.retroactivity.length > 0,
    payrollImpact: payrollSource && (!m.integration || m.integration.status !== 'NOT_APPLICABLE'),
    rectification: !!m.rectifiesId || !m.active,
  };
}

/** Situación consultada: vigente (hoy), histórica o futura. */
export function situationKind(date: Day, today: Day): 'VIGENTE' | 'HISTORICA' | 'FUTURA' {
  return date === today ? 'VIGENTE' : date < today ? 'HISTORICA' : 'FUTURA';
}

/**
 * Un antecedente vigente a `date` que se registró después de esa fecha se conoció
 * posteriormente (registro retroactivo o rectificación): la situación mostrada es una
 * reconstrucción con el conocimiento actual, no lo que el sistema sabía entonces.
 */
export function knownLater(recordedAt: Date | string, date: Day): boolean {
  const r = typeof recordedAt === 'string' ? recordedAt : recordedAt.toISOString();
  return r.slice(0, 10) > date;
}

/** Resumen de conciliación: conciliado solo si no hay ninguna diferencia ni pendiente. */
export function reconciliationStatus(parts: Record<string, unknown[]>): 'CONCILIADO' | 'CON_DIFERENCIAS' {
  return Object.values(parts).every((p) => p.length === 0) ? 'CONCILIADO' : 'CON_DIFERENCIAS';
}
