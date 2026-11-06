import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';

type Payslip = { id: string; payrollPeriod?: { name?: string; startDate?: string; endDate?: string }; netPay?: string | number; resultSequence?: number };
type Profile = { id: string; firstName?: string; lastName?: string; rut?: string; email?: string };
type WorkRequest = { id:string; type:'OVERTIME'|'SCHEDULE_EXTENSION'; workDate:string; minutes:number; reason?:string|null; status:'PENDING'|'APPROVED'|'REJECTED' };
type LeaveRequest = { id: string; type: 'VACATION' | 'SICK_LEAVE' | 'PARENTAL' | 'UNPAID' | 'OTHER'; status: 'PENDING' | 'APPROVED' | 'REJECTED'; startDate: string; endDate: string; days: number; reason?: string | null };

const typeLabel: Record<LeaveRequest['type'], string> = { VACATION: 'Vacaciones', SICK_LEAVE: 'Licencia médica', PARENTAL: 'Permiso parental', UNPAID: 'Permiso sin goce', OTHER: 'Otro permiso' };
const statusLabel: Record<LeaveRequest['status'], string> = { PENDING: 'Pendiente', APPROVED: 'Aprobada', REJECTED: 'Rechazada' };

export function EmployeePortalPage() {
  const { user } = useAuth();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [payslips, setPayslips] = useState<Payslip[]>([]);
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
    api.get<Profile>('/me/profile'),
    api.get<Payslip[]>('/me/payslips'),
    api.get<LeaveRequest[]>('/me/requests'),
    api.get<WorkRequest[]>('/work-requests/mine'),
  ]).then(([p, l, r, w]) => { setProfile(p); setPayslips(l); setRequests(r); setWorkRequests(w); });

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
    <div className="page-header"><div><h1>Portal del Colaborador</h1><p className="hint">Tus antecedentes, liquidaciones y solicitudes personales.</p></div></div>
    <div className="card"><strong>Nuevo:</strong> solicita tus vacaciones y descansos, revisa tus saldos y emite certificados en el <a href="/colaborador" target="_blank" rel="noreferrer">Portal del Colaborador</a> (ingreso con tu correo y contraseña).</div>
    {error && <div className="card"><strong>{error}</strong></div>}
    {message && <div className="card"><strong>{message}</strong></div>}

    <div className="card"><h2>Mi perfil</h2><p><strong>{[profile?.firstName, profile?.lastName].filter(Boolean).join(' ') || user?.email}</strong></p>{profile?.rut && <p>RUT: {profile.rut}</p>}<p className="hint">Usuario: {user?.email}</p></div>

    <div className="card"><h2>Mis liquidaciones</h2>{payslips.length === 0 ? <p className="hint">No hay liquidaciones vigentes disponibles.</p> : <table><thead><tr><th>Período</th><th>Secuencia</th><th>Líquido</th></tr></thead><tbody>{payslips.map((p) => <tr key={p.id}><td>{p.payrollPeriod?.name ?? p.payrollPeriod?.startDate ?? 'Período'}</td><td>{p.resultSequence ?? '-'}</td><td>{p.netPay ?? '-'}</td></tr>)}</tbody></table>}</div>

    <div className="card"><h2>Nueva solicitud</h2><p className="hint">La solicitud queda pendiente de revisión. El colaborador no puede autoaprobarla.</p><form onSubmit={submit}><div className="form-grid"><label>Tipo<select value={type} onChange={(e) => setType(e.target.value as LeaveRequest['type'])}><option value="PARENTAL">Permiso parental</option><option value="UNPAID">Permiso sin goce</option><option value="OTHER">Otro permiso</option></select></label><label>Desde<input type="date" required value={startDate} onChange={(e) => setStartDate(e.target.value)} /></label><label>Hasta<input type="date" required value={endDate} onChange={(e) => setEndDate(e.target.value)} /></label><label>Motivo<input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Opcional" /></label></div><button type="submit" disabled={saving}>{saving ? 'Enviando…' : 'Enviar solicitud'}</button></form></div>


    <div className="card"><h2>Horas extras y extensiones horarias</h2><p className="hint">Solicita tiempo extraordinario o una extensión de jornada. Queda sujeto a aprobación de jefatura y RR.HH.</p><form onSubmit={submitWork}><div className="form-grid"><label>Tipo<select value={workType} onChange={e=>setWorkType(e.target.value as WorkRequest['type'])}><option value="OVERTIME">Hora extra</option><option value="SCHEDULE_EXTENSION">Extensión horaria</option></select></label><label>Fecha<input type="date" required value={workDate} onChange={e=>setWorkDate(e.target.value)}/></label><label>Minutos<input type="number" min="1" max="1440" required value={workMinutes} onChange={e=>setWorkMinutes(Number(e.target.value))}/></label><label>Motivo<input value={workReason} onChange={e=>setWorkReason(e.target.value)}/></label></div><button type="submit">Enviar solicitud</button></form>{workRequests.length>0&&<table><thead><tr><th>Tipo</th><th>Fecha</th><th>Tiempo</th><th>Estado</th></tr></thead><tbody>{workRequests.map(w=><tr key={w.id}><td>{w.type==='OVERTIME'?'Hora extra':'Extensión horaria'}</td><td>{new Date(w.workDate).toLocaleDateString('es-CL',{timeZone:'UTC'})}</td><td>{Math.floor(w.minutes/60)}h {w.minutes%60}m</td><td>{statusLabel[w.status]}</td></tr>)}</tbody></table>}</div>
    <div className="card"><h2>Mis solicitudes</h2>{requests.length === 0 ? <p className="hint">Aún no tienes solicitudes registradas.</p> : <table><thead><tr><th>Tipo</th><th>Desde</th><th>Hasta</th><th>Días</th><th>Estado</th></tr></thead><tbody>{requests.map((r) => <tr key={r.id}><td>{typeLabel[r.type]}</td><td>{new Date(r.startDate).toLocaleDateString('es-CL',{timeZone:'UTC'})}</td><td>{new Date(r.endDate).toLocaleDateString('es-CL',{timeZone:'UTC'})}</td><td>{r.days}</td><td>{statusLabel[r.status]}</td></tr>)}</tbody></table>}</div>
  </div>;
}
