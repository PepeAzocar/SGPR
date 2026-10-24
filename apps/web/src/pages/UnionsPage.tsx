import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { ORG_TYPES, typeLabel } from './UnionOrganizationsPage';

/**
 * SG-01 — Gestión de Personas: afiliaciones y desafiliaciones sindicales/gremiales (eventos con historial),
 * antigüedad y carencias a una fecha, remesas a las organizaciones y reportes con exportación a Excel.
 */
const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api';
const day = (v: unknown) => (v ? `${String(v).slice(8, 10)}-${String(v).slice(5, 7)}-${String(v).slice(0, 4)}` : '—');
const until = (v: unknown) => (!v || String(v).startsWith('9999') ? 'Abierta' : day(v));
const errText = (e: unknown, fb: string) => (e instanceof ApiError ? e.message : fb);
const today = () => new Date().toISOString().slice(0, 10);
const money = (v: unknown) => (typeof v === 'number' ? v.toLocaleString('es-CL') : String(v ?? '—'));

type Ref = { id: string; code?: string; name: string };
type Emp = { id: string; rut: string | null; firstName: string; lastName: string; secondLastName?: string | null };
type Contract = { id: string; contractNumber: string; startDate: string; endDate: string | null; legalEntityId: string; legalEntity?: Ref; laborRegime?: Ref };
type Aff = {
  id: string; eventType: string; status: string; effectiveFrom: string; effectiveTo: string; reason: string; notes: string | null; annulReason: string | null; affiliationId: string | null; correctsId: string | null; documentName: string | null;
  organizationType: string; employee: Emp; legalEntity: Ref; laborRegime: Ref; organization: Ref & { organizationType: string }; contract: { id: string; contractType?: Ref | null };
  history?: Array<{ id: string; action: string; performedAt: string; performedBy: string | null; detail: unknown }>; warnings?: string[];
};
const name = (e?: Emp | null) => (e ? `${[e.firstName, e.lastName, e.secondLastName].filter(Boolean).join(' ')}${e.rut ? ` (${e.rut})` : ''}` : '—');

function Affiliations({ canWrite, entities, orgs, employees }: { canWrite: boolean; entities: Ref[]; orgs: Array<Ref & { organizationType: string }>; employees: Emp[] }) {
  const [rows, setRows] = useState<Aff[]>([]);
  const [f, setF] = useState({ legalEntityId: '', organizationId: '', status: '', eventType: '', employeeId: '' });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [action, setAction] = useState<{ kind: 'DIS' | 'ANNUL' | 'CORRECT' | 'DOC'; a: Aff; data: Record<string, string>; file?: File | null } | null>(null);
  const [detail, setDetail] = useState<Aff | null>(null);
  const load = () => api.get<Aff[]>(`/unions/affiliations?${new URLSearchParams(Object.entries(f).filter(([, v]) => v))}`).then(setRows).catch(() => setRows([]));
  useEffect(() => { void load(); }, [f]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (form?.employeeId) api.get<Contract[]>(`/contracts?employeeId=${form.employeeId}`).then(setContracts).catch(() => setContracts([])); else setContracts([]); }, [form?.employeeId]);
  const done = (text: string) => { setMsg({ ok: true, text }); setAction(null); setForm(null); void load(); if (detail) void open(detail.id); };
  const fail = (e: unknown) => setMsg({ ok: false, text: errText(e, 'No se pudo registrar') });
  const open = (id: string) => api.get<Aff>(`/unions/affiliations/${id}`).then(setDetail).catch(fail);
  const save = async () => {
    if (!form) return;
    try { const r = await api.post<Aff>('/unions/affiliations', { contractId: form.contractId, organizationId: form.organizationId, effectiveFrom: form.effectiveFrom, effectiveTo: form.effectiveTo || undefined, reason: form.reason, notes: form.notes || undefined }); done(`Afiliación registrada${r.warnings?.length ? ` · ${r.warnings.join(' · ')}` : ''}`); } catch (e) { fail(e); }
  };
  const doAction = async () => {
    if (!action) return;
    const { kind, a, data } = action;
    try {
      if (kind === 'DIS') await api.post(`/unions/affiliations/${a.id}/disaffiliate`, data);
      if (kind === 'ANNUL') await api.post(`/unions/affiliations/${a.id}/annul`, data);
      if (kind === 'CORRECT') await api.post(`/unions/affiliations/${a.id}/correct`, { reason: data.reason, effectiveFrom: data.effectiveFrom || undefined, effectiveTo: data.effectiveTo || undefined, organizationId: data.organizationId || undefined });
      if (kind === 'DOC') {
        if (!action.file) throw new ApiError(400, 'Adjunte un archivo PDF, JPG o PNG');
        const fd = new FormData(); fd.append('file', action.file);
        const res = await fetch(`${API_URL}/unions/affiliations/${a.id}/document`, { method: 'POST', headers: { Authorization: `Bearer ${localStorage.getItem('gpr_token') ?? ''}` }, body: fd });
        if (!res.ok) { let m = `Error ${res.status}`; try { const b = await res.json(); m = Array.isArray(b.message) ? b.message.join(', ') : b.message ?? m; } catch { /* */ } throw new ApiError(res.status, m); }
      }
      done({ DIS: 'Desafiliación registrada: el descuento deja de aplicarse desde su fecha efectiva', ANNUL: 'Evento anulado', CORRECT: 'Corrección registrada (el evento original queda anulado y referenciado)', DOC: 'Documento incorporado' }[kind]);
    } catch (e) { fail(e); }
  };
  const download = async (a: Aff) => {
    try {
      const res = await fetch(`${API_URL}/unions/affiliations/${a.id}/document`, { headers: { Authorization: `Bearer ${localStorage.getItem('gpr_token') ?? ''}` } });
      if (!res.ok) throw new ApiError(res.status, `Error ${res.status}`);
      const url = URL.createObjectURL(await res.blob()); const l = document.createElement('a'); l.href = url; l.download = a.documentName ?? 'documento'; l.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { fail(e); }
  };
  return (
    <div className="card">
      <h2>Afiliaciones y desafiliaciones</h2>
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      <div className="form-grid">
        <label>Empresa<select value={f.legalEntityId} onChange={(e) => setF({ ...f, legalEntityId: e.target.value })}><option value="">Todas</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label>Organización<select value={f.organizationId} onChange={(e) => setF({ ...f, organizationId: e.target.value })}><option value="">Todas</option>{orgs.map((o) => <option key={o.id} value={o.id}>{o.code} · {o.name}</option>)}</select></label>
        <label>Colaborador<select value={f.employeeId} onChange={(e) => setF({ ...f, employeeId: e.target.value })}><option value="">Todos</option>{employees.map((x) => <option key={x.id} value={x.id}>{name(x)}</option>)}</select></label>
        <label>Evento<select value={f.eventType} onChange={(e) => setF({ ...f, eventType: e.target.value })}><option value="">Todos</option><option value="AFILIACION">Afiliación</option><option value="DESAFILIACION">Desafiliación</option></select></label>
        <label>Estado<select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">Todos</option><option value="VIGENTE">Vigente</option><option value="FINALIZADA">Finalizada</option><option value="ANULADA">Anulada</option></select></label>
      </div>
      {canWrite && <button className="btn" onClick={() => setForm({ employeeId: '', contractId: '', organizationId: '', effectiveFrom: today(), effectiveTo: '', reason: '', notes: '' })}>Nueva afiliación</button>}
      {form && (
        <div className="form-grid">
          <label>Colaborador<select value={form.employeeId} onChange={(e) => setForm({ ...form, employeeId: e.target.value, contractId: '' })}><option value="">—</option>{employees.map((x) => <option key={x.id} value={x.id}>{name(x)}</option>)}</select></label>
          <label>Contrato (relación laboral)<select value={form.contractId} onChange={(e) => setForm({ ...form, contractId: e.target.value })}><option value="">—</option>{contracts.map((c) => <option key={c.id} value={c.id}>{c.contractNumber} · {c.legalEntity?.name ?? ''} · {c.laborRegime?.code ?? c.laborRegime?.name ?? ''} · desde {day(c.startDate)}</option>)}</select></label>
          <label>Organización<select value={form.organizationId} onChange={(e) => setForm({ ...form, organizationId: e.target.value })}><option value="">—</option>{orgs.map((o) => <option key={o.id} value={o.id}>{o.code} · {o.name} ({typeLabel(o.organizationType)})</option>)}</select></label>
          <label>Fecha de afiliación<input type="date" value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} /></label>
          <label>Vigencia hasta (vacío = abierta 31/12/9999)<input type="date" value={form.effectiveTo} onChange={(e) => setForm({ ...form, effectiveTo: e.target.value })} /></label>
          <label style={{ gridColumn: '1 / -1' }}>Motivo o antecedente<input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} maxLength={300} /></label>
          <label style={{ gridColumn: '1 / -1' }}>Observaciones<input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} maxLength={500} /></label>
          <div><button className="btn btn-primary" onClick={save}>Registrar afiliación</button> <button className="btn" onClick={() => setForm(null)}>Cancelar</button></div>
        </div>
      )}
      <table className="table">
        <thead><tr><th>Colaborador</th><th>Empresa</th><th>Régimen</th><th>Organización</th><th>Evento</th><th>Desde</th><th>Hasta</th><th>Estado</th><th>Motivo</th><th /></tr></thead>
        <tbody>{rows.map((a) => (
          <tr key={a.id}><td>{name(a.employee)}</td><td>{a.legalEntity.name}</td><td>{a.laborRegime.code}</td><td>{a.organization.code} · {a.organization.name}</td><td>{a.eventType === 'AFILIACION' ? 'Afiliación' : 'Desafiliación'}</td>
            <td>{day(a.effectiveFrom)}</td><td>{a.eventType === 'AFILIACION' ? until(a.effectiveTo) : '—'}</td><td><span className={`badge ${a.status === 'VIGENTE' ? 'active' : ''}`}>{a.status}</span></td><td><small>{a.reason}</small></td>
            <td style={{ whiteSpace: 'nowrap' }}>
              <button className="btn" onClick={() => open(a.id)}>Historial</button>
              {canWrite && a.status === 'VIGENTE' && a.eventType === 'AFILIACION' && <> <button className="btn" onClick={() => setAction({ kind: 'DIS', a, data: { effectiveDate: today(), reason: '' } })}>Desafiliar</button></>}
              {canWrite && a.status !== 'ANULADA' && a.eventType === 'AFILIACION' && <> <button className="btn" onClick={() => setAction({ kind: 'CORRECT', a, data: { effectiveFrom: a.effectiveFrom.slice(0, 10), effectiveTo: '', organizationId: '', reason: '' } })}>Corregir</button></>}
              {canWrite && a.status !== 'ANULADA' && <> <button className="btn" onClick={() => setAction({ kind: 'ANNUL', a, data: { reason: '' } })}>Anular</button> <button className="btn" onClick={() => setAction({ kind: 'DOC', a, data: {}, file: null })}>Documento</button></>}
              {a.documentName && <> <button className="btn" onClick={() => download(a)}>Descargar</button></>}
            </td></tr>
        ))}{!rows.length && <tr><td colSpan={10} className="empty">Sin eventos</td></tr>}</tbody>
      </table>
      {action && (
        <div className="card">
          <h3>{{ DIS: 'Desafiliación', ANNUL: 'Anulación', CORRECT: 'Corrección histórica', DOC: 'Documento de respaldo' }[action.kind]} · {name(action.a.employee)} · {action.a.organization.code}</h3>
          <div className="form-grid">
            {action.kind === 'DIS' && <label>Fecha efectiva (desde ese día no se descuenta)<input type="date" value={action.data.effectiveDate} onChange={(e) => setAction({ ...action, data: { ...action.data, effectiveDate: e.target.value } })} /></label>}
            {action.kind === 'CORRECT' && <>
              <label>Fecha de afiliación correcta<input type="date" value={action.data.effectiveFrom} onChange={(e) => setAction({ ...action, data: { ...action.data, effectiveFrom: e.target.value } })} /></label>
              <label>Vigencia hasta (vacío = la actual)<input type="date" value={action.data.effectiveTo} onChange={(e) => setAction({ ...action, data: { ...action.data, effectiveTo: e.target.value } })} /></label>
              <label>Organización (vacío = la misma)<select value={action.data.organizationId} onChange={(e) => setAction({ ...action, data: { ...action.data, organizationId: e.target.value } })}><option value="">—</option>{orgs.map((o) => <option key={o.id} value={o.id}>{o.code} · {o.name}</option>)}</select></label>
            </>}
            {action.kind === 'DOC' ? <label>Archivo (PDF, JPG o PNG; máx. 10 MB)<input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={(e) => setAction({ ...action, file: e.target.files?.[0] ?? null })} /></label>
              : <label style={{ gridColumn: '1 / -1' }}>Motivo<input value={action.data.reason} onChange={(e) => setAction({ ...action, data: { ...action.data, reason: e.target.value } })} maxLength={300} /></label>}
            <div><button className="btn btn-primary" onClick={doAction}>Confirmar</button> <button className="btn" onClick={() => setAction(null)}>Cancelar</button></div>
          </div>
        </div>
      )}
      {detail && (
        <div className="card">
          <h3>Historial · {name(detail.employee)} · {detail.organization.code} <button className="btn" onClick={() => setDetail(null)}>Cerrar</button></h3>
          <p><small>{detail.eventType} {day(detail.effectiveFrom)} – {until(detail.effectiveTo)} · {detail.status}{detail.annulReason ? ` · ${detail.annulReason}` : ''}{detail.correctsId ? ` · corrige ${detail.correctsId}` : ''}</small></p>
          <table className="table"><thead><tr><th>Fecha</th><th>Acción</th><th>Usuario</th><th>Detalle</th></tr></thead>
            <tbody>{(detail.history ?? []).map((h) => <tr key={h.id}><td>{new Date(h.performedAt).toLocaleString('es-CL')}</td><td>{h.action}</td><td>{h.performedBy ?? '—'}</td><td><small>{JSON.stringify(h.detail)}</small></td></tr>)}</tbody></table>
        </div>
      )}
    </div>
  );
}

type Sen = { evaluationDate: string; organizations: Array<{ organization: Ref; firstAffiliationDate: string | null; activeAtDate: boolean; continuousSince: string | null; accumulated: { months: number; days: number }; continuous: { months: number; days: number }; interruptions: number; gaps: Array<{ from: string; to: string }>; requirements: Array<{ code: string; name: string; requiredMonths: number; seniorityMode: string; months: number; complies: boolean; missingMonths: number }> }> };
function Seniority({ employees }: { employees: Emp[] }) {
  const [employeeId, setEmployeeId] = useState('');
  const [date, setDate] = useState(today());
  const [r, setR] = useState<Sen | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = () => api.get<Sen>(`/unions/seniority/${employeeId}?date=${date}`).then((x) => { setR(x); setErr(null); }).catch((e) => setErr(errText(e, 'No se pudo calcular')));
  return (
    <div className="card">
      <h2>Antigüedad y carencias a una fecha</h2>
      {err && <div className="alert alert-error">{err}</div>}
      <div className="form-grid">
        <label>Colaborador<select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}><option value="">—</option>{employees.map((x) => <option key={x.id} value={x.id}>{name(x)}</option>)}</select></label>
        <label>Fecha de evaluación<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <div><button className="btn btn-primary" disabled={!employeeId} onClick={run}>Calcular</button></div>
      </div>
      {r && <table className="table">
        <thead><tr><th>Organización</th><th>Primera afiliación</th><th>Acumulada</th><th>Continua</th><th>Interrupciones</th><th>Carencias</th></tr></thead>
        <tbody>{r.organizations.map((o) => (
          <tr key={o.organization.id}><td>{o.organization.code} · {o.organization.name}</td><td>{day(o.firstAffiliationDate)}</td><td>{o.accumulated.months} meses y {o.accumulated.days} días</td>
            <td>{o.activeAtDate ? `${o.continuous.months} meses y ${o.continuous.days} días desde ${day(o.continuousSince)}` : 'No afiliado a la fecha'}</td>
            <td>{o.interruptions}{o.gaps.length ? <small> ({o.gaps.map((g) => `${day(g.from)} a ${day(g.to)}`).join('; ')})</small> : null}</td>
            <td>{o.requirements.map((q) => <div key={q.code}>{q.name}: {q.complies ? '✔ cumple' : `✖ faltan ${q.missingMonths} meses`} <small>({q.requiredMonths} meses {q.seniorityMode === 'CONTINUA' ? 'continuos' : 'acumulados'})</small></div>)}{!o.requirements.length && '—'}</td></tr>
        ))}{!r.organizations.length && <tr><td colSpan={6} className="empty">Sin afiliaciones a la fecha</td></tr>}</tbody>
      </table>}
    </div>
  );
}

function Remittances({ canWrite, entities, orgs }: { canWrite: boolean; entities: Ref[]; orgs: Ref[] }) {
  const [rows, setRows] = useState<Array<{ id: string; periodYear: number; periodMonth: number; amount: string; transferDate: string; reference: string; organization: Ref; legalEntity: Ref }>>([]);
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => api.get<typeof rows>('/unions/remittances').then(setRows).catch(() => setRows([]));
  useEffect(() => { void load(); }, []);
  const save = async () => {
    if (!form) return;
    try { await api.post('/unions/remittances', { ...form, periodYear: Number(form.periodYear), periodMonth: Number(form.periodMonth) }); setMsg({ ok: true, text: 'Remesa registrada' }); setForm(null); void load(); } catch (e) { setMsg({ ok: false, text: errText(e, 'No se pudo registrar') }); }
  };
  const d = new Date();
  return (
    <div className="card">
      <h2>Remesas a organizaciones</h2>
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      {canWrite && <button className="btn" onClick={() => setForm({ organizationId: '', legalEntityId: '', periodYear: String(d.getFullYear()), periodMonth: String(d.getMonth() + 1), amount: '', transferDate: today(), reference: '', notes: '' })}>Nueva remesa</button>}
      {form && (
        <div className="form-grid">
          <label>Organización<select value={form.organizationId} onChange={(e) => setForm({ ...form, organizationId: e.target.value })}><option value="">—</option>{orgs.map((o) => <option key={o.id} value={o.id}>{o.code} · {o.name}</option>)}</select></label>
          <label>Empresa<select value={form.legalEntityId} onChange={(e) => setForm({ ...form, legalEntityId: e.target.value })}><option value="">—</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <label>Año<input type="number" value={form.periodYear} onChange={(e) => setForm({ ...form, periodYear: e.target.value })} /></label>
          <label>Mes<input type="number" min={1} max={12} value={form.periodMonth} onChange={(e) => setForm({ ...form, periodMonth: e.target.value })} /></label>
          <label>Monto remesado<input type="number" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></label>
          <label>Fecha de transferencia<input type="date" value={form.transferDate} onChange={(e) => setForm({ ...form, transferDate: e.target.value })} /></label>
          <label>Referencia<input value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} maxLength={120} /></label>
          <div><button className="btn btn-primary" onClick={save}>Registrar</button> <button className="btn" onClick={() => setForm(null)}>Cancelar</button></div>
        </div>
      )}
      <table className="table"><thead><tr><th>Período</th><th>Empresa</th><th>Organización</th><th>Monto</th><th>Transferencia</th><th>Referencia</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td>{r.periodYear}-{String(r.periodMonth).padStart(2, '0')}</td><td>{r.legalEntity.name}</td><td>{r.organization.code}</td><td>{Number(r.amount).toLocaleString('es-CL')}</td><td>{day(r.transferDate)}</td><td>{r.reference}</td></tr>)}</tbody></table>
    </div>
  );
}

const REPORTS = [
  { value: 'AFILIADOS', label: 'Afiliados vigentes' }, { value: 'HISTORIAL', label: 'Historial de afiliaciones' }, { value: 'DESAFILIACIONES', label: 'Desafiliaciones por período' },
  { value: 'ANTIGUEDAD', label: 'Antigüedad y carencias' }, { value: 'CUOTAS', label: 'Cuotas descontadas (mensual)' }, { value: 'TOTALES', label: 'Totales por organización' }, { value: 'CONCILIACION', label: 'Conciliación Nómina vs. remesado' },
];
function Reports({ entities, orgs, employees, regimes }: { entities: Ref[]; orgs: Ref[]; employees: Emp[]; regimes: Ref[] }) {
  const d = new Date();
  const [q, setQ] = useState<Record<string, string>>({ report: 'AFILIADOS', legalEntityId: '', organizationId: '', organizationType: '', employeeId: '', laborRegimeId: '', status: '', date: today(), year: String(d.getFullYear()), month: String(d.getMonth() + 1), minMonths: '', maxMonths: '', waiting: '', minAmount: '', maxAmount: '' });
  const [r, setR] = useState<{ title: string; rows: Array<Record<string, unknown>> } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const params = () => new URLSearchParams(Object.entries(q).filter(([, v]) => v));
  const run = () => api.get<typeof r>(`/unions/reports?${params()}`).then((x) => { setR(x); setErr(null); }).catch((e) => setErr(errText(e, 'No se pudo generar')));
  const xlsx = async () => {
    try {
      const res = await fetch(`${API_URL}/unions/reports?${params()}&format=xlsx`, { headers: { Authorization: `Bearer ${localStorage.getItem('gpr_token') ?? ''}` } });
      if (!res.ok) throw new ApiError(res.status, `Error ${res.status}`);
      const url = URL.createObjectURL(await res.blob()); const a = document.createElement('a'); a.href = url; a.download = `sindicatos_${q.report.toLowerCase()}.xlsx`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { setErr(errText(e, 'No se pudo exportar')); }
  };
  const byPeriod = ['DESAFILIACIONES', 'CUOTAS', 'TOTALES', 'CONCILIACION'].includes(q.report), atDate = ['AFILIADOS', 'ANTIGUEDAD'].includes(q.report);
  const cols = r?.rows.length ? Object.keys(r.rows[0]).filter((c) => !['contractId', 'legalEntityId', 'organizationId'].includes(c)) : [];
  const set = (k: string) => (e: { target: { value: string } }) => setQ({ ...q, [k]: e.target.value });
  return (
    <div className="card">
      <h2>Reportes</h2>
      {err && <div className="alert alert-error">{err}</div>}
      <div className="form-grid">
        <label>Reporte<select value={q.report} onChange={set('report')}>{REPORTS.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</select></label>
        <label>Empresa<select value={q.legalEntityId} onChange={set('legalEntityId')}><option value="">Todas</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label>Organización<select value={q.organizationId} onChange={set('organizationId')}><option value="">Todas</option>{orgs.map((o) => <option key={o.id} value={o.id}>{o.code} · {o.name}</option>)}</select></label>
        <label>Tipo<select value={q.organizationType} onChange={set('organizationType')}><option value="">Todos</option>{ORG_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select></label>
        <label>Colaborador<select value={q.employeeId} onChange={set('employeeId')}><option value="">Todos</option>{employees.map((x) => <option key={x.id} value={x.id}>{name(x)}</option>)}</select></label>
        <label>Régimen<select value={q.laborRegimeId} onChange={set('laborRegimeId')}><option value="">Todos</option>{regimes.map((x) => <option key={x.id} value={x.id}>{x.code ?? x.name}</option>)}</select></label>
        {q.report === 'HISTORIAL' && <label>Estado<select value={q.status} onChange={set('status')}><option value="">Todos</option><option value="VIGENTE">Vigente</option><option value="FINALIZADA">Finalizada</option><option value="ANULADA">Anulada</option></select></label>}
        {atDate && <label>Fecha<input type="date" value={q.date} onChange={set('date')} /></label>}
        {byPeriod && <><label>Año<input type="number" value={q.year} onChange={set('year')} /></label><label>Mes (vacío = todo el año)<input type="number" min={1} max={12} value={q.month} onChange={set('month')} /></label></>}
        {q.report === 'ANTIGUEDAD' && <>
          <label>Antigüedad acumulada mín. (meses)<input type="number" value={q.minMonths} onChange={set('minMonths')} /></label>
          <label>Antigüedad acumulada máx. (meses)<input type="number" value={q.maxMonths} onChange={set('maxMonths')} /></label>
          <label>Carencia<select value={q.waiting} onChange={set('waiting')}><option value="">Todas</option><option value="CUMPLE">Cumple</option><option value="NO_CUMPLE">No cumple</option></select></label>
        </>}
        {q.report === 'CUOTAS' && <><label>Monto mínimo<input type="number" value={q.minAmount} onChange={set('minAmount')} /></label><label>Monto máximo<input type="number" value={q.maxAmount} onChange={set('maxAmount')} /></label></>}
        <div><button className="btn btn-primary" onClick={run}>Generar</button> <button className="btn" onClick={xlsx}>Exportar Excel</button></div>
      </div>
      {r && <>
        <h3>{r.title} <small>({r.rows.length} filas)</small></h3>
        <div style={{ overflowX: 'auto' }}><table className="table">
          <thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>{r.rows.map((x, i) => <tr key={i}>{cols.map((c) => <td key={c}>{money(x[c])}</td>)}</tr>)}{!r.rows.length && <tr><td className="empty">Sin datos</td></tr>}</tbody>
        </table></div>
      </>}
    </div>
  );
}

export function UnionsPage() {
  const { user } = useAuth();
  const canWrite = user?.role === 'ADMIN' || user?.role === 'RRHH' || (user?.permissions ?? []).includes('people.manage');
  const [tab, setTab] = useState('AFF');
  const [c, setC] = useState<{ entities: Ref[]; orgs: Array<Ref & { organizationType: string }>; employees: Emp[]; regimes: Ref[] }>({ entities: [], orgs: [], employees: [], regimes: [] });
  useEffect(() => {
    Promise.all([api.get<Ref[]>('/legal-entities'), api.get<Array<Ref & { organizationType: string }>>('/unions/organizations'), api.get<Emp[]>('/employees'), api.get<Ref[]>('/labor-regimes')])
      .then(([entities, orgs, employees, regimes]) => setC({ entities, orgs, employees, regimes })).catch(() => undefined);
  }, []);
  return (
    <div className="page">
      <div className="page-header"><h1>Sindicatos &amp; Gremios</h1></div>
      <div className="card">
        <label>Sección{' '}
          <select value={tab} onChange={(e) => setTab(e.target.value)}>
            <option value="AFF">Afiliaciones</option><option value="SEN">Antigüedad y carencias</option><option value="REP">Reportes</option><option value="REM">Remesas</option>
          </select>
        </label>{' '}<small>Organizaciones, cuotas y matriz: Utilidades → Parámetros del sistema → Sindicatos y Gremios.</small>
      </div>
      {tab === 'AFF' && <Affiliations canWrite={canWrite} entities={c.entities} orgs={c.orgs} employees={c.employees} />}
      {tab === 'SEN' && <Seniority employees={c.employees} />}
      {tab === 'REP' && <Reports entities={c.entities} orgs={c.orgs} employees={c.employees} regimes={c.regimes} />}
      {tab === 'REM' && <Remittances canWrite={canWrite} entities={c.entities} orgs={c.orgs} />}
    </div>
  );
}
