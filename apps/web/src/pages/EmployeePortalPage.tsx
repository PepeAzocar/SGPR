import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useNavigate } from 'react-router-dom';
import { ASSIST_KEY } from '../colaborador/AssistPortal';

type Candidate = { id: string; rut: string | null; name: string; companies: string[] };
type AssistRow = { id: string; operator: string; employeeName: string; reason: string; startedAt: string; expiresAt: string; endedAt: string | null; active: boolean; queries: number };

/**
 * Portal Local — modo asistencia: el operador autorizado (permiso portal.assist) abre, con motivo,
 * una vista de solo lectura idéntica al Portal Público del colaborador. Todo queda trazado.
 */
function AssistConsole() {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Candidate[]>([]);
  const [pick, setPick] = useState<Candidate | null>(null);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<AssistRow[]>([]);
  useEffect(() => { api.get<AssistRow[]>('/portal-assist/sessions').then(setHistory).catch(() => undefined); }, []);
  async function search(e: FormEvent) {
    e.preventDefault(); setErr(''); setPick(null);
    try { setFound(await api.get<Candidate[]>(`/portal-assist/employees?q=${encodeURIComponent(q)}`)); } catch (x) { setErr(x instanceof Error ? x.message : 'Error de búsqueda'); }
  }
  async function start(e: FormEvent) {
    e.preventDefault(); if (!pick) return; setErr(''); setBusy(true);
    try {
      const s = await api.post<{ id: string }>('/portal-assist/sessions', { employeeId: pick.id, reason });
      try { sessionStorage.setItem(ASSIST_KEY, s.id); } catch { /* */ }
      navigate('/portal/asistencia');
    } catch (x) { setErr(x instanceof Error ? x.message : 'No fue posible abrir la asistencia'); } finally { setBusy(false); }
  }
  return <div className="card">
    <h2>Modo asistencia (solo lectura)</h2>
    <p className="hint">Muestra exactamente la vista del Portal del Colaborador de la persona atendida, para guiarla. No permite realizar trámites ni ver credenciales, sesiones, notificaciones ni antecedentes clínicos. Queda registrado el operador, el colaborador, el motivo, la fecha y la hora, y cada consulta realizada.</p>
    {err && <p><strong>{err}</strong></p>}
    <form onSubmit={search}><div className="form-grid"><label>Colaborador (nombre o RUT)<input value={q} onChange={(e) => setQ(e.target.value)} minLength={2} required placeholder="Ej.: Pérez o 12345678" /></label></div><button type="submit">Buscar</button></form>
    {found.length > 0 && <table><thead><tr><th>Colaborador</th><th>RUT</th><th>Empresas</th><th /></tr></thead><tbody>{found.map((c) => <tr key={c.id}><td>{c.name}</td><td>{c.rut ?? '—'}</td><td>{c.companies.join(', ')}</td><td><button type="button" onClick={() => setPick(c)} disabled={pick?.id === c.id}>{pick?.id === c.id ? 'Seleccionado' : 'Seleccionar'}</button></td></tr>)}</tbody></table>}
    {pick && <form onSubmit={start}><div className="form-grid"><label>Motivo de la consulta (obligatorio, sin datos de salud)<input value={reason} onChange={(e) => setReason(e.target.value)} minLength={10} maxLength={300} required placeholder="Ej.: Consulta telefónica por saldo de vacaciones" /></label></div><button type="submit" disabled={busy}>{busy ? 'Abriendo…' : `Abrir asistencia de ${pick.name}`}</button></form>}
    {history.length > 0 && <><h3>Asistencias recientes</h3><table><thead><tr><th>Inicio</th><th>Operador</th><th>Colaborador</th><th>Motivo</th><th>Consultas</th><th>Estado</th></tr></thead><tbody>{history.map((h) => <tr key={h.id}><td>{new Date(h.startedAt).toLocaleString('es-CL')}</td><td>{h.operator}</td><td>{h.employeeName}</td><td>{h.reason}</td><td>{h.queries}</td><td>{h.active ? 'Vigente' : h.endedAt ? 'Cerrada' : 'Expirada'}</td></tr>)}</tbody></table></>}
  </div>;
}

type Profile = { id: string; firstName?: string; lastName?: string; rut?: string; email?: string };
type WorkRequest = { id:string; type:'OVERTIME'|'SCHEDULE_EXTENSION'; workDate:string; minutes:number; reason?:string|null; status:'PENDING'|'APPROVED'|'REJECTED' };
type LeaveRequest = { id: string; type: 'VACATION' | 'SICK_LEAVE' | 'PARENTAL' | 'UNPAID' | 'OTHER'; status: 'PENDING' | 'APPROVED' | 'REJECTED'; startDate: string; endDate: string; days: number; reason?: string | null };

const typeLabel: Record<LeaveRequest['type'], string> = { VACATION: 'Vacaciones', SICK_LEAVE: 'Licencia médica', PARENTAL: 'Permiso parental', UNPAID: 'Permiso sin goce', OTHER: 'Otro permiso' };
const statusLabel: Record<LeaveRequest['status'], string> = { PENDING: 'Pendiente', APPROVED: 'Aprobada', REJECTED: 'Rechazada' };

export function EmployeePortalPage() {
  const { user } = useAuth();
  const canAssist = user?.role === 'ADMIN' || (user?.permissions ?? []).includes('portal.assist');
  const [profile, setProfile] = useState<Profile | null>(null);
  const [requests, setRequests] = useState<LeaveRequest[]>([]);
  const [workRequests,setWorkRequests]=useState<WorkRequest[]>([]);
  const [workType,setWorkType]=useState<WorkRequest['type']>('OVERTIME'); const [workDate,setWorkDate]=useState(''); const [workMinutes,setWorkMinutes]=useState(60); const [workReason,setWorkReason]=useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [type, setType] = useState<LeaveRequest['type']>('PARENTAL');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const load = () => Promise.all([
    api.get<Profile>('/me/profile').catch(() => null),
    api.get<LeaveRequest[]>('/me/requests'),
    api.get<WorkRequest[]>('/work-requests/mine'),
  ]).then(([p, r, w]) => { setProfile(p); setRequests(r); setWorkRequests(w); });

  useEffect(() => { load().catch((e) => setError(e instanceof Error ? e.message : 'No fue posible cargar el portal')); }, []);

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(''); setMessage(''); setSaving(true);
    try {
      await api.post('/me/requests', { type, startDate, endDate, reason: reason || undefined });
      setMessage('Solicitud registrada y enviada a revisión.');
      setStartDate(''); setEndDate(''); setReason('');
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : 'No fue posible registrar la solicitud'); }
    finally { setSaving(false); }
  }

  async function submitWork(e: FormEvent) { e.preventDefault(); setError(''); setMessage(''); try { await api.post('/work-requests/mine',{type:workType,workDate,minutes:workMinutes,reason:workReason||undefined}); setMessage('Solicitud de jornada enviada a revisión.'); setWorkDate('');setWorkReason('');await load(); } catch(err){setError(err instanceof Error?err.message:'No fue posible registrar la solicitud');} }

  return <div>
    <div className="page-header"><div><h1>Portal del Colaborador</h1><p className="hint">Portal Local: la misma interfaz que los colaboradores usan por Internet.</p></div></div>
    <div className="card"><h2>Mi Portal del Colaborador</h2><p className="hint">Liquidaciones, licencias médicas, feriados, solicitudes, certificados y documentos, con la misma presentación del portal público (ingreso con tu correo y contraseña de colaborador).</p><a className="button" href="/colaborador" target="_blank" rel="noreferrer">Abrir mi portal</a>{profile && <p className="hint">Colaborador vinculado: {[profile.firstName, profile.lastName].filter(Boolean).join(' ') || user?.email}{profile.rut ? ` · RUT ${profile.rut}` : ''}</p>}</div>
    {canAssist && <AssistConsole />}
    {error && <div className="card"><strong>{error}</strong></div>}
    {message && <div className="card"><strong>{message}</strong></div>}
    <h2>Trámites internos</h2>

    <div className="card"><h2>Nueva solicitud</h2><p className="hint">La solicitud queda pendiente de revisión. El colaborador no puede autoaprobarla.</p><form onSubmit={submit}><div className="form-grid"><label>Tipo<select value={type} onChange={(e) => setType(e.target.value as LeaveRequest['type'])}><option value="PARENTAL">Permiso parental</option><option value="UNPAID">Permiso sin goce</option><option value="OTHER">Otro permiso</option></select></label><label>Desde<input type="date" required value={startDate} onChange={(e) => setStartDate(e.target.value)} /></label><label>Hasta<input type="date" required value={endDate} onChange={(e) => setEndDate(e.target.value)} /></label><label>Motivo<input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Opcional" /></label></div><button type="submit" disabled={saving}>{saving ? 'Enviando…' : 'Enviar solicitud'}</button></form></div>


    <div className="card"><h2>Horas extras y extensiones horarias</h2><p className="hint">Solicita tiempo extraordinario o una extensión de jornada. Queda sujeto a aprobación de jefatura y RR.HH.</p><form onSubmit={submitWork}><div className="form-grid"><label>Tipo<select value={workType} onChange={e=>setWorkType(e.target.value as WorkRequest['type'])}><option value="OVERTIME">Hora extra</option><option value="SCHEDULE_EXTENSION">Extensión horaria</option></select></label><label>Fecha<input type="date" required value={workDate} onChange={e=>setWorkDate(e.target.value)}/></label><label>Minutos<input type="number" min="1" max="1440" required value={workMinutes} onChange={e=>setWorkMinutes(Number(e.target.value))}/></label><label>Motivo<input value={workReason} onChange={e=>setWorkReason(e.target.value)}/></label></div><button type="submit">Enviar solicitud</button></form>{workRequests.length>0&&<table><thead><tr><th>Tipo</th><th>Fecha</th><th>Tiempo</th><th>Estado</th></tr></thead><tbody>{workRequests.map(w=><tr key={w.id}><td>{w.type==='OVERTIME'?'Hora extra':'Extensión horaria'}</td><td>{new Date(w.workDate).toLocaleDateString('es-CL',{timeZone:'UTC'})}</td><td>{Math.floor(w.minutes/60)}h {w.minutes%60}m</td><td>{statusLabel[w.status]}</td></tr>)}</tbody></table>}</div>
    <div className="card"><h2>Mis solicitudes</h2>{requests.length === 0 ? <p className="hint">Aún no tienes solicitudes registradas.</p> : <table><thead><tr><th>Tipo</th><th>Desde</th><th>Hasta</th><th>Días</th><th>Estado</th></tr></thead><tbody>{requests.map((r) => <tr key={r.id}><td>{typeLabel[r.type]}</td><td>{new Date(r.startDate).toLocaleDateString('es-CL',{timeZone:'UTC'})}</td><td>{new Date(r.endDate).toLocaleDateString('es-CL',{timeZone:'UTC'})}</td><td>{r.days}</td><td>{statusLabel[r.status]}</td></tr>)}</tbody></table>}</div>
  </div>;
}
