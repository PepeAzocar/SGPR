import { useCallback, useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { SearchSelect } from '../components/SearchSelect';

/**
 * Feriados, descansos y certificados — administración interna (RR.HH.). Cada acción exige su permiso
 * en el servidor; la pantalla solo muestra las pestañas que el usuario puede usar.
 */
type Req = { id: string; number: string; typeName: string; status: string; statusLabel: string; employeeName: string | null; employeeRut: string | null; startDate: string; endDate: string; businessDays: number; calendarDays: number; balanceBefore: number | null; balanceAfter: number | null; requiresSplitAgreement: boolean; currentStepLabel: string | null; comment: string | null; steps: Array<{ action: string; label: string | null; actorEmail: string; comment: string | null; at: string }>; documents: Array<{ id: string; number: string; kind: string; sha256: string | null }> };
type Emp = { employeeId: string; legalEntityId: string; name: string; rut: string | null; company: string };
const f = (d?: string | null) => (d ? `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}` : '—');
const err = (e: unknown) => (e instanceof Error ? e.message : 'Error');

const TABS = [
  { id: 'requests', label: 'Solicitudes', perm: 'vacations.view' },
  { id: 'balances', label: 'Saldos y valorización', perm: 'vacations.view' },
  { id: 'compensatory', label: 'Descansos compensatorios', perm: 'vacations.view' },
  { id: 'proposals', label: 'Ajustes (doble control)', perm: 'vacations.view' },
  { id: 'calendar', label: 'Calendario y normas', perm: 'vacations.view' },
  { id: 'certificates', label: 'Certificados', perm: 'certificates.manage' },
  { id: 'auditor', label: 'Agente Auditor', perm: 'portal.audit' },
];

export function VacationsAdminPage() {
  const { user } = useAuth();
  const can = useCallback((p: string) => user?.role === 'ADMIN' || (user?.permissions ?? []).includes(p), [user]);
  const tabs = TABS.filter((t) => can(t.perm));
  const [tab, setTab] = useState(tabs[0]?.id ?? 'requests');
  const [employees, setEmployees] = useState<Emp[]>([]);
  useEffect(() => { if (can('vacations.view')) api.get<Emp[]>('/vacations/employees').then(setEmployees).catch(() => setEmployees([])); }, [can]);
  return (
    <div>
      <div className="page-header"><div><h1>Feriados, descansos y certificados</h1><p className="hint">Gestión interna del Portal del Colaborador. Los saldos se derivan de registros inmutables; toda corrección pasa por doble control.</p></div></div>
      <div className="tabs" role="tablist" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
        {tabs.map((t) => <button key={t.id} className={tab === t.id ? '' : 'secondary'} onClick={() => setTab(t.id)}>{t.label}</button>)}
      </div>
      {tab === 'requests' && <RequestsTab can={can} />}
      {tab === 'balances' && <BalancesTab employees={employees} can={can} />}
      {tab === 'compensatory' && <CompensatoryTab employees={employees} can={can} />}
      {tab === 'proposals' && <ProposalsTab employees={employees} can={can} />}
      {tab === 'calendar' && <CalendarTab can={can} />}
      {tab === 'certificates' && <CertificatesTab employees={employees} />}
      {tab === 'auditor' && <AuditorTab />}
    </div>
  );
}

function Box({ title, children }: { title: string; children: ReactNode }) { return <div className="card"><h2>{title}</h2>{children}</div>; }
function Msg({ ok, error }: { ok?: string; error?: string }) { return <>{ok && <div className="card" style={{ borderColor: '#bfe3cf' }}><strong>{ok}</strong></div>}{error && <div className="card" style={{ borderColor: '#f4c7c1', color: '#7a1b13' }}><strong>{error}</strong></div>}</>; }
function EmpSelect({ employees, value, onChange }: { employees: Emp[]; value: string; onChange: (v: string) => void }) {
  return <SearchSelect value={value} onChange={(e) => onChange(e.target.value)}><option value="">Seleccione colaborador…</option>{employees.map((e) => <option key={`${e.employeeId}:${e.legalEntityId}`} value={`${e.employeeId}:${e.legalEntityId}`}>{e.name} · {e.rut ?? 's/RUT'} · {e.company}</option>)}</SearchSelect>;
}

function RequestsTab({ can }: { can: (p: string) => boolean }) {
  const [status, setStatus] = useState('ENVIADA');
  const [rows, setRows] = useState<Req[]>([]);
  const [comment, setComment] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState(''); const [error, setError] = useState('');
  const load = useCallback(() => api.get<Req[]>(`/vacations/requests${status ? `?status=${status}` : ''}`).then(setRows).catch((e) => setError(err(e))), [status]);
  useEffect(() => { void load(); }, [load]);
  const act = async (path: string, body: unknown, ok: string) => { setMsg(''); setError(''); try { await api.post(path, body); setMsg(ok); await load(); } catch (e) { setError(err(e)); } };
  return (
    <>
      <Msg ok={msg} error={error} />
      <div className="card"><label>Estado <select value={status} onChange={(e) => setStatus(e.target.value)}><option value="ENVIADA">En revisión</option><option value="OBSERVADA">Observadas</option><option value="APROBADA">Aprobadas</option><option value="RECHAZADA">Rechazadas</option><option value="">Todas</option></select></label></div>
      {rows.length === 0 ? <div className="card"><p className="hint">No hay solicitudes.</p></div> : rows.map((r) => (
        <div className="card" key={r.id}>
          <h3 style={{ margin: 0 }}>{r.number} · {r.typeName} · <span className="hint">{r.statusLabel}</span></h3>
          <p>{r.employeeName} ({r.employeeRut ?? 's/RUT'}) · {f(r.startDate)} al {f(r.endDate)} · {r.businessDays} días hábiles ({r.calendarDays} corridos){r.balanceBefore !== null ? ` · saldo ${r.balanceBefore} → ${r.balanceAfter}` : ''}</p>
          {r.requiresSplitAgreement && <p className="hint">Fracción menor a 10 días hábiles: aprobar constituye el acuerdo de fraccionamiento (art. 70).</p>}
          {r.currentStepLabel && <p className="hint">Etapa actual: {r.currentStepLabel}</p>}
          <details><summary>Historial y documentos</summary><ul>{r.steps.map((s, i) => <li key={i}>{new Date(s.at).toLocaleString('es-CL')} · {s.label} · {s.action} · {s.actorEmail}{s.comment ? ` · «${s.comment}»` : ''}</li>)}</ul><p className="hint">{r.documents.map((d) => `${d.kind}: ${d.number} (SHA-256 ${d.sha256?.slice(0, 12)}…)`).join(' · ')}</p></details>
          {r.status === 'ENVIADA' && can('vacations.review') && (
            <div className="form-grid"><label>Fundamento / comentario<input value={comment[r.id] ?? ''} onChange={(e) => setComment({ ...comment, [r.id]: e.target.value })} /></label>
              <div style={{ display: 'flex', gap: 6, alignItems: 'end' }}>
                <button onClick={() => act(`/vacations/requests/${r.id}/decision`, { decision: 'APROBADA', comment: comment[r.id] }, `${r.number}: etapa aprobada`)}>Aprobar</button>
                <button className="secondary" onClick={() => act(`/vacations/requests/${r.id}/decision`, { decision: 'OBSERVADA', comment: comment[r.id] }, `${r.number} observada`)}>Observar</button>
                <button className="secondary" onClick={() => act(`/vacations/requests/${r.id}/decision`, { decision: 'RECHAZADA', comment: comment[r.id] }, `${r.number} rechazada`)}>Rechazar</button>
              </div></div>
          )}
          {r.status === 'APROBADA' && can('vacations.review') && r.startDate > new Date().toISOString().slice(0, 10) && (
            <div className="form-grid"><label>Motivo de anulación<input value={comment[r.id] ?? ''} onChange={(e) => setComment({ ...comment, [r.id]: e.target.value })} /></label><div style={{ alignSelf: 'end' }}><button className="secondary" onClick={() => act(`/vacations/requests/${r.id}/annul`, { reason: comment[r.id] ?? '' }, `${r.number} anulada`)}>Anular (antes del inicio)</button></div></div>
          )}
        </div>
      ))}
    </>
  );
}

function BalancesTab({ employees, can }: { employees: Emp[]; can: (p: string) => boolean }) {
  const [sel, setSel] = useState('');
  const [sum, setSum] = useState<Record<string, unknown> | null>(null);
  const [val, setVal] = useState<Record<string, unknown> | null>(null);
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [error, setError] = useState(''); const [ok, setOk] = useState('');
  const [emp, le] = sel.split(':');
  useEffect(() => { setSum(null); setVal(null); if (emp) api.get<Record<string, unknown>>(`/vacations/employees/${emp}/summary?legalEntityId=${le}`).then(setSum).catch((e) => setError(err(e))); }, [emp, le]);
  const v = sum?.vacation as Record<string, number> & { annualities?: Array<Record<string, unknown>>; warnings?: string[] } | null | undefined;
  return (
    <>
      <Msg ok={ok} error={error} />
      <Box title="Colaborador"><EmpSelect employees={employees} value={sel} onChange={setSel} /></Box>
      {sum && (
        <Box title="Saldo de feriado">
          {sum.regimeNotice ? <p>{String(sum.regimeNotice)}</p> : v && (
            <>
              <p>Ingreso de referencia {f(String(sum.referenceDate))} · adquirido <strong>{v.acquired}</strong> (progresivo {v.progressiveAcquired}) · devengado {v.accrued} · disfrutado {v.enjoyed} · comprometido {v.committed} · en solicitud {v.inRequest} · anticipado {v.advanced} · <strong>disponible {v.available}</strong> · períodos acumulados {v.accumulatedPeriods}</p>
              {v.warnings?.map((w, i) => <p key={i} className="hint">⚠ {w}</p>)}
            </>
          )}
          <p className="hint">Descanso compensatorio: {String((sum.compensatory as Record<string, unknown>)?.availableDays ?? 0)} jornadas · días de empresa: {String((sum.companyDays as Record<string, unknown>)?.available ?? 0)}</p>
        </Box>
      )}
      {sum && can('vacations.valuation') && (
        <Box title="Valorización estimada al término (uso interno)">
          <div className="form-grid"><label>Fecha de término<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
            <div style={{ display: 'flex', gap: 6, alignItems: 'end' }}>
              <button onClick={() => api.get<Record<string, unknown>>(`/vacations/employees/${emp}/valuation?terminationDate=${date}&legalEntityId=${le}`).then(setVal).catch((e) => setError(err(e)))}>Calcular</button>
              <button className="secondary" onClick={() => api.post<{ sha256: string }>(`/vacations/employees/${emp}/valuation`, { terminationDate: date, legalEntityId: le }).then((r) => setOk(`Instantánea guardada (SHA-256 ${r.sha256.slice(0, 16)}…)`)).catch((e) => setError(err(e)))}>Guardar instantánea</button>
            </div></div>
          {val && <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, background: '#f6f8fb', padding: 10, borderRadius: 8 }}>{JSON.stringify(val, null, 2)}</pre>}
        </Box>
      )}
    </>
  );
}

function CompensatoryTab({ employees, can }: { employees: Emp[]; can: (p: string) => boolean }) {
  const [sel, setSel] = useState('');
  const [emp, le] = sel.split(':');
  const [pacts, setPacts] = useState<Array<Record<string, string>>>([]);
  const [eligible, setEligible] = useState<Array<{ id: string; workDate: string; minutes: number; reason: string | null }>>([]);
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const [form, setForm] = useState({ contractId: '', agreedAt: '', validFrom: '', validTo: '', documentId: '' });
  const [contracts, setContracts] = useState<Array<{ id: string; number: string }>>([]);
  const [docs, setDocs] = useState<Array<{ id: string; number: string; title: string; category?: { code: string } }>>([]);
  const [ok, setOk] = useState(''); const [error, setError] = useState('');
  const load = useCallback(async () => {
    if (!emp) return;
    setPacts(await api.get(`/vacations/compensatory/pacts?employeeId=${emp}`));
    setEligible(await api.get(`/vacations/compensatory/employees/${emp}/eligible-overtime`));
    setDetail(await api.get(`/vacations/compensatory/employees/${emp}`));
    const s = await api.get<{ contracts: Array<{ id: string; number: string }> }>(`/vacations/employees/${emp}/summary?legalEntityId=${le}`);
    setContracts(s.contracts);
    const file = await api.get<{ documents: Array<{ id: string; number: string; title: string; category?: { code: string } }> }>(`/document-management/employee-files/${emp}`).catch(() => ({ documents: [] }));
    setDocs(file.documents.filter((d) => d.category?.code === 'PACTO_COMPENSACION_HE'));
  }, [emp, le]);
  useEffect(() => { load().catch((e) => setError(err(e))); }, [load]);
  const act = async (fn: () => Promise<unknown>, m: string) => { setOk(''); setError(''); try { await fn(); setOk(m); await load(); } catch (e) { setError(err(e)); } };
  async function createPact(e: FormEvent) { e.preventDefault(); await act(() => api.post('/vacations/compensatory/pacts', { employeeId: emp, ...form, validTo: form.validTo || undefined }), 'Pacto registrado'); }
  return (
    <>
      <Msg ok={ok} error={error} />
      <Box title="Colaborador"><EmpSelect employees={employees} value={sel} onChange={setSel} /><p className="hint">El pacto escrito debe cargarse primero en Gestión Documental, categoría «Pacto de compensación de horas extraordinarias».</p></Box>
      {emp && detail && <Box title="Saldo"><p>{String(detail.availableDays)} jornadas disponibles · {String(detail.expiredDays)} vencidas (a pago) · jornada {String(detail.dailyMinutes)} min</p></Box>}
      {emp && <Box title="Pactos">
        <ul>{pacts.map((p) => <li key={p.id}>{f(p.validFrom)} → {p.validTo ? f(p.validTo) : 'indefinido'} · {p.status} {p.status === 'VIGENTE' && can('vacations.manage') && <button className="secondary" onClick={() => { const r = window.prompt('Motivo del término del pacto'); if (r) void act(() => api.post(`/vacations/compensatory/pacts/${p.id}/terminate`, { reason: r }), 'Pacto terminado'); }}>Terminar</button>}</li>)}</ul>
        {can('vacations.manage') && <form onSubmit={createPact} className="form-grid">
          <label>Contrato<select required value={form.contractId} onChange={(e) => setForm({ ...form, contractId: e.target.value })}><option value="">…</option>{contracts.map((c) => <option key={c.id} value={c.id}>{c.number}</option>)}</select></label>
          <label>Documento del pacto<select required value={form.documentId} onChange={(e) => setForm({ ...form, documentId: e.target.value })}><option value="">…</option>{docs.map((d) => <option key={d.id} value={d.id}>{d.number} · {d.title}</option>)}</select></label>
          <label>Suscrito el<input type="date" required value={form.agreedAt} onChange={(e) => setForm({ ...form, agreedAt: e.target.value })} /></label>
          <label>Vigente desde<input type="date" required value={form.validFrom} onChange={(e) => setForm({ ...form, validFrom: e.target.value })} /></label>
          <label>Vigente hasta (opcional)<input type="date" value={form.validTo} onChange={(e) => setForm({ ...form, validTo: e.target.value })} /></label>
          <div style={{ alignSelf: 'end' }}><button>Registrar pacto</button></div>
        </form>}
      </Box>}
      {emp && <Box title="Horas extraordinarias validadas, sin pago ni compensación">
        {eligible.length === 0 ? <p className="hint">No hay horas pendientes de tratamiento.</p> : <ul>{eligible.map((w) => <li key={w.id}>{f(w.workDate.slice(0, 10))} · {w.minutes} min · {w.reason ?? ''} {can('vacations.manage') && <button onClick={() => act(() => api.post('/vacations/compensatory/credits', { workRequestId: w.id }), 'Descanso acreditado')}>Compensar con descanso</button>}</li>)}</ul>}
        <p className="hint">Una hora compensada no puede traspasarse a Nómina, y una traspasada no puede compensarse (control en servidor y base de datos).</p>
      </Box>}
    </>
  );
}

function ProposalsTab({ employees, can }: { employees: Emp[]; can: (p: string) => boolean }) {
  const { user } = useAuth();
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [sel, setSel] = useState('');
  const [form, setForm] = useState({ kind: 'SALDO_INICIAL', days: '', effectiveDate: new Date().toISOString().slice(0, 10), previousYears: '', documentId: '', reason: '', startDate: '', endDate: '' });
  const [ok, setOk] = useState(''); const [error, setError] = useState('');
  const load = useCallback(() => api.get<Array<Record<string, unknown>>>('/vacations/proposals').then(setRows).catch((e) => setError(err(e))), []);
  useEffect(() => { void load(); }, [load]);
  const [emp, le] = sel.split(':');
  async function propose(e: FormEvent) {
    e.preventDefault(); setOk(''); setError('');
    try {
      await api.post('/vacations/proposals', { kind: form.kind, employeeId: form.kind === 'FERIADO_COLECTIVO' ? undefined : emp, legalEntityId: le || employees[0]?.legalEntityId, reason: form.reason, days: form.days ? Number(form.days) : undefined, effectiveDate: form.effectiveDate || undefined, previousYears: form.previousYears ? Number(form.previousYears) : undefined, documentId: form.documentId || undefined, startDate: form.startDate || undefined, endDate: form.endDate || undefined });
      setOk('Propuesta registrada: debe aprobarla otro usuario con el permiso de contralor.'); await load();
    } catch (e2) { setError(err(e2)); }
  }
  const decide = async (id: string, approve: boolean) => { const note = approve ? '' : window.prompt('Fundamento del rechazo') ?? ''; setOk(''); setError(''); try { await api.post(`/vacations/proposals/${id}/decision`, { approve, note }); setOk(approve ? 'Propuesta aprobada' : 'Propuesta rechazada'); await load(); } catch (e) { setError(err(e)); } };
  return (
    <>
      <Msg ok={ok} error={error} />
      {can('vacations.manage') && <Box title="Nueva propuesta">
        <form className="form-grid" onSubmit={propose}>
          <label>Tipo<select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}><option value="SALDO_INICIAL">Saldo inicial (migración)</option><option value="AJUSTE_SALDO">Ajuste de saldo (+/−)</option><option value="RECONOCIMIENTO_ANIOS">Años con empleadores anteriores (art. 68)</option><option value="OTORGAMIENTO_DIA_EMPRESA">Días libres otorgados por la empresa</option><option value="FERIADO_COLECTIVO">Feriado colectivo (art. 76)</option></select></label>
          <label>Colaborador / empresa<EmpSelect employees={employees} value={sel} onChange={setSel} /></label>
          {['SALDO_INICIAL', 'AJUSTE_SALDO', 'OTORGAMIENTO_DIA_EMPRESA'].includes(form.kind) && <><label>Días<input type="number" step="0.01" required value={form.days} onChange={(e) => setForm({ ...form, days: e.target.value })} /></label><label>Fecha efectiva<input type="date" value={form.effectiveDate} onChange={(e) => setForm({ ...form, effectiveDate: e.target.value })} /></label></>}
          {form.kind === 'RECONOCIMIENTO_ANIOS' && <><label>Años acreditados<input type="number" step="0.01" required value={form.previousYears} onChange={(e) => setForm({ ...form, previousYears: e.target.value })} /></label><label>Documento de respaldo (ID en Gestión Documental)<input required value={form.documentId} onChange={(e) => setForm({ ...form, documentId: e.target.value })} /></label></>}
          {form.kind === 'FERIADO_COLECTIVO' && <><label>Desde<input type="date" required value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></label><label>Hasta<input type="date" required value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} /></label></>}
          <label style={{ gridColumn: '1 / -1' }}>Fundamento<input required minLength={10} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></label>
          <div><button>Proponer</button></div>
        </form>
      </Box>}
      <Box title="Propuestas">
        <table><thead><tr><th>Fecha</th><th>Tipo</th><th>Detalle</th><th>Propuso</th><th>Estado</th><th /></tr></thead>
          <tbody>{rows.map((p) => <tr key={String(p.id)}><td>{new Date(String(p.proposedAt)).toLocaleString('es-CL')}</td><td>{String(p.kind)}</td><td>{JSON.stringify(p.payload)} · {String(p.reason)}</td><td>{String(p.proposedBy)}</td><td>{String(p.status)}{p.decidedBy ? ` por ${String(p.decidedBy)}` : ''}</td>
            <td>{p.status === 'PROPUESTA' && can('vacations.adjust.approve') && String(p.proposedBy).toLowerCase() !== user?.email.toLowerCase() && <><button onClick={() => decide(String(p.id), true)}>Aprobar</button> <button className="secondary" onClick={() => decide(String(p.id), false)}>Rechazar</button></>}</td></tr>)}</tbody></table>
      </Box>
    </>
  );
}

function CalendarTab({ can }: { can: (p: string) => boolean }) {
  const [year, setYear] = useState(new Date().getUTCFullYear());
  const [cal, setCal] = useState<{ status: { status: string; validatedBy?: string | null }; holidays: Array<{ id: string; date: string; name: string; legalBasis: string; origin: string }> } | null>(null);
  const [norms, setNorms] = useState<Array<Record<string, unknown>>>([]);
  const [h, setH] = useState({ date: '', name: '', legalBasis: '' });
  const [ok, setOk] = useState(''); const [error, setError] = useState('');
  const load = useCallback(async () => { setCal(await api.get(`/vacations/calendar?year=${year}`)); setNorms(await api.get('/vacations/norms')); }, [year]);
  useEffect(() => { load().catch((e) => setError(err(e))); }, [load]);
  const act = async (fn: () => Promise<unknown>, m: string) => { setOk(''); setError(''); try { await fn(); setOk(m); await load(); } catch (e) { setError(err(e)); } };
  return (
    <>
      <Msg ok={ok} error={error} />
      <Box title={`Feriados ${year} · ${cal?.status.status ?? ''}`}>
        <div style={{ display: 'flex', gap: 6 }}><button className="secondary" onClick={() => setYear(year - 1)}>‹ {year - 1}</button><button className="secondary" onClick={() => setYear(year + 1)}>{year + 1} ›</button>
          {can('vacations.manage') && cal?.status.status !== 'VALIDADO' && <button onClick={() => { if (window.confirm(`¿Validar el calendario ${year}? Confirma que revisaste feriados extraordinarios (elecciones, leyes especiales).`)) void act(() => api.post(`/vacations/calendar/${year}/validate`, {}), 'Calendario validado'); }}>Validar calendario {year}</button>}</div>
        <table><thead><tr><th>Fecha</th><th>Feriado</th><th>Fundamento</th><th>Origen</th></tr></thead><tbody>{cal?.holidays.map((x) => <tr key={x.id}><td>{f(x.date.slice(0, 10))}</td><td>{x.name}</td><td>{x.legalBasis}</td><td>{x.origin === 'REGLA_LEGAL_CALCULADA' ? 'Calculado por regla legal' : 'Registro manual'}</td></tr>)}</tbody></table>
        {can('vacations.manage') && cal?.status.status !== 'VALIDADO' && <form className="form-grid" onSubmit={(e) => { e.preventDefault(); void act(() => api.post('/vacations/calendar/holidays', h), 'Feriado registrado'); }}>
          <label>Fecha<input type="date" required value={h.date} onChange={(e) => setH({ ...h, date: e.target.value })} /></label>
          <label>Nombre<input required value={h.name} onChange={(e) => setH({ ...h, name: e.target.value })} /></label>
          <label>Fundamento legal<input required value={h.legalBasis} onChange={(e) => setH({ ...h, legalBasis: e.target.value })} placeholder="Ley N°…" /></label>
          <div style={{ alignSelf: 'end' }}><button>Agregar feriado</button></div></form>}
      </Box>
      <Box title="Normas legales versionadas">
        <table><thead><tr><th>Código</th><th>v</th><th>Valor</th><th>Artículo</th><th>Fuente</th><th>Vigencia</th><th>Estado</th></tr></thead>
          <tbody>{norms.map((n) => <tr key={String(n.id)}><td>{String(n.code)}</td><td>{String(n.version)}</td><td>{n.numericValue === null ? '—' : String(n.numericValue)} {String(n.unit ?? '')}</td><td>{String(n.article)}</td><td>{String(n.sourceName)}</td><td>{f(String(n.effectiveFrom).slice(0, 10))}</td><td title={String(n.notes ?? '')}>{String(n.status)}</td></tr>)}</tbody></table>
        <p className="hint">Una norma no se reescribe: se registra una versión nueva con su fuente (API POST /vacations/norms). Las normas POR_VALIDAR se usan en los cálculos y se informan como pendientes.</p>
      </Box>
    </>
  );
}

function CertificatesTab({ employees }: { employees: Emp[] }) {
  const [rows, setRows] = useState<Array<{ id: string; number: string; typeName: string | null; issuedAt: string; status: string; verificationCode: string; sha256: string }>>([]);
  const [sel, setSel] = useState(''); const [type, setType] = useState('CERT-01');
  const [ok, setOk] = useState(''); const [error, setError] = useState('');
  const load = useCallback(() => api.get<typeof rows>('/vacations/certificates').then(setRows).catch((e) => setError(err(e))), []);
  useEffect(() => { void load(); }, [load]);
  const [emp, le] = sel.split(':');
  return (
    <>
      <Msg ok={ok} error={error} />
      <Box title="Emitir para un colaborador">
        <div className="form-grid"><label>Colaborador<EmpSelect employees={employees} value={sel} onChange={setSel} /></label><label>Tipo<select value={type} onChange={(e) => setType(e.target.value)}><option value="CERT-01">Antigüedad</option><option value="CERT-03">Capacitación</option></select></label>
          <div style={{ alignSelf: 'end' }}><button disabled={!emp} onClick={() => api.post<{ number: string }>('/vacations/certificates', { employeeId: emp, legalEntityId: le, typeCode: type }).then((c) => { setOk(`Emitido ${c.number}`); void load(); }).catch((e) => setError(err(e)))}>Emitir</button></div></div>
        <p className="hint">El certificado de rentas se emite desde el portal o por API indicando el período (solo liquidaciones cerradas).</p>
      </Box>
      <Box title="Historial de certificados emitidos">
        <table><thead><tr><th>Número</th><th>Tipo</th><th>Emitido</th><th>Código</th><th>Estado</th><th /></tr></thead>
          <tbody>{rows.map((c) => <tr key={c.id}><td>{c.number}</td><td>{c.typeName}</td><td>{new Date(c.issuedAt).toLocaleString('es-CL')}</td><td>{c.verificationCode}</td><td>{c.status}</td><td>{c.status === 'EMITIDO' && <button className="secondary" onClick={() => { const r = window.prompt('Motivo de la anulación'); if (r) api.post(`/vacations/certificates/${c.id}/annul`, { reason: r }).then(() => { setOk('Certificado anulado'); void load(); }).catch((e) => setError(err(e))); }}>Anular</button>}</td></tr>)}</tbody></table>
      </Box>
    </>
  );
}

function AuditorTab() {
  const [res, setRes] = useState<{ findings: Array<{ code: string; severity: string; title: string; detail: string; recommendation: string }>; summary: Record<string, number>; sha256: string } | null>(null);
  const [chain, setChain] = useState<{ ok: boolean; events: number } | null>(null);
  const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  return (
    <>
      <Msg error={error} />
      <Box title="Agente Auditor">
        <p className="hint">Identifica y documenta inconsistencias (saldos, evidencias, superposiciones, doble compensación, integridad de archivos, seguridad del portal). No modifica saldos ni aprueba solicitudes.</p>
        <div style={{ display: 'flex', gap: 6 }}><button disabled={busy} onClick={() => { setBusy(true); setError(''); api.post<typeof res>('/vacations/auditor/run', {}).then(setRes).catch((e) => setError(err(e))).finally(() => setBusy(false)); }}>{busy ? 'Ejecutando…' : 'Ejecutar controles'}</button>
          <button className="secondary" onClick={() => api.get<{ ok: boolean; events: number }>('/vacations/audit-trail/verify').then(setChain).catch((e) => setError(err(e)))}>Verificar cadena de trazabilidad</button></div>
        {chain && <p>{chain.ok ? `Cadena íntegra: ${chain.events} eventos verificados.` : 'La cadena de trazabilidad está ALTERADA.'}</p>}
      </Box>
      {res && <Box title={`Hallazgos · ALTA ${res.summary.ALTA} · MEDIA ${res.summary.MEDIA} · INFO ${res.summary.INFO}`}>
        <table><thead><tr><th>Severidad</th><th>Hallazgo</th><th>Detalle</th><th>Recomendación</th></tr></thead><tbody>{res.findings.map((x, i) => <tr key={i}><td>{x.severity}</td><td>{x.title}</td><td>{x.detail}</td><td>{x.recommendation}</td></tr>)}</tbody></table>
        <p className="hint">Ejecución registrada con SHA-256 {res.sha256}</p>
      </Box>}
    </>
  );
}
