import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { CHARGE_TYPES, downloadFile, errText, MEMBER_STATUS, RELATIONSHIPS } from './familyAllowanceShared';

interface Emp { id: string; rut: string | null; name: string; status: string; members: number }
interface Member {
  id: string; run: string | null; firstNames: string; lastNames: string; birthDate: string | null; sex: string | null; relationship: string; chargeType: string | null; status: string;
  validFrom: string; validTo: string | null; recognitionFrom: string | null; recognitionTo: string | null; administeringEntity: string | null; recognitionDocument: string | null;
  authorizedAt: string | null; extinctionReason: string | null; notes: string | null;
}
interface Change { id: string; action: string; reason: string | null; changedBy: string | null; changedAt: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null }

const d = (v: string | null | undefined) => (v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : '—');
const empty = { run: '', firstNames: '', lastNames: '', birthDate: '', sex: '', relationship: 'HIJO', chargeType: '', status: 'REGISTRADO', validFrom: '', recognitionFrom: '', recognitionTo: '', administeringEntity: '', recognitionDocument: '', authorizedAt: '', notes: '' };
type Form = typeof empty;

/**
 * Gestión de Personas → Grupo Familiar (ASF-01). Integrantes con o sin derecho a beneficio:
 * integrante registrado, carga reconocida y carga con pago autorizado; historial completo.
 */
export function FamilyGroupPage() {
  const [q, setQ] = useState('');
  const [emps, setEmps] = useState<Emp[]>([]);
  const [emp, setEmp] = useState<Emp | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [editing, setEditing] = useState<Member | null>(null);
  const [history, setHistory] = useState<Record<string, Change[]>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const search = async (e?: FormEvent) => { e?.preventDefault(); try { setEmps(await api.get<Emp[]>(`/family-group/employees?q=${encodeURIComponent(q)}`)); setMsg(null); } catch (x) { setMsg({ ok: false, text: errText(x, 'No se pudo buscar') }); } };
  const load = async (e = emp) => { if (e) setMembers(await api.get<Member[]>(`/family-group/employees/${e.id}/members`)); };
  useEffect(() => { load().catch(() => undefined); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [emp?.id]);

  const set = (k: keyof Form, v: string) => setForm((f) => (f ? { ...f, [k]: v } : f));
  const body = (f: Form) => Object.fromEntries(Object.entries(f).filter(([, v]) => v !== '').map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!form || !emp) return;
    try {
      if (editing) {
        const reason = window.prompt('Motivo de la modificación (queda en el historial):');
        if (!reason?.trim()) return;
        const { validFrom: _v, ...rest } = body(form);
        await api.patch(`/family-group/members/${editing.id}`, { ...rest, reason });
      } else await api.post(`/family-group/employees/${emp.id}/members`, body(form));
      setForm(null); setEditing(null); await load(); setMsg({ ok: true, text: editing ? 'Integrante modificado' : 'Integrante registrado' });
    } catch (x) { setMsg({ ok: false, text: errText(x, 'No se pudo guardar') }); }
  };
  const extinguish = async (m: Member) => {
    const date = window.prompt(`Fecha de extinción de ${m.firstNames} (AAAA-MM-DD):`, new Date().toISOString().slice(0, 10));
    if (!date) return;
    const reason = window.prompt('Motivo de la extinción:');
    if (!reason?.trim()) return;
    try { await api.post(`/family-group/members/${m.id}/extinguish`, { date, reason }); await load(); setMsg({ ok: true, text: 'Integrante extinguido (se conserva su historial)' }); } catch (x) { setMsg({ ok: false, text: errText(x, 'No se pudo extinguir') }); }
  };
  const toggleHistory = async (m: Member) => {
    if (history[m.id]) { setHistory(({ [m.id]: _, ...r }) => r); return; }
    setHistory({ ...history, [m.id]: await api.get<Change[]>(`/family-group/members/${m.id}/history`) });
  };
  const edit = (m: Member) => {
    setEditing(m);
    setForm({ ...empty, ...Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v === null ? '' : typeof v === 'string' && /T00:00:00/.test(v) ? v.slice(0, 10) : String(v)])) } as Form);
  };
  const paying = members.filter((m) => m.status === 'PAGO_AUTORIZADO').length;

  return (
    <div>
      <div className="page-header"><h1>Grupo Familiar</h1></div>
      <p className="hint">Integrantes del grupo familiar de cada colaborador, tengan o no derecho a asignación familiar. El registro es histórico y no depende del contrato. El pago se basa en la valorización oficial de la entidad (Asignación Familiar → Importación Masiva).</p>
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      <form className="contract-filter" onSubmit={search}>
        <label>Colaborador (RUN o nombre)<input value={q} onChange={(e) => setQ(e.target.value)} placeholder="12.345.678-5 o apellido" /></label>
        <button type="submit">Buscar</button>
        <button type="button" onClick={() => downloadFile('/family-allowance/reports/grupo-familiar?format=xlsx', 'grupo_familiar.xlsx').catch((x) => setMsg({ ok: false, text: errText(x, 'No se pudo exportar') }))}>Exportar grupo familiar (todos)</button>
      </form>
      {emps.length > 0 && !emp && (
        <table className="table"><thead><tr><th>RUN</th><th>Colaborador</th><th>Integrantes</th><th></th></tr></thead>
          <tbody>{emps.map((e) => <tr key={e.id}><td>{e.rut}</td><td>{e.name}</td><td>{e.members}</td><td><button onClick={() => setEmp(e)}>Abrir</button></td></tr>)}</tbody></table>
      )}
      {emp && (
        <div className="card">
          <div className="row-actions" style={{ justifyContent: 'space-between' }}>
            <h2 style={{ margin: 0 }}>{emp.name} <span className="hint">{emp.rut}</span></h2>
            <div className="row-actions">
              <button onClick={() => { setForm({ ...empty, validFrom: new Date().toISOString().slice(0, 10) }); setEditing(null); }}>Agregar integrante</button>
              <button onClick={() => downloadFile(`/family-allowance/reports/historico?format=xlsx&employeeId=${emp.id}`, 'historico.xlsx')}>Histórico de beneficios</button>
              <button onClick={() => { setEmp(null); setMembers([]); }}>Volver</button>
            </div>
          </div>
          <p className="hint">{members.length} integrante(s) registrado(s); {paying} carga(s) con pago autorizado. El total de integrantes no equivale a las cargas pagadas.</p>
          {form && (
            <form className="card form-grid" onSubmit={save}>
              <h3 className="person-section-title" style={{ gridColumn: '1 / -1' }}>{editing ? 'Modificar integrante' : 'Nuevo integrante'}</h3>
              <label>RUN<input value={form.run} onChange={(e) => set('run', e.target.value)} placeholder="opcional" /></label>
              <label>Nombres<input value={form.firstNames} onChange={(e) => set('firstNames', e.target.value)} required /></label>
              <label>Apellidos<input value={form.lastNames} onChange={(e) => set('lastNames', e.target.value)} required /></label>
              <label>Fecha de nacimiento<input type="date" value={form.birthDate} onChange={(e) => set('birthDate', e.target.value)} /></label>
              <label>Parentesco<select value={form.relationship} onChange={(e) => set('relationship', e.target.value)}>{Object.entries(RELATIONSHIPS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
              <label>Sexo (si es necesario)<select value={form.sex} onChange={(e) => set('sex', e.target.value)}><option value="">—</option><option value="F">F</option><option value="M">M</option></select></label>
              <label>Estado<select value={form.status} onChange={(e) => set('status', e.target.value)}>{Object.entries(MEMBER_STATUS).filter(([k]) => k !== 'EXTINGUIDA').map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></label>
              <label>Tipo de carga<select value={form.chargeType} onChange={(e) => set('chargeType', e.target.value)}><option value="">Sin tipo (no es carga)</option>{Object.entries(CHARGE_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
              {!editing && <label>Registrado desde<input type="date" value={form.validFrom} onChange={(e) => set('validFrom', e.target.value)} required /></label>}
              {form.status !== 'REGISTRADO' && <>
                <label>Reconocida desde<input type="date" value={form.recognitionFrom} onChange={(e) => set('recognitionFrom', e.target.value)} required /></label>
                <label>Reconocida hasta (vacío = vigente)<input type="date" value={form.recognitionTo} onChange={(e) => set('recognitionTo', e.target.value)} /></label>
                <label>Entidad administradora<input value={form.administeringEntity} onChange={(e) => set('administeringEntity', e.target.value)} required={form.status === 'PAGO_AUTORIZADO'} /></label>
                <label>Documento de reconocimiento<input value={form.recognitionDocument} onChange={(e) => set('recognitionDocument', e.target.value)} /></label>
                <label>Fecha de autorización<input type="date" value={form.authorizedAt} onChange={(e) => set('authorizedAt', e.target.value)} /></label>
              </>}
              <label style={{ gridColumn: '1 / -1' }}>Antecedentes<input value={form.notes} onChange={(e) => set('notes', e.target.value)} /></label>
              <div className="form-actions row-actions"><button type="submit">Guardar</button><button type="button" onClick={() => { setForm(null); setEditing(null); }}>Cancelar</button></div>
            </form>
          )}
          <table className="table">
            <thead><tr><th>Integrante</th><th>Parentesco</th><th>Tipo</th><th>Estado</th><th>Reconocimiento</th><th>Entidad / documento</th><th></th></tr></thead>
            <tbody>
              {members.length === 0 && <tr><td colSpan={7} className="empty">Sin integrantes registrados.</td></tr>}
              {members.map((m) => (
                <tr key={m.id}>
                  <td><strong>{m.firstNames} {m.lastNames}</strong><div className="hint">{m.run ?? 'sin RUN'} · nac. {d(m.birthDate)}</div>
                    {history[m.id] && <table className="table nested"><tbody>{history[m.id].map((c) => <tr key={c.id}><td className="hint">{c.changedAt.slice(0, 10)} · {c.action}{c.reason ? ` — ${c.reason}` : ''} ({c.changedBy})</td></tr>)}</tbody></table>}
                  </td>
                  <td>{RELATIONSHIPS[m.relationship] ?? m.relationship}</td>
                  <td>{m.chargeType ? CHARGE_TYPES[m.chargeType] : '—'}</td>
                  <td><span className={`badge ${MEMBER_STATUS[m.status]?.badge}`}>{MEMBER_STATUS[m.status]?.label ?? m.status}</span>{m.status === 'EXTINGUIDA' && <div className="hint">{d(m.validTo)}: {m.extinctionReason}</div>}</td>
                  <td>{m.recognitionFrom ? `${d(m.recognitionFrom)} → ${m.recognitionTo ? d(m.recognitionTo) : 'vigente'}` : '—'}</td>
                  <td>{m.administeringEntity ?? '—'}<div className="hint">{m.recognitionDocument}</div></td>
                  <td className="row-actions">
                    {m.status !== 'EXTINGUIDA' && <button onClick={() => edit(m)}>Modificar</button>}
                    {m.status !== 'EXTINGUIDA' && <button onClick={() => extinguish(m)}>Extinguir</button>}
                    <button onClick={() => toggleHistory(m).catch(() => undefined)}>{history[m.id] ? 'Ocultar historial' : 'Historial'}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
