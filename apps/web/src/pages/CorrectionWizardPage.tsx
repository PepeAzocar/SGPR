import { Fragment, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import type { LaborRegime, LegalEntity, PayrollPeriod, PayrollProcessView } from '../api/types';

/**
 * COR-01: asistente guiado de nóminas de corrección en cuatro etapas
 * (crear → colaboradores → calcular → revisar y cerrar). Siempre abre la etapa pendiente.
 */
type StepKey = 'create' | 'employees' | 'calculate' | 'review';
interface WizardState {
  process: PayrollProcessView;
  reason: string | null;
  reasonValid: boolean;
  minReason: number;
  steps: Array<{ key: StepKey; label: string; status: 'done' | 'current' | 'pending' }>;
  current: StepKey | null;
  stale: boolean;
  selectedCount: number;
  selection: Array<{ employeeId: string; rut: string | null; name: string; addedBy: string; addedAt: string }>;
  lastRun: null | { id: string; runNumber: number; status: string; createdBy: string | null; createdAt: string; selected: number; calculated: number; inconsistent: number; noDifference: number; errors: number };
  circuit: null | { id: string; name: string; scope: string; levels: Array<{ level: number; label: string; permissionCode: string }> };
  decisions: Array<{ id: string; level: number; levelLabel: string; decision: 'APROBADA' | 'RECHAZADA'; userEmail: string; comment: string | null; createdAt: string; runId: string }>;
  approvalHistory: WizardState['decisions'];
  approval: null | { nextLevel: { level: number; label: string } | null; rejected: boolean; complete: boolean };
  can: { edit: boolean; calculate: boolean; approve: boolean; close: boolean; cancel: boolean };
  reasons: { calculate: string[]; approve: string[]; close: string[] };
  log: Array<{ id: string; operation: string; result: string; userEmail: string; reason: string | null; detail: unknown; createdAt: string }>;
}
interface Candidate { employeeId: string; rut: string | null; name: string; inRegular: boolean; regularNet: string | null; pendingRetroactivity: boolean; selected: boolean }
interface ComparisonRow {
  employeeId: string; rut: string | null; name: string; status: 'CON_DIFERENCIA' | 'SIN_DIFERENCIA' | 'ERROR' | 'SIN_CALCULO'; message: string | null;
  originalNet: string | null; recalculatedNet: string | null; differenceNet: string;
  lines: Array<{ conceptCode: string; conceptName: string; bucket: string; original: string; recalculated: string; difference: string }>;
  totals: Record<'original' | 'recalculated' | 'difference', Record<'haberes' | 'descuentos' | 'imposiciones' | 'impuestos' | 'otrosDescuentos' | 'aportesEmpleador' | 'liquido', string>>;
}
interface Comparison { runId: string | null; runNumber: number | null; rows: ComparisonRow[]; totalDifferenceNet: string }

const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const money = (v: string | null | undefined) => (v == null ? '—' : `$${Math.round(Number(v)).toLocaleString('es-CL')}`);
const when = (d: string) => new Date(d).toLocaleString('es-CL', { timeZone: 'America/Santiago' });
const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : 'No se pudo completar la operación');
const OPS: Record<string, string> = {
  CREAR: 'Creación', MOTIVO: 'Motivo actualizado', COLABORADORES_AGREGAR: 'Colaboradores agregados', COLABORADORES_RETIRAR: 'Colaboradores retirados',
  CALCULAR: 'Cálculo de corrección', APROBAR: 'Aprobación', RECHAZAR: 'Rechazo', CERRAR: 'Cierre definitivo', ANULAR: 'Anulación',
};
const BUCKET: Record<string, string> = { HABER: 'Haberes', IMPOSICION: 'Imposiciones', IMPUESTO: 'Impuestos', OTRO_DESCUENTO: 'Otros descuentos', APORTE_EMPLEADOR: 'Aportes del empleador', INFORMATIVO: 'Informativo' };
const STATUS_ROW: Record<ComparisonRow['status'], [string, string]> = {
  CON_DIFERENCIA: ['calculated', 'Con diferencia'], SIN_DIFERENCIA: ['active', 'Sin diferencia'], ERROR: ['inactive', 'Con observaciones'], SIN_CALCULO: ['open', 'Sin calcular'],
};

function Stepper({ state, active, onPick }: { state: WizardState; active: StepKey; onPick: (k: StepKey) => void }) {
  return (
    <ol style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8, listStyle: 'none', padding: 0, margin: '0 0 1rem' }}>
      {state.steps.map((s) => {
        const on = s.key === active;
        return (
          <li key={s.key}>
            <button type="button" onClick={() => onPick(s.key)} aria-current={on ? 'step' : undefined}
              style={{ width: '100%', textAlign: 'left', padding: '0.6rem 0.75rem', borderRadius: 10, border: `2px solid ${on ? 'var(--primary)' : 'var(--border)'}`,
                background: s.status === 'done' ? 'var(--primary-soft)' : 'var(--surface)', color: 'var(--text)', cursor: 'pointer' }}>
              <strong>{s.status === 'done' ? '✓ ' : s.status === 'current' ? '● ' : '○ '}{s.label}</strong>
              <div className="hint" style={{ margin: 0 }}>{s.status === 'done' ? 'Completada' : s.status === 'current' ? 'Pendiente (siguiente paso)' : 'Por realizar'}</div>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

const Reasons = ({ list }: { list: string[] }) => (list.length ? <ul className="hint" style={{ marginTop: 4 }}>{list.map((r) => <li key={r}>{r}</li>)}</ul> : null);

/** Etapa 1 sin corrección: período, empleador, régimen y motivo. Si ya hay una abierta, se continúa. */
function NewCorrection() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [periods, setPeriods] = useState<PayrollPeriod[]>([]);
  const [entities, setEntities] = useState<LegalEntity[]>([]);
  const [regimes, setRegimes] = useState<LaborRegime[]>([]);
  const [form, setForm] = useState({ payrollPeriodId: params.get('period') ?? '', legalEntityId: params.get('entity') ?? '', laborRegimeId: params.get('regime') ?? '', reason: '' });
  const [regulars, setRegulars] = useState<PayrollProcessView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all([api.get<PayrollPeriod[]>('/payroll-periods').then(setPeriods), api.get<LegalEntity[]>('/legal-entities').then(setEntities), api.get<LaborRegime[]>('/labor-regimes').then((r) => setRegimes(r.filter((x) => x.isActive)))]).catch((e) => setError(errMsg(e)));
  }, []);
  useEffect(() => {
    if (form.payrollPeriodId) api.get<PayrollProcessView[]>(`/payroll-processes?payrollPeriodId=${form.payrollPeriodId}`).then(setRegulars).catch(() => setRegulars([]));
  }, [form.payrollPeriodId]);

  const regular = regulars.find((p) => p.type === 'REGULAR' && p.legalEntityId === form.legalEntityId && p.laborRegimeId === form.laborRegimeId);
  const open = regulars.find((p) => p.type === 'CORRECTION' && p.legalEntityId === form.legalEntityId && p.laborRegimeId === form.laborRegimeId && ['DRAFT', 'CALCULATED', 'APPROVED'].includes(p.status));
  const blocked = regular && !regular.operations.createCorrection ? regular.gates.correction.reasons : [];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const r = await api.post<{ id: string }>('/payroll-corrections', form);
      navigate(`/payroll-corrections/${r.id}`, { replace: true });
    } catch (err) { setError(errMsg(err)); } finally { setBusy(false); }
  }

  return (
    <div className="card">
      <h2 style={{ marginTop: 0 }}>1. Crear corrección</h2>
      <p className="hint">Se crea sobre la nómina regular cerrada del período, empleador y régimen jurídico. La nómina regular y sus liquidaciones no se modifican.</p>
      {error && <p className="error">{error}</p>}
      <form onSubmit={submit} className="form-grid" style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
        <label>Período
          <select required value={form.payrollPeriodId} onChange={(e) => setForm({ ...form, payrollPeriodId: e.target.value })}>
            <option value="">Seleccione…</option>
            {periods.map((p) => <option key={p.id} value={p.id}>{MONTHS[p.month - 1]} {p.year} ({p.code})</option>)}
          </select>
        </label>
        <label>Empleador
          <select required value={form.legalEntityId} onChange={(e) => setForm({ ...form, legalEntityId: e.target.value })}>
            <option value="">Seleccione…</option>
            {entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </label>
        <label>Régimen jurídico
          <select required value={form.laborRegimeId} onChange={(e) => setForm({ ...form, laborRegimeId: e.target.value })}>
            <option value="">Seleccione…</option>
            {regimes.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </label>
        <label style={{ gridColumn: '1 / -1' }}>Motivo de la corrección (obligatorio, mínimo 10 caracteres)
          <textarea required minLength={10} maxLength={300} rows={3} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="Ej.: Bono de producción de noviembre informado después del cierre" />
        </label>
        <div style={{ gridColumn: '1 / -1' }}>
          {form.payrollPeriodId && form.legalEntityId && form.laborRegimeId && !regular && <p className="error">No existe la nómina regular de esa combinación.</p>}
          {regular && regular.status !== 'CLOSED' && <p className="error">La nómina regular aún no está cerrada definitivamente ({regular.statusLabel}).</p>}
          {open ? (
            <p className="hint"><strong>Ya existe la Corrección N° {open.correctionNumber} ({open.statusLabel}).</strong> No se crea otra: <Link to={`/payroll-corrections/${open.id}`}>Continuar corrección →</Link></p>
          ) : (
            <>
              <Reasons list={blocked} />
              <button type="submit" disabled={busy || !regular || form.reason.trim().length < 10 || blocked.length > 0}>Crear corrección y continuar</button>
            </>
          )}
        </div>
      </form>
    </div>
  );
}

function EmployeesStep({ id, state, reload, setMsg, setErr }: { id: string; state: WizardState; reload: (s?: WizardState) => void; setMsg: (m: string) => void; setErr: (m: string | null) => void }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState<Candidate[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const load = (term = q) => api.get<Candidate[]>(`/payroll-corrections/${id}/candidates${term ? `?q=${encodeURIComponent(term)}` : ''}`).then(setList).catch((e) => setErr(errMsg(e)));
  useEffect(() => { load(''); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [id, state.selectedCount]);
  const act = async (fn: () => Promise<{ state: WizardState }>, ok: string) => {
    setBusy(true); setErr(null);
    try { const r = await fn(); setPicked(new Set()); setMsg(ok); reload(r.state); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const toggle = (e: string) => setPicked((s) => { const n = new Set(s); if (n.has(e)) n.delete(e); else n.add(e); return n; });
  const available = list.filter((c) => !c.selected);

  return (
    <div className="card">
      <h2 style={{ marginTop: 0 }}>2. Seleccionar colaboradores</h2>
      <p className="hint">Incluya uno, varios o todos los colaboradores del proceso. Un cambio de selección exige volver a calcular.</p>
      <div className="row-actions" style={{ flexWrap: 'wrap', gap: 8 }}>
        <input placeholder="Buscar por RUN/RUT o nombre" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') load(); }} style={{ minWidth: 240 }} />
        <button type="button" onClick={() => load()}>Buscar</button>
        {state.can.edit && <button type="button" disabled={busy || picked.size === 0} onClick={() => act(() => api.post(`/payroll-corrections/${id}/employees`, { employeeIds: [...picked] }), `${picked.size} colaborador(es) agregado(s)`)}>Agregar seleccionados ({picked.size})</button>}
        {state.can.edit && <button type="button" disabled={busy} onClick={() => window.confirm('¿Incluir a todos los colaboradores del proceso?') && act(() => api.post(`/payroll-corrections/${id}/employees`, { all: true }), 'Todos los colaboradores incluidos')}>Incluir todos</button>}
      </div>
      <div style={{ display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', marginTop: 12 }}>
        <div>
          <strong>Disponibles ({available.length})</strong>
          <div style={{ overflowX: 'auto', maxHeight: 360 }}>
            <table className="table nested">
              <thead><tr><th></th><th>RUN</th><th>Nombre</th><th>Nómina regular</th></tr></thead>
              <tbody>
                {available.length === 0 && <tr><td colSpan={4} className="empty">Sin colaboradores disponibles</td></tr>}
                {available.map((c) => (
                  <tr key={c.employeeId} onClick={() => state.can.edit && toggle(c.employeeId)} style={{ cursor: state.can.edit ? 'pointer' : undefined }}>
                    <td><input type="checkbox" aria-label={`Seleccionar ${c.name}`} disabled={!state.can.edit} checked={picked.has(c.employeeId)} onChange={() => toggle(c.employeeId)} onClick={(e) => e.stopPropagation()} /></td>
                    <td>{c.rut ?? '—'}</td>
                    <td>{c.name}{c.pendingRetroactivity && <span className="badge open" style={{ marginLeft: 6 }}>Novedad rezagada</span>}</td>
                    <td>{c.inRegular ? money(c.regularNet) : <span className="hint">Sin liquidación</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <div>
          <strong>Incluidos en la corrección ({state.selection.length})</strong>
          <div style={{ overflowX: 'auto', maxHeight: 360 }}>
            <table className="table nested">
              <thead><tr><th>RUN</th><th>Nombre</th><th>Incluido por</th><th></th></tr></thead>
              <tbody>
                {state.selection.length === 0 && <tr><td colSpan={4} className="empty">Aún no hay colaboradores incluidos</td></tr>}
                {state.selection.map((s) => (
                  <tr key={s.employeeId} style={{ background: 'var(--primary-soft)' }}>
                    <td>{s.rut ?? '—'}</td><td><strong>✓ {s.name}</strong></td><td className="hint">{s.addedBy}<br />{when(s.addedAt)}</td>
                    <td>{state.can.edit && <button type="button" disabled={busy} onClick={() => act(() => api.post(`/payroll-corrections/${id}/employees/remove`, { employeeIds: [s.employeeId] }), `${s.name} retirado de la corrección`)}>Retirar</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

function ComparisonView({ data }: { data: Comparison }) {
  const [open, setOpen] = useState<string | null>(null);
  const keys: Array<[keyof ComparisonRow['totals']['original'], string]> = [['haberes', 'Haberes'], ['descuentos', 'Descuentos'], ['imposiciones', 'Imposiciones'], ['impuestos', 'Impuestos'], ['liquido', 'Líquido']];
  return (
    <div style={{ overflowX: 'auto' }}>
      <table className="table">
        <thead><tr><th>Colaborador</th><th>Resultado</th><th>Líquido original</th><th>Líquido recalculado</th><th>Diferencia</th><th></th></tr></thead>
        <tbody>
          {data.rows.map((r) => (
            <Fragment key={r.employeeId}>
              <tr>
                <td><strong>{r.name}</strong><div className="hint">{r.rut ?? ''}</div></td>
                <td><span className={`badge ${STATUS_ROW[r.status][0]}`}>{STATUS_ROW[r.status][1]}</span>{r.message && <div className="hint">{r.message}</div>}</td>
                <td>{money(r.originalNet)}</td><td>{money(r.recalculatedNet)}</td>
                <td><strong style={{ color: Number(r.differenceNet) < 0 ? 'var(--danger)' : undefined }}>{money(r.differenceNet)}</strong>{Number(r.differenceNet) < 0 && <div className="hint">Saldo por cobrar (sin descuento automático)</div>}</td>
                <td><button type="button" onClick={() => setOpen(open === r.employeeId ? null : r.employeeId)}>{open === r.employeeId ? 'Ocultar' : 'Ver detalle'}</button></td>
              </tr>
              {open === r.employeeId && (
                <tr><td colSpan={6}>
                  <table className="table nested">
                    <thead><tr><th>Rubro</th><th>Original</th><th>Recalculada</th><th>Diferencia</th></tr></thead>
                    <tbody>{keys.map(([k, l]) => <tr key={k}><td><strong>{l}</strong></td><td>{money(r.totals.original[k])}</td><td>{money(r.totals.recalculated[k])}</td><td><strong>{money(r.totals.difference[k])}</strong></td></tr>)}</tbody>
                  </table>
                  <table className="table nested">
                    <thead><tr><th>Concepto</th><th>Rubro</th><th>Original</th><th>Recalculada</th><th>Diferencia</th></tr></thead>
                    <tbody>
                      {r.lines.map((l) => (
                        <tr key={l.conceptCode} style={Number(l.difference) !== 0 ? { background: 'var(--primary-soft)' } : undefined}>
                          <td>{l.conceptName} <span className="hint">{l.conceptCode}</span></td><td>{BUCKET[l.bucket] ?? l.bucket}</td>
                          <td>{money(l.original)}</td><td>{money(l.recalculated)}</td><td><strong>{Number(l.difference) !== 0 ? money(l.difference) : '—'}</strong></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </td></tr>
              )}
            </Fragment>
          ))}
        </tbody>
        <tfoot><tr><td colSpan={4}><strong>Diferencia total de líquidos</strong></td><td><strong>{money(data.totalDifferenceNet)}</strong></td><td /></tr></tfoot>
      </table>
    </div>
  );
}

export function CorrectionWizardPage() {
  const { id } = useParams();
  if (!id || id === 'new') {
    return (
      <div>
        <div className="page-header"><h1>Nueva nómina de corrección</h1><Link to="/payroll-processes">← Procesos de nómina</Link></div>
        <NewCorrection />
      </div>
    );
  }
  return <Wizard id={id} />;
}

function Wizard({ id }: { id: string }) {
  const [state, setState] = useState<WizardState | null>(null);
  const [active, setActive] = useState<StepKey>('create');
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const apply = (s: WizardState, jump = true) => {
    setState(s);
    setReason(s.reason ?? '');
    if (jump) setActive(s.current ?? 'review');
  };
  const load = (jump = true) => api.get<WizardState>(`/payroll-corrections/${id}`).then((s) => apply(s, jump)).catch((e) => setErr(errMsg(e)));
  const reload = (s?: WizardState) => (s ? apply(s) : load());
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [id]);
  useEffect(() => {
    if (active === 'review' && state?.lastRun) api.get<Comparison>(`/payroll-corrections/${id}/comparison`).then(setComparison).catch((e) => setErr(errMsg(e)));
  }, [active, id, state?.lastRun?.id, state?.process.status]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true); setErr(null); setMsg(null);
    try { const r = (await fn()) as WizardState | { state: WizardState }; setMsg(ok); apply('state' in r ? r.state : r); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };

  const p = state?.process;
  const progress = useMemo(() => (state ? state.steps.filter((s) => s.status === 'done').length : 0), [state]);
  if (!state || !p) return <div><h1>Nómina de corrección</h1>{err ? <p className="error">{err}</p> : <p className="hint">Cargando…</p>}</div>;
  const terminal = p.status === 'CLOSED' || p.status === 'CANCELLED';

  return (
    <div>
      <div className="page-header">
        <h1>Corrección N° {p.correctionNumber} · {p.payrollPeriod.code}</h1>
        <Link to="/payroll-processes">← Procesos de nómina</Link>
      </div>
      <div className="card" style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem 1.5rem', alignItems: 'center' }}>
        <div><span className="hint">Empleador</span><br /><strong>{p.legalEntity.name}</strong></div>
        <div><span className="hint">Régimen</span><br /><strong>{p.laborRegime.name}</strong></div>
        <div><span className="hint">Estado</span><br /><span className={`badge ${p.status === 'CLOSED' ? 'closed' : p.status === 'CANCELLED' ? 'cancelled' : p.status === 'DRAFT' ? 'open' : 'calculated'}`}>{p.statusLabel}</span></div>
        <div><span className="hint">Avance</span><br /><strong>{progress} de 4 etapas</strong></div>
        <div><span className="hint">Colaboradores incluidos</span><br /><strong>{state.selectedCount}</strong></div>
        {state.lastRun && <div><span className="hint">Último cálculo</span><br /><strong>N° {state.lastRun.runNumber}</strong> · {when(state.lastRun.createdAt)}</div>}
        {p.calendar && <div><span className="hint">Ventana de corrección</span><br />{p.calendar.correction.from} al {p.calendar.correction.to}</div>}
      </div>
      {err && <p className="error">{err}</p>}
      {msg && <p className="hint"><strong>{msg}</strong></p>}
      {p.status === 'CANCELLED' && <p className="error">Esta corrección está anulada. Su historial se conserva.</p>}
      {p.status === 'CLOSED' && <p className="hint"><strong>Corrección cerrada definitivamente por {p.closedBy}.</strong> Sus liquidaciones de corrección quedaron en el historial y el portal del colaborador, diferenciadas de la regular.</p>}

      <Stepper state={state} active={active} onPick={setActive} />

      {active === 'create' && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>1. Crear corrección</h2>
          <p className="hint">Corrección N° {p.correctionNumber} sobre la nómina regular cerrada de {p.payrollPeriod.code}. Creada por {p.events?.[0]?.createdBy ?? '—'}.</p>
          <label style={{ display: 'block' }}>Motivo (obligatorio, mínimo {state.minReason} caracteres)
            <textarea rows={3} maxLength={300} value={reason} disabled={!state.can.edit} onChange={(e) => setReason(e.target.value)} style={{ width: '100%' }} />
          </label>
          {!state.reasonValid && <p className="error">El motivo registrado es insuficiente: descríbalo para continuar.</p>}
          <div className="row-actions">
            {state.can.edit && <button type="button" disabled={busy || reason.trim().length < state.minReason || reason.trim() === (state.reason ?? '').trim()} onClick={() => act(() => api.patch(`/payroll-corrections/${id}/reason`, { reason }), 'Motivo registrado')}>Guardar motivo</button>}
            {state.reasonValid && <button type="button" onClick={() => setActive('employees')}>Siguiente: colaboradores →</button>}
          </div>
        </div>
      )}

      {active === 'employees' && <EmployeesStep id={id} state={state} reload={reload} setMsg={setMsg} setErr={setErr} />}

      {active === 'calculate' && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>3. Calcular corrección</h2>
          <p className="hint">El motor de remuneraciones recalcula a los {state.selectedCount} colaborador(es) incluidos con las reglas legales vigentes del período {p.payrollPeriod.code} y liquida solo la diferencia frente a lo ya pagado (regular + correcciones anteriores aprobadas). Los registros originales no se alteran.</p>
          {state.stale && state.lastRun && state.lastRun.status !== 'FAILED' && <p className="error">La selección cambió después del último cálculo: vuelva a calcular.</p>}
          {state.lastRun?.status === 'FAILED' && <p className="error">El último cálculo falló: revise las observaciones de los colaboradores y vuelva a calcular.</p>}
          {!state.stale && state.lastRun && p.status === 'DRAFT' && (
            <p className="hint"><strong>El último cálculo no arrojó diferencias</strong> respecto de lo ya liquidado: no hay montos que aprobar ni pagar. Si faltan antecedentes, regístrelos y vuelva a calcular; si no corresponde corregir, anule la corrección con su motivo.</p>
          )}
          <button type="button" className="primary" style={{ fontSize: '1.05rem', padding: '0.7rem 1.4rem' }} disabled={busy || !state.can.calculate}
            onClick={() => act(async () => { const r = await api.post<{ result: { calculated: number; noDifference: number; errors: number }; state: WizardState }>(`/payroll-corrections/${id}/calculate`); setMsg(null); return r; }, 'Cálculo de corrección terminado')}>
            {busy ? 'Calculando…' : state.lastRun ? 'Volver a calcular corrección' : 'Calcular corrección'}
          </button>
          <Reasons list={state.reasons.calculate} />
          {state.lastRun && (
            <p className="hint">Ejecución N° {state.lastRun.runNumber} por {state.lastRun.createdBy} ({when(state.lastRun.createdAt)}): {state.lastRun.selected} evaluado(s), {state.lastRun.calculated} con diferencia, {state.lastRun.noDifference} sin diferencia, {state.lastRun.errors - state.lastRun.noDifference > 0 ? state.lastRun.errors - state.lastRun.noDifference : 0} con observaciones.
              {!state.stale && <> <button type="button" onClick={() => setActive('review')}>Ver resultados →</button></>}</p>
          )}
        </div>
      )}

      {active === 'review' && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>4. Revisar y cerrar</h2>
          {!state.lastRun ? <p className="hint">Aún no hay cálculo para revisar.</p> : comparison ? <ComparisonView data={comparison} /> : <p className="hint">Cargando comparación…</p>}

          <h3>Circuito de aprobación{state.circuit ? ` · ${state.circuit.name}` : ''}</h3>
          {!state.circuit && <p className="error">No hay circuito de aprobación configurado.</p>}
          {state.circuit && (
            <table className="table nested">
              <thead><tr><th>Nivel</th><th>Responsable</th><th>Decisión</th><th>Usuario</th><th>Fecha y hora</th><th>Comentario</th></tr></thead>
              <tbody>
                {state.circuit.levels.map((l) => {
                  const d = state.decisions.find((x) => x.level === l.level);
                  return (
                    <tr key={l.level}>
                      <td>{l.level}</td><td>{l.label}<div className="hint">{l.permissionCode}</div></td>
                      <td>{d ? <span className={`badge ${d.decision === 'APROBADA' ? 'active' : 'inactive'}`}>{d.decision === 'APROBADA' ? 'Aprobada' : 'Rechazada'}</span> : state.approval?.nextLevel?.level === l.level ? <span className="badge open">Pendiente</span> : '—'}</td>
                      <td>{d?.userEmail ?? ''}</td><td>{d ? when(d.createdAt) : ''}</td><td>{d?.comment ?? ''}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <p className="hint">Quien solicita o calcula no puede aprobar, y cada nivel lo decide una persona distinta. Un rechazo exige recalcular.</p>
          {p.status === 'CALCULATED' && (
            <div style={{ display: 'grid', gap: 8, maxWidth: 640 }}>
              <label>Comentario de la decisión {state.approval?.nextLevel ? `(nivel ${state.approval.nextLevel.level}: ${state.approval.nextLevel.label})` : ''}
                <textarea rows={2} maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} style={{ width: '100%' }} />
              </label>
              <div className="row-actions">
                <button type="button" disabled={busy || !state.can.approve} onClick={() => window.confirm('¿Aprobar el cálculo de esta corrección en su nivel?') && act(() => api.post(`/payroll-corrections/${id}/decision`, { decision: 'APROBAR', comment }), 'Aprobación registrada')}>Aprobar</button>
                <button type="button" disabled={busy || !state.can.approve || comment.trim().length < 10} onClick={() => window.confirm('¿Rechazar el cálculo? Deberá recalcularse.') && act(() => api.post(`/payroll-corrections/${id}/decision`, { decision: 'RECHAZAR', comment }), 'Rechazo registrado')}>Rechazar</button>
              </div>
              <Reasons list={state.reasons.approve} />
            </div>
          )}
          {p.status === 'APPROVED' && (
            <div>
              <button type="button" disabled={busy || !state.can.close} onClick={() => {
                const r = window.prompt('Cierre DEFINITIVO de la corrección. Las diferencias quedarán como liquidaciones finales y las negativas como saldo por cobrar. Indique la observación del cierre:');
                if (r !== null) act(() => api.post(`/payroll-corrections/${id}/close`, { reason: r.trim() || undefined }), 'Corrección cerrada definitivamente');
              }}>Cerrar corrección definitivamente</button>
              <Reasons list={state.reasons.close} />
            </div>
          )}
        </div>
      )}

      {!terminal && state.can.cancel && (
        <p><button type="button" disabled={busy} onClick={() => { const r = window.prompt('Motivo de la anulación (mínimo 10 caracteres):'); if (r?.trim()) act(() => api.post(`/payroll-corrections/${id}/cancel`, { reason: r.trim() }), 'Corrección anulada'); }}>Anular corrección</button></p>
      )}

      <details className="card">
        <summary><strong>Bitácora de la corrección</strong> ({state.log.length} operaciones · transiciones: {p.events?.length ?? 0})</summary>
        <table className="table nested">
          <thead><tr><th>Fecha y hora</th><th>Operación</th><th>Resultado</th><th>Usuario</th><th>Motivo / detalle</th></tr></thead>
          <tbody>
            {state.log.map((l) => (
              <tr key={l.id}><td>{when(l.createdAt)}</td><td>{OPS[l.operation] ?? l.operation}</td><td><span className={`badge ${l.result === 'OK' ? 'active' : 'inactive'}`}>{l.result}</span></td><td>{l.userEmail}</td>
                <td>{l.reason}{l.detail ? <div className="hint" style={{ wordBreak: 'break-word' }}>{JSON.stringify(l.detail)}</div> : null}</td></tr>
            ))}
            {p.events?.map((e) => <tr key={e.id}><td>{when(e.createdAt)}</td><td>Estado: {e.toStatus}</td><td /><td>{e.createdBy}</td><td>{e.reason}</td></tr>)}
          </tbody>
        </table>
      </details>
    </div>
  );
}
