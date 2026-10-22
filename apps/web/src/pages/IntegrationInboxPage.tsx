import { Fragment, useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { ManualIntegrationPanel } from '../components/ManualIntegrationPanel';

type EventStatus = 'PENDING' | 'HELD' | 'RETRY' | 'INTEGRATED' | 'OBSERVED' | 'NOT_APPLICABLE' | 'FAILED';

interface IntegrationEventRow {
  id: string;
  sequence: string;
  aggregateType: 'EMPLOYEE' | 'LEGAL_ENTITY';
  aggregateId: string;
  aggregateName: string | null;
  sourceType: string;
  sourceTable: string;
  sourceId: string;
  operation: string;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  occurredAt: string;
  recordedBy: string | null;
  status: EventStatus;
  classification: string | null;
  statusReason: string | null;
  attempts: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  processedAt: string | null;
  impactFrom: string | null;
  impactTo: string | null;
  retroactive: boolean;
}

interface Summary {
  processor: { processorId: string; enabled: boolean; running: boolean; startedAt: string | null; lastCycleAt: string | null; lastCycle: { aggregates: number; integrated: number; held: number; errors: number } | null; config: { pollMs: number; maxAttempts: number } };
  counts: Partial<Record<EventStatus, number>>;
  openExceptions: number;
  retroPending: number;
  oldestPendingAt: string | null;
  classifications: Record<string, string>;
}

interface ExceptionRow {
  id: string;
  kind: string;
  itemCode: string;
  subjectName: string | null;
  message: string;
  status: 'OPEN' | 'RESOLVED';
  occurrences: number;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
  resolutionReason: string | null;
}

interface TracedRecord {
  id: string;
  itemCode: string;
  validFrom: string;
  validTo: string | null;
  numericValue: string | null;
  textValue: string | null;
  dateValue: string | null;
  boolValue: boolean | null;
  refId: string | null;
  recordedAt: string;
  supersededAt: string | null;
}

interface RetroRow {
  id: string;
  employeeName: string | null;
  itemCode: string;
  impactFrom: string;
  impactTo: string | null;
  status: string;
  createdAt: string;
  process: { status: string; payrollPeriod: { year: number; month: number } };
}

const TRAYS = [
  { key: 'pending', label: 'Pendientes', statuses: ['PENDING', 'HELD', 'RETRY'] as EventStatus[] },
  { key: 'integrated', label: 'Integrados', statuses: ['INTEGRATED', 'NOT_APPLICABLE'] as EventStatus[] },
  { key: 'observed', label: 'Observados', statuses: ['OBSERVED'] as EventStatus[] },
  { key: 'failed', label: 'Fallidos', statuses: ['FAILED'] as EventStatus[] },
];

const STATUS_LABEL: Record<EventStatus, string> = {
  PENDING: 'Pendiente',
  HELD: 'Retenido',
  RETRY: 'Reintento',
  INTEGRATED: 'Integrado',
  OBSERVED: 'Observado',
  NOT_APPLICABLE: 'Sin efecto',
  FAILED: 'Fallido',
};

const STATUS_BADGE: Record<EventStatus, string> = {
  PENDING: 'open',
  HELD: 'open',
  RETRY: 'open',
  INTEGRATED: 'active',
  OBSERVED: 'inactive',
  NOT_APPLICABLE: '',
  FAILED: 'inactive',
};

const SOURCE_LABEL: Record<string, string> = {
  CONTRACT: 'Contrato',
  CONTRACT_ANNEX: 'Anexo de contrato',
  EMPLOYEE_EVENT: 'Evento del colaborador',
  EMPLOYEE_AFP: 'Afiliación AFP',
  HEALTH_AFFILIATION: 'Afiliación de salud',
  PENSION_SAVING: 'Ahorro previsional (APV)',
  BANK_ACCOUNT: 'Cuenta bancaria',
  EMPLOYEE: 'Ficha del colaborador',
  LEGAL_ENTITY: 'Empleador',
  POSITION: 'Posición',
  MANUAL_RECONCILE: 'Conciliación administrativa',
  EXCEPTION_RECHECK: 'Reevaluación de incidencia',
  LEAVE: 'Licencia médica',
  SUPPLEMENTAL: 'Antecedente complementario',
};

/** Resultado del test de consistencia por evento (mismo servicio en automático y «Procesar ahora»). */
function eventResult(ev: { status: EventStatus; classification: string | null }): { label: string; badge: string } {
  if (ev.status === 'HELD' && ev.classification === 'INVALID') return { label: 'Retenido por inconsistencia', badge: 'inactive' };
  if (ev.status === 'HELD') return { label: 'En espera por ventana', badge: 'open' };
  if (ev.status === 'RETRY' || ev.status === 'FAILED') return { label: 'Error técnico', badge: 'inactive' };
  if (ev.status === 'INTEGRATED') return { label: 'Integrado', badge: 'active' };
  return { label: STATUS_LABEL[ev.status], badge: STATUS_BADGE[ev.status] };
}

const OPERATION_LABEL: Record<string, string> = { CREATE: 'Alta', UPDATE: 'Modificación', DELETE: 'Eliminación', CANCEL: 'Anulación', RECONCILE: 'Conciliación' };

const EXCEPTION_LABEL: Record<string, string> = {
  BANK_PRIMARY_OVERLAP: 'Cuentas bancarias principales traslapadas',
  SOURCE_OVERLAP: 'Vigencias traslapadas en el origen',
  INVALID_VALUE: 'Valor fuera de las reglas del elemento',
  CONSISTENCY: 'Inconsistencia del antecedente (identidad, referencia o coherencia contractual)',
};

const EXCEPTION_TABS = [
  { key: 'OPEN', label: 'Activas' },
  { key: 'RESOLVED', label: 'Resueltas' },
  { key: 'ALL', label: 'Historial' },
];

const day = (v: string | null) => (v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : '—');
const instant = (v: string | null) => (v ? new Date(v).toLocaleString('es-CL', { timeZone: 'America/Santiago' }) : '—');
const range = (from: string | null, to: string | null) => (from ? `${day(from)} → ${to ? day(to) : 'vigente'}` : '—');

/**
 * Bandeja de integración (B5): novedades de Gestión de Personas hacia Nómina —
 * pendientes (en cola, retenidas por ventana cerrada o en reintento), integradas,
 * observadas (con incidencias de origen) y fallidas — con el estado del servicio.
 */
export function IntegrationInboxPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';
  const [tray, setTray] = useState('pending');
  const [summary, setSummary] = useState<Summary | null>(null);
  const [events, setEvents] = useState<IntegrationEventRow[]>([]);
  const [exceptions, setExceptions] = useState<ExceptionRow[]>([]);
  const [exTab, setExTab] = useState('OPEN');
  const [lastRun, setLastRun] = useState<string | null>(null);
  const [retro, setRetro] = useState<RetroRow[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [traced, setTraced] = useState<Record<string, TracedRecord[]>>({});

  /** Detalle con la trazabilidad individual: registros que originó ese cambio. */
  async function toggle(id: string) {
    if (expanded === id) return setExpanded(null);
    setExpanded(id);
    try {
      const d = await api.get<{ records: TracedRecord[] }>(`/integration/events/${id}`);
      setTraced((t) => ({ ...t, [id]: d.records }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo cargar el detalle del evento');
    }
  }
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [s, ev, ex, rt] = await Promise.all([
        api.get<Summary>('/integration/summary'),
        api.get<IntegrationEventRow[]>(`/integration/events?tray=${tray}&limit=300`),
        api.get<ExceptionRow[]>(`/integration/exceptions?status=${exTab}`),
        api.get<RetroRow[]>('/integration/retroactive'),
      ]);
      setSummary(s);
      setEvents(ev);
      setExceptions(ex);
      setRetro(rt);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo cargar la bandeja de integración');
    }
  }, [tray, exTab]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 15_000);
    return () => clearInterval(t);
  }, [load]);

  async function processNow() {
    setBusy(true);
    try {
      const r = await api.post<{ cycle?: { aggregates: number; integrated: number; held: number; errors: number } | null; recheck?: { open: number; enqueued: number } | null }>('/integration/process-now', {});
      const rc = r?.recheck;
      const c = r?.cycle;
      setLastRun(`Procesado: ${c?.aggregates ?? 0} agregado(s), integrados ${c?.integrated ?? 0}, retenidos ${c?.held ?? 0}, errores ${c?.errors ?? 0}${rc ? ` · incidencias activas tras reevaluar: ${rc.open}` : ''}`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo ejecutar el procesador');
    } finally {
      setBusy(false);
    }
  }

  async function retry(ev: IntegrationEventRow) {
    setBusy(true);
    try {
      await api.post(`/integration/events/${ev.id}/retry`, {});
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo reintentar el evento');
    } finally {
      setBusy(false);
    }
  }

  const count = (statuses: EventStatus[]) => statuses.reduce((n, s) => n + (summary?.counts[s] ?? 0), 0);
  const p = summary?.processor;

  return (
    <div>
      <div className="page-header">
        <h1>Bandeja de integración</h1>
        {isAdmin && (
          <div className="row-actions">
            <button onClick={processNow} disabled={busy}>Procesar ahora</button>
          </div>
        )}
      </div>
      <p className="hint">
        Cada cambio de Gestión de Personas que usa Nómina queda registrado en la misma transacción y se integra a las Clases de
        Datos respetando las ventanas de integración. Lo que no puede integrarse queda en cola, con su motivo.
      </p>
      {error && <p className="error">{error}</p>}
      {lastRun && <p className="hint">{lastRun}</p>}

      {summary && (
        <div className="card">
          <table className="table">
            <tbody>
              <tr>
                <td>Servicio</td>
                <td>
                  <span className={`badge ${p?.enabled ? 'active' : 'inactive'}`}>{p?.enabled ? 'Activo' : 'Desactivado'}</span>{' '}
                  <span className="hint">{p?.processorId} · cada {Math.round((p?.config.pollMs ?? 0) / 1000)} s</span>
                </td>
                <td>Último ciclo</td>
                <td>
                  {instant(p?.lastCycleAt ?? null)}
                  {p?.lastCycle && <span className="hint"> · {p.lastCycle.aggregates} agregados, {p.lastCycle.integrated} resueltos, {p.lastCycle.held} retenidos, {p.lastCycle.errors} con error</span>}
                </td>
              </tr>
              <tr>
                <td>Pendiente más antiguo</td>
                <td>{instant(summary.oldestPendingAt)}</td>
                <td>Incidencias abiertas · Retroactivas por corregir</td>
                <td>{summary.openExceptions} · {summary.retroPending}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      <div className="tabs">
        {TRAYS.map((t) => (
          <button key={t.key} className={tray === t.key ? 'active' : ''} onClick={() => setTray(t.key)}>
            {t.label} ({count(t.statuses)})
          </button>
        ))}
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table className="table">
          <thead>
            <tr>
              <th>N.º</th>
              <th>Registrado</th>
              <th>Colaborador / empleador</th>
              <th>Origen</th>
              <th>Fecha efectiva</th>
              <th>Estado</th>
              <th>Motivo</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {events.length === 0 && (
              <tr><td colSpan={8} className="hint">Sin eventos en esta bandeja</td></tr>
            )}
            {events.map((ev) => (
              <Fragment key={ev.id}>
                <tr>
                  <td>{ev.sequence}</td>
                  <td>{instant(ev.occurredAt)}</td>
                  <td>{ev.aggregateName ?? ev.aggregateId}</td>
                  <td>
                    {SOURCE_LABEL[ev.sourceType] ?? ev.sourceType}
                    <div className="hint">{OPERATION_LABEL[ev.operation] ?? ev.operation}</div>
                  </td>
                  <td>{range(ev.effectiveFrom, ev.effectiveTo)}</td>
                  <td>
                    <span className={`badge ${eventResult(ev).badge}`}>{eventResult(ev).label}</span>
                    {ev.retroactive && <div className="hint">Retroactivo</div>}
                    {ev.attempts > 0 && <div className="hint">{ev.attempts} intento(s)</div>}
                  </td>
                  <td style={{ maxWidth: 380 }}>{ev.statusReason ?? (summary?.classifications[ev.classification ?? ''] ?? '—')}</td>
                  <td>
                    <button className="secondary" onClick={() => void toggle(ev.id)}>{expanded === ev.id ? 'Ocultar' : 'Detalle'}</button>
                    {isAdmin && ev.status === 'FAILED' && <button onClick={() => retry(ev)} disabled={busy}>Reintentar</button>}
                  </td>
                </tr>
                {expanded === ev.id && (
                  <tr>
                    <td colSpan={8}>
                      <div className="hint">
                        Tabla de origen: {ev.sourceTable} · registro {ev.sourceId} · por {ev.recordedBy ?? 'sistema'}<br />
                        Impacto efectivo en Clases de Datos: {range(ev.impactFrom, ev.impactTo)} · procesado {instant(ev.processedAt)}
                        {ev.nextAttemptAt && <><br />Próxima revisión: {instant(ev.nextAttemptAt)}</>}
                        {ev.lastError && <><br />Último error: {ev.lastError}</>}
                      </div>
                      {traced[ev.id] && (
                        traced[ev.id].length === 0 ? (
                          <p className="hint">Sin registros propios en Clases de Datos (sin efecto, o reemplazado por un cambio posterior de igual fecha).</p>
                        ) : (
                          <table className="table nested">
                            <thead><tr><th>Antecedente</th><th>Vigencia</th><th>Valor</th><th>Registrado</th><th>Estado</th></tr></thead>
                            <tbody>
                              {traced[ev.id].map((r) => (
                                <tr key={r.id}>
                                  <td>{r.itemCode}</td>
                                  <td>{range(r.validFrom, r.validTo)}</td>
                                  <td>{r.numericValue ?? r.textValue ?? (r.dateValue ? day(r.dateValue) : null) ?? (r.boolValue === null ? null : r.boolValue ? 'Sí' : 'No') ?? r.refId}</td>
                                  <td>{instant(r.recordedAt)}</td>
                                  <td>{r.supersededAt ? `Superado ${instant(r.supersededAt)}` : 'Vigente'}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )
                      )}
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>

      {isAdmin && <ManualIntegrationPanel onDone={() => void load()} />}

      <h2>Incidencias de origen</h2>
      <p className="hint">
        Antecedentes que no se integran porque el origen es inconsistente. No se elige un valor de forma arbitraria: se
        regularizan en Gestión de Personas; el sistema las reevalúa periódicamente y con «Procesar ahora», y al corregirse
        quedan resueltas con fecha y motivo (se conservan en el historial).
      </p>
      <div className="tabs">
        {EXCEPTION_TABS.map((t) => (
          <button key={t.key} className={exTab === t.key ? 'active' : ''} onClick={() => setExTab(t.key)}>{t.label}</button>
        ))}
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="table">
          <thead>
            <tr><th>Incidencia</th><th>Colaborador / empleador</th><th>Antecedente</th><th>Detalle</th><th>Desde</th><th>Última revisión</th><th>Estado</th></tr>
          </thead>
          <tbody>
            {exceptions.length === 0 && <tr><td colSpan={7} className="hint">{exTab === 'OPEN' ? 'Sin incidencias activas' : 'Sin registros'}</td></tr>}
            {exceptions.map((x) => (
              <tr key={x.id}>
                <td><span className="badge inactive">{EXCEPTION_LABEL[x.kind] ?? x.kind}</span></td>
                <td>{x.subjectName ?? '—'}</td>
                <td>{x.itemCode}</td>
                <td style={{ maxWidth: 380 }}>{x.message}</td>
                <td>{instant(x.firstSeenAt)}</td>
                <td>{instant(x.lastSeenAt)} · {x.occurrences} vez(ces)</td>
                <td>
                  {x.status === 'OPEN' ? <span className="badge open">Activa</span> : <span className="badge active">Resuelta</span>}
                  {x.resolvedAt && <div className="hint">{instant(x.resolvedAt)}</div>}
                  {x.resolutionReason && <div className="hint" style={{ maxWidth: 280 }}>{x.resolutionReason}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Novedades retroactivas identificadas</h2>
      <p className="hint">
        Cambios integrados que alcanzan una nómina regular cerrada. La nómina cerrada no se modifica; quedan identificados
        para su proceso de corrección.
      </p>
      <div style={{ overflowX: 'auto' }}>
        <table className="table">
          <thead>
            <tr><th>Colaborador</th><th>Período cerrado</th><th>Antecedente</th><th>Días alcanzados</th><th>Estado</th><th>Identificado</th></tr>
          </thead>
          <tbody>
            {retro.length === 0 && <tr><td colSpan={6} className="hint">Sin novedades retroactivas</td></tr>}
            {retro.map((r) => (
              <tr key={r.id}>
                <td>{r.employeeName ?? '—'}</td>
                <td>{String(r.process.payrollPeriod.month).padStart(2, '0')}-{r.process.payrollPeriod.year}</td>
                <td>{r.itemCode}</td>
                <td>{range(r.impactFrom, r.impactTo)}</td>
                <td>{r.status === 'PENDING_CORRECTION' ? 'Pendiente de corrección' : r.status}</td>
                <td>{instant(r.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
