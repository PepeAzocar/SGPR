import { Fragment, useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import type { LaborRegime, LegalEntity, PayrollGate, PayrollPeriod, PayrollProcessStatus, PayrollProcessView } from '../api/types';
import { fmtDay, todayChile, WindowBadge } from './PayrollCalendarPage';

const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

const STATUS_LABEL: Record<PayrollProcessStatus, string> = {
  PLANNED: 'Programado',
  INTEGRATION_OPEN: 'Integración abierta',
  CALCULATION_OPEN: 'Cálculo abierto',
  CALCULATED: 'Calculado',
  DRAFT: 'Borrador',
  APPROVED: 'Aprobado',
  CLOSED: 'Cerrado definitivo',
  CANCELLED: 'Anulado',
};

const STATUS_BADGE: Record<PayrollProcessStatus, string> = {
  PLANNED: 'open',
  INTEGRATION_OPEN: 'open',
  CALCULATION_OPEN: 'open',
  CALCULATED: 'calculated',
  DRAFT: 'open',
  APPROVED: 'calculated',
  CLOSED: 'closed',
  CANCELLED: 'cancelled',
};

const GATES: Array<{ key: keyof PayrollProcessView['gates']; label: string; correctionLabel?: string }> = [
  { key: 'integration', label: 'Integración' },
  { key: 'regularCalculation', label: 'Cálculo regular' },
  { key: 'close', label: 'Cierre definitivo' },
  { key: 'correction', label: 'Corrección', correctionLabel: 'Cálculo de corrección' },
];

function GateChip({ label, gate }: { label: string; gate: PayrollGate }) {
  return (
    <span className={`badge ${gate.allowed ? 'active' : 'inactive'}`} title={gate.allowed ? 'Habilitado hoy' : gate.reasons.join('\n')} style={{ marginRight: 4, marginBottom: 4, display: 'inline-block' }}>
      {gate.allowed ? '✓' : '✕'} {label}
    </span>
  );
}

/**
 * Procesos de nómina (B3): uno regular por empleador + período + régimen y sus
 * correcciones. Muestra el estado, la programación aplicable y las operaciones
 * habilitadas hoy según las puertas del backend.
 */
export function PayrollProcessesPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const isAdmin = user?.role === 'ADMIN';
  const canOperate = user?.role === 'ADMIN' || user?.role === 'RRHH';
  const [periods, setPeriods] = useState<PayrollPeriod[]>([]);
  const [periodId, setPeriodId] = useState('');
  const [processes, setProcesses] = useState<PayrollProcessView[]>([]);
  const [entities, setEntities] = useState<LegalEntity[]>([]);
  const [regimes, setRegimes] = useState<LaborRegime[]>([]);
  const [newEntity, setNewEntity] = useState('');
  const [newRegime, setNewRegime] = useState('');
  const [expanded, setExpanded] = useState<PayrollProcessView | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const today = todayChile();

  async function loadProcesses(id = periodId) {
    setProcesses(id ? await api.get<PayrollProcessView[]>(`/payroll-processes?payrollPeriodId=${id}`) : []);
  }

  useEffect(() => {
    Promise.all([
      api.get<PayrollPeriod[]>('/payroll-periods').then((list) => {
        setPeriods(list);
        setPeriodId((list.find((p) => p.code === today.slice(0, 7)) ?? list[0])?.id ?? '');
      }),
      // REV-01: empleadores y regímenes solo alimentan el formulario de creación (administrador); un perfil
      // sin permisos de personas (p. ej., revisor de correcciones) no debe ver un error por ello.
      ...(isAdmin ? [
        api.get<LegalEntity[]>('/legal-entities').then(setEntities).catch(() => setEntities([])),
        api.get<LaborRegime[]>('/labor-regimes').then((r) => setRegimes(r.filter((x) => x.isActive))).catch(() => setRegimes([])),
      ] : []),
    ]).catch((err) => setError(err instanceof ApiError ? err.message : 'Error al cargar'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setExpanded(null);
    loadProcesses().catch((err) => setError(err instanceof ApiError ? err.message : 'Error al cargar los procesos'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [periodId]);

  async function run(action: () => Promise<unknown>, ok: string) {
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      await action();
      setMessage(ok);
      await loadProcesses();
      if (expanded) setExpanded(await api.get<PayrollProcessView>(`/payroll-processes/${expanded.id}`));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo completar la operación');
    } finally {
      setBusy(false);
    }
  }

  const generate = () =>
    run(async () => {
      const r = await api.post<{ combinations: number; created: number }>('/payroll-processes/generate', { payrollPeriodId: periodId });
      setMessage(`Combinaciones empleador/régimen con contratos vigentes: ${r.combinations}; procesos creados: ${r.created}`);
    }, 'Procesos generados');

  function createOne(e: FormEvent) {
    e.preventDefault();
    run(() => api.post('/payroll-processes', { payrollPeriodId: periodId, legalEntityId: newEntity, laborRegimeId: newRegime }), 'Proceso regular creado');
  }

  const transition = (p: PayrollProcessView, to: string, label: string) => {
    if (window.confirm(`¿${label}? (${p.legalEntity.name} · ${p.laborRegime.name})`)) run(() => api.post(`/payroll-processes/${p.id}/transition`, { to }), `${label}: listo`);
  };
  const close = (p: PayrollProcessView) => {
    if (window.confirm(`¿Cerrar DEFINITIVAMENTE la nómina regular de ${p.legalEntity.name} · ${p.laborRegime.name}? Sus liquidaciones quedarán inmodificables.`)) {
      run(() => api.post(`/payroll-processes/${p.id}/close`, {}), 'Nómina regular cerrada definitivamente');
    }
  };
  // COR-01: las correcciones se crean y operan en el asistente guiado.
  const correction = (p: PayrollProcessView) =>
    navigate(`/payroll-corrections/new?period=${p.payrollPeriodId}&entity=${p.legalEntityId}&regime=${p.laborRegimeId}`);
  const openCorrectionOf = (regularId: string) =>
    processes.find((x) => x.type === 'CORRECTION' && x.regularProcess?.id === regularId && ['DRAFT', 'CALCULATED', 'APPROVED'].includes(x.status));
  const openCorrections = processes.filter((x) => x.type === 'CORRECTION' && ['DRAFT', 'CALCULATED', 'APPROVED'].includes(x.status));
  const toggle = async (p: PayrollProcessView) => {
    if (expanded?.id === p.id) return setExpanded(null);
    try {
      setExpanded(await api.get<PayrollProcessView>(`/payroll-processes/${p.id}`));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo cargar el proceso');
    }
  };

  const period = periods.find((p) => p.id === periodId);

  return (
    <div>
      <div className="page-header">
        <h1>Procesos de nómina</h1>
        {isAdmin && periodId && (
          <div className="row-actions">
            <button onClick={generate} disabled={busy}>Generar procesos regulares del período</button>
          </div>
        )}
      </div>
      <p className="hint">
        Cada empleador y régimen jurídico tiene su propia nómina regular (única) y sus correcciones. Las operaciones se habilitan
        según el estado del proceso y el calendario (hoy: {fmtDay(today)}, hora de Chile).
      </p>
      {error && <p className="error">{error}</p>}
      {message && <p className="hint"><strong>{message}</strong></p>}
      {openCorrections.length > 0 && (
        <div className="card" style={{ borderLeft: '4px solid var(--primary)' }}>
          <strong>Correcciones en curso</strong>
          {openCorrections.map((c) => (
            <div key={c.id} className="row-actions" style={{ alignItems: 'center', flexWrap: 'wrap', marginTop: 6 }}>
              <span>Corrección N° {c.correctionNumber} · {c.payrollPeriod.code} · {c.legalEntity.name} · {c.laborRegime.name} · <span className={`badge ${STATUS_BADGE[c.status]}`}>{c.statusLabel}</span></span>
              <button type="button" className="primary" onClick={() => navigate(`/payroll-corrections/${c.id}`)}>Continuar corrección</button>
            </div>
          ))}
        </div>
      )}

      <div className="contract-filter">
        <label>
          Período de nómina
          <select value={periodId} onChange={(e) => setPeriodId(e.target.value)}>
            {periods.length === 0 && <option value="">Sin períodos</option>}
            {periods.map((p) => (
              <option key={p.id} value={p.id}>
                {MONTHS[p.month - 1]} {p.year} ({p.code ?? '—'})
              </option>
            ))}
          </select>
        </label>
        {isAdmin && periodId && (
          <form className="row-actions" onSubmit={createOne}>
            <select value={newEntity} onChange={(e) => setNewEntity(e.target.value)} required aria-label="Empleador">
              <option value="">Empleador...</option>
              {entities.map((x) => (
                <option key={x.id} value={x.id}>{x.name}</option>
              ))}
            </select>
            <select value={newRegime} onChange={(e) => setNewRegime(e.target.value)} required aria-label="Régimen jurídico">
              <option value="">Régimen jurídico...</option>
              {regimes.map((x) => (
                <option key={x.id} value={x.id}>{x.name}</option>
              ))}
            </select>
            <button type="submit" disabled={busy}>Crear proceso regular</button>
          </form>
        )}
      </div>

      <div style={{ overflowX: 'auto' }}>
      <table className="table">
        <thead>
          <tr>
            <th>Proceso</th>
            <th>Empleador · Régimen</th>
            <th>Estado</th>
            <th>Programación aplicable</th>
            <th>Operaciones habilitadas hoy</th>
            <th>Liquidaciones vigentes</th>
            <th>Acciones</th>
          </tr>
        </thead>
        <tbody>
          {processes.length === 0 && (
            <tr>
              <td colSpan={7} className="empty">{period ? 'El período no tiene procesos de nómina.' : 'Seleccione un período.'}</td>
            </tr>
          )}
          {processes.map((p) => (
            <Fragment key={p.id}>
              <tr>
                <td>
                  <strong>{p.type === 'REGULAR' ? 'Nómina regular' : `Corrección N° ${p.correctionNumber}`}</strong>
                  <div className="hint">{p.payrollPeriod.code}{p.description ? ` · ${p.description}` : ''}</div>
                </td>
                <td>
                  {p.legalEntity.name}
                  <div className="hint">{p.laborRegime.name}{p.laborRegime.engineRegime ? '' : ' · sin motor de cálculo'}</div>
                </td>
                <td>
                  <span className={`badge ${STATUS_BADGE[p.status]}`}>{p.statusLabel}</span>
                  {p.paymentLockedAt && <div className="hint">Pagos autorizados</div>}
                  {p.closedAt && <div className="hint">Cerrado por {p.closedBy}</div>}
                </td>
                <td>
                  {p.calendar ? (
                    <>
                      <div className="hint"><strong>{p.calendar.scope === 'COMUN' ? 'Programación común' : 'Programación específica'}</strong></div>
                      <WindowBadge label="Integración" from={p.calendar.integration.from} to={p.calendar.integration.to} today={p.today} />
                      <WindowBadge label="Cálculo" from={p.calendar.regular.from} to={p.calendar.regular.to} today={p.today} />
                      <WindowBadge label="Corrección" from={p.calendar.correction.from} to={p.calendar.correction.to} today={p.today} />
                    </>
                  ) : (
                    <span className="legacy-debt">Sin calendario</span>
                  )}
                </td>
                <td>
                  {GATES.filter((g) => p.type === 'REGULAR' || g.key === 'correction').map((g) => (
                    <GateChip key={g.key} label={p.type === 'CORRECTION' && g.correctionLabel ? g.correctionLabel : g.label} gate={p.gates[g.key]} />
                  ))}
                </td>
                <td>{p._count.results}</td>
                <td className="row-actions">
                  {canOperate && p.operations.openIntegration && <button disabled={busy} onClick={() => transition(p, 'INTEGRATION_OPEN', 'Abrir integración')}>Abrir integración</button>}
                  {canOperate && p.operations.openCalculation && <button disabled={busy} onClick={() => transition(p, 'CALCULATION_OPEN', 'Abrir cálculo')}>Abrir cálculo</button>}
                  {isAdmin && p.operations.close && <button disabled={busy} onClick={() => close(p)}>Cerrar definitivo</button>}
                  {p.type === 'REGULAR' && openCorrectionOf(p.id) && <button className="primary" onClick={() => navigate(`/payroll-corrections/${openCorrectionOf(p.id)!.id}`)}>Continuar corrección</button>}
                  {canOperate && p.operations.createCorrection && !openCorrectionOf(p.id) && <button disabled={busy} onClick={() => correction(p)}>Nueva corrección</button>}
                  {p.type === 'CORRECTION' && (
                    <button className={['DRAFT', 'CALCULATED', 'APPROVED'].includes(p.status) ? 'primary' : undefined} onClick={() => navigate(`/payroll-corrections/${p.id}`)}>
                      {['DRAFT', 'CALCULATED', 'APPROVED'].includes(p.status) ? 'Continuar corrección' : 'Ver corrección'}
                    </button>
                  )}
                  <button onClick={() => toggle(p)}>{expanded?.id === p.id ? 'Ocultar' : 'Detalle'}</button>
                </td>
              </tr>
              {expanded?.id === p.id && (
                <tr>
                  <td colSpan={7}>
                    <div className="card">
                      <strong>Motivos de las operaciones no habilitadas</strong>
                      <ul>
                        {GATES.filter((g) => !expanded.gates[g.key].allowed && (expanded.type === 'REGULAR' || g.key === 'correction')).map((g) => (
                          <li key={g.key}>
                            <strong>{g.label}:</strong> {expanded.gates[g.key].reasons.join('; ')}
                          </li>
                        ))}
                      </ul>
                      <strong>Bitácora del proceso</strong>
                      <table className="table nested">
                        <tbody>
                          {expanded.events?.map((e) => (
                            <tr key={e.id}>
                              <td>{new Date(e.createdAt).toLocaleString('es-CL', { timeZone: 'America/Santiago' })}</td>
                              <td>{e.fromStatus ? STATUS_LABEL[e.fromStatus] : '—'} → {STATUS_LABEL[e.toStatus]}</td>
                              <td>{e.reason ?? ''}</td>
                              <td>{e.createdBy}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  );
}
