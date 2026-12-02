import { OrgDeleteDialog, OrgMoveDialog } from '../components/OrgObjectDialogs';
import { vigentes } from '../lib/vigentes';
import { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { LegalEntity } from '../api/types';
import { PersonField } from '../components/PersonSearch';
import { todayCivil } from '../lib/datetime';

/**
 * ORG-01 — Mantenedor de la estructura organizacional (N1/N2/N3 con denominaciones por empresa).
 * Opera sobre las mismas unidades que Departamentos, Posiciones, Nómina y el diseñador gráfico (ORG-02).
 */
type Unit = {
  id: string; code: string | null; name: string; level: number; levelCode: string; levelName: string; parentId: string | null; parent: { id: string; code: string | null; name: string; level: number } | null;
  legalEntityId: string | null; legalEntity: { name: string } | null; description: string | null; costCenterId: string | null; costCenter: { code: string; name: string } | null;
  responsibleEmployeeId: string | null; responsible: { firstName: string; lastName: string } | null; location: string | null; status: 'ACTIVE' | 'INACTIVE';
  effectiveFrom: string | null; effectiveTo: string | null; validAt: boolean; positions: number; occupants: number; issues: string[];
};
type Level = { level: number; code: string; name: string; description: string | null; configured: boolean };
type Detail = Unit & {
  versions: { id: string; version: number; changeType: string; effectiveDate: string; code: string | null; name: string; level: number; parentId: string | null; status: string; reason: string | null; performedBy: string | null; performedAt: string }[];
  positions: { id: string; code: string | null; title: string; status: string; cargo: { code: string; name: string } | null; occupants: number; contractsHistory: number }[];
  children: { id: string; code: string | null; name: string; level: number; status: string }[];
};
type Opt = { id: string; code?: string; name?: string; firstName?: string; lastName?: string; rut?: string };
const day = (v: string | null | undefined) => (v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : '—');
const today = () => todayCivil();
const msgOf = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
const empty = { level: '1', parentId: '', code: '', name: '', description: '', costCenterId: '', responsibleEmployeeId: '', location: '', effectiveFrom: today(), effectiveTo: '', reason: '', effectiveDate: '' };

export function OrgStructurePage() {
  const [entities, setEntities] = useState<LegalEntity[]>([]);
  const [costCenters, setCostCenters] = useState<Opt[]>([]);
  const [, setEmployees] = useState<Opt[]>([]);
  const [f, setF] = useState({ legalEntityId: '', level: '', parentId: '', costCenterId: '', status: '', on: '', q: '' });
  const [units, setUnits] = useState<Unit[]>([]);
  const [levels, setLevels] = useState<Level[]>([]);
  const [view, setView] = useState<'list' | 'tree'>('list');
  const [form, setForm] = useState<typeof empty | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [labels, setLabels] = useState<Level[] | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [orgDel, setOrgDel] = useState<string | null>(null);
  const [orgMove, setOrgMove] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    api.get<LegalEntity[]>('/legal-entities').then((e) => { setEntities(e); if (e.length && !f.legalEntityId) setF((x) => ({ ...x, legalEntityId: e[0].id })); }).catch(() => setEntities([]));
    api.get<Opt[]>('/cost-centers').then(setCostCenters).catch(() => setCostCenters([]));
    api.get<Opt[] | { items: Opt[] }>('/employees').then((r) => setEmployees(Array.isArray(r) ? r : r.items ?? [])).catch(() => setEmployees([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const load = () => {
    if (!f.legalEntityId) return;
    const p = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]);
    api.get<Unit[]>(`/org-units?${p.toString()}`).then((u) => { setUnits(u); setMsg(null); }).catch((e) => setMsg({ ok: false, text: msgOf(e, 'No se pudo cargar la estructura') }));
    api.get<Level[]>(`/org-levels?legalEntityId=${f.legalEntityId}`).then(setLevels).catch(() => setLevels([]));
  };
  useEffect(load, [f.legalEntityId]); // eslint-disable-line react-hooks/exhaustive-deps
  const levelName = (n: number) => levels.find((l) => l.level === n)?.name ?? `Nivel ${n}`;
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try { await fn(); setMsg({ ok: true, text: ok }); load(); if (detail) void openDetail(detail.id); return true; } catch (e) { setMsg({ ok: false, text: msgOf(e, 'Acción no permitida') }); return false; }
  };
  const openDetail = async (id: string) => { try { setDetail(await api.get<Detail>(`/org-units/${id}`)); } catch (e) { setMsg({ ok: false, text: msgOf(e, 'No se pudo abrir la unidad') }); } };
  const startEdit = (u: Unit) => {
    setEditing(u.id);
    setForm({ ...empty, level: String(u.level), parentId: u.parentId ?? '', code: u.code ?? '', name: u.name, description: u.description ?? '', costCenterId: u.costCenterId ?? '', responsibleEmployeeId: u.responsibleEmployeeId ?? '',
      location: u.location ?? '', effectiveFrom: u.effectiveFrom?.slice(0, 10) ?? today(), effectiveTo: u.effectiveTo?.slice(0, 10) ?? '' });
  };
  const save = async () => {
    if (!form) return;
    const body = { legalEntityId: f.legalEntityId, level: Number(form.level), parentId: form.parentId || undefined, code: form.code, name: form.name, description: form.description || undefined, costCenterId: form.costCenterId || undefined,
      responsibleEmployeeId: form.responsibleEmployeeId || undefined, location: form.location || undefined, effectiveFrom: form.effectiveFrom, effectiveTo: form.effectiveTo || undefined, reason: form.reason || undefined };
    const ok = editing
      ? await act(() => api.patch(`/org-units/${editing}`, { ...body, effectiveTo: form.effectiveTo || null, effectiveDate: form.effectiveDate || undefined, reason: form.reason }), 'Unidad modificada (nueva versión en el historial)')
      : await act(() => api.post('/org-units', body), 'Unidad creada');
    if (ok) { setForm(null); setEditing(null); }
  };
  const parents = useMemo(() => units.filter((u) => form && u.level === Number(form.level) - 1 && u.status === 'ACTIVE' && u.id !== editing), [units, form, editing]);
  const tree = useMemo(() => {
    const kids = new Map<string | null, Unit[]>();
    for (const u of units) { const k = u.parentId && units.some((x) => x.id === u.parentId) ? u.parentId : null; kids.set(k, [...(kids.get(k) ?? []), u]); }
    const out: Array<{ u: Unit; depth: number }> = [];
    const walk = (k: string | null, depth: number) => { for (const u of kids.get(k) ?? []) { out.push({ u, depth }); walk(u.id, depth + 1); } };
    walk(null, 0);
    return out;
  }, [units]);
  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) => setForm((x) => (x ? { ...x, [k]: e.target.value } : x));

  const row = (u: Unit, depth = 0) => (
    <tr key={u.id} className={u.status === 'INACTIVE' ? 'row-inactive' : ''}>
      <td style={{ paddingLeft: `${depth * 20 + 4}px` }}><button className="btn-link" onClick={() => openDetail(u.id)}>{u.code ?? '(sin código)'}</button></td>
      <td>{u.name}{u.issues.length > 0 && <><br /><small className="text-warning">⚠ {u.issues.join(' · ')}</small></>}</td>
      <td>{u.levelCode} · {u.levelName}</td>
      <td>{u.parent ? `${u.parent.code ?? ''} ${u.parent.name}` : '—'}</td>
      <td>{u.costCenter ? `${u.costCenter.code} ${u.costCenter.name}` : '—'}</td>
      <td>{u.positions} / {u.occupants}</td>
      <td>{u.status === 'ACTIVE' ? 'Activa' : 'Inactiva'}{f.on ? (u.validAt ? ' · vigente' : ' · no vigente') : ''}</td>
      <td>{day(u.effectiveFrom)} – {day(u.effectiveTo)}</td>
      <td>{!f.on && <button className="btn" onClick={() => startEdit(u)}>Editar</button>}{!f.on && <> <button className="btn" onClick={() => setOrgMove(u.id)}>Trasladar</button> <button className="btn btn-danger" onClick={() => setOrgDel(u.id)}>Eliminar</button></>}</td>
    </tr>
  );

  return (
    <div className="page">
      <div className="page-header">
        <h1>Mantenedor de Unidades</h1>
        <div>
          <button className="btn" onClick={() => setLabels(levels.filter((l) => l.level <= 5))}>Denominaciones de niveles</button>{' '}
          <button className="btn btn-primary" disabled={!f.legalEntityId} onClick={() => { setEditing(null); setForm({ ...empty }); }}>Nueva unidad</button>
        </div>
      </div>
      {notice && <div className="alert alert-success" role="status">{notice} <button className="btn-link" onClick={() => setNotice(null)}>Cerrar</button></div>}
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      <div className="card">
        <div className="form-grid">
          <label>Empresa<select value={f.legalEntityId} onChange={(e) => setF({ ...f, legalEntityId: e.target.value, parentId: '' })}>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <label>Nivel<select value={f.level} onChange={(e) => setF({ ...f, level: e.target.value })}><option value="">Todos</option>{levels.map((l) => <option key={l.level} value={l.level}>{l.code} · {l.name}</option>)}</select></label>
          <label>Unidad superior<select value={f.parentId} onChange={(e) => setF({ ...f, parentId: e.target.value })}><option value="">Todas</option>{units.filter((u) => u.level < 5).map((u) => <option key={u.id} value={u.id}>{u.code} {u.name}</option>)}</select></label>
          <label>Centro de costo<select value={f.costCenterId} onChange={(e) => setF({ ...f, costCenterId: e.target.value })}><option value="">Todos</option>{costCenters.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</select></label>
          <label>Estado<select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">Todos</option><option value="ACTIVE">Activa</option><option value="INACTIVE">Inactiva</option></select></label>
          <label>Vigente a la fecha<input type="date" value={f.on} onChange={(e) => setF({ ...f, on: e.target.value })} /></label>
          <label>Buscar<input value={f.q} placeholder="Código o denominación" onChange={(e) => setF({ ...f, q: e.target.value })} /></label>
          <div><button className="btn" onClick={load}>Filtrar</button> <button className="btn" onClick={() => setView(view === 'list' ? 'tree' : 'list')}>{view === 'list' ? 'Ver jerarquía' : 'Ver listado'}</button></div>
        </div>
        <table className="table">
          <thead><tr><th>Código</th><th>Denominación</th><th>Nivel</th><th>Unidad superior</th><th>Centro de costo</th><th>Posiciones / ocupantes</th><th>Estado</th><th>Vigencia</th><th /></tr></thead>
          <tbody>{view === 'tree' ? tree.map(({ u, depth }) => row(u, depth)) : units.map((u) => row(u))}</tbody>
        </table>
      </div>

      {labels && (
        <div className="card">
          <h3>Denominaciones de niveles ({entities.find((e) => e.id === f.legalEntityId)?.name})</h3>
          <p><small>Los códigos estándar ORG_N1 a ORG_N5 se mantienen; la denominación visible es propia de cada empresa (p. ej. Gerencia General / Gerencia / Departamento).</small></p>
          {labels.map((l, i) => (
            <div className="form-grid" key={l.level}>
              <label>{l.code}<input value={l.name} maxLength={100} onChange={(e) => setLabels(labels.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} /></label>
              <label>Descripción<input value={l.description ?? ''} maxLength={300} onChange={(e) => setLabels(labels.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} /></label>
              {l.configured && <button type="button" className="btn" title="Elimina la denominación propia; el nivel vuelve a su nombre estándar" onClick={async () => { if (window.confirm(`¿Eliminar la denominación «${l.name}» del nivel ${l.level}? El nivel vuelve a su nombre estándar; las unidades no cambian.`) && await act(() => api.delete(`/org-objects/levels/${f.legalEntityId}/${l.level}`), 'Denominación eliminada')) setLabels(null); }}>Eliminar denominación</button>}
            </div>
          ))}
          <button className="btn btn-primary" onClick={async () => { if (await act(() => api.put('/org-levels', { legalEntityId: f.legalEntityId, levels: labels.map((l) => ({ level: l.level, name: l.name, description: l.description || undefined })) }), 'Denominaciones guardadas')) setLabels(null); }}>Guardar</button>{' '}
          <button className="btn" onClick={() => setLabels(null)}>Cancelar</button>
        </div>
      )}

      {form && (
        <div className="card">
          <h3>{editing ? 'Modificar unidad' : 'Nueva unidad'}</h3>
          <div className="form-grid">
            <label>Nivel<select value={form.level} onChange={(e) => setForm({ ...form, level: e.target.value, parentId: '' })}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>ORG_N{n} · {levelName(n)}</option>)}</select></label>
            {Number(form.level) > 1 && <label>Unidad superior ({levelName(Number(form.level) - 1)})<select value={form.parentId} onChange={set('parentId')}><option value="">—</option>{parents.map((u) => <option key={u.id} value={u.id}>{u.code} {u.name}</option>)}</select></label>}
            <label>Código<input value={form.code} maxLength={50} onChange={set('code')} /></label>
            <label>Denominación<input value={form.name} maxLength={150} onChange={set('name')} /></label>
            <label>Descripción<input value={form.description} maxLength={500} onChange={set('description')} /></label>
            <label>Centro de costo principal<select value={form.costCenterId} onChange={set('costCenterId')}><option value="">—</option>{vigentes(costCenters, form.costCenterId).map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</select></label>
            <label>Responsable<PersonField value={form.responsibleEmployeeId} onChange={set('responsibleEmployeeId')} emptyLabel="sin asignar" /></label>
            <label>Ubicación o establecimiento<input value={form.location} maxLength={200} onChange={set('location')} /></label>
            <label>Vigencia desde<input type="date" value={form.effectiveFrom} onChange={set('effectiveFrom')} /></label>
            <label>Vigencia hasta<input type="date" value={form.effectiveTo} onChange={set('effectiveTo')} /></label>
            {editing && <label>Fecha de efecto del cambio<input type="date" value={form.effectiveDate} onChange={set('effectiveDate')} /></label>}
            <label>Motivo{editing ? ' (obligatorio)' : ''}<input value={form.reason} maxLength={500} onChange={set('reason')} /></label>
          </div>
          <button className="btn btn-primary" onClick={save}>Guardar</button> <button className="btn" onClick={() => { setForm(null); setEditing(null); }}>Cancelar</button>
        </div>
      )}

      {detail && (
        <div className="card">
          <h3>{detail.code} · {detail.name} <small>({detail.levelCode} · {detail.levelName})</small> <button className="btn" onClick={() => setDetail(null)}>Cerrar</button></h3>
          <dl className="detail-grid">
            <dt>Unidad superior</dt><dd>{detail.parent ? `${detail.parent.code ?? ''} ${detail.parent.name}` : '—'}</dd>
            <dt>Empresa</dt><dd>{detail.legalEntity?.name ?? 'Sin empresa (regularizar)'}</dd>
            <dt>Centro de costo</dt><dd>{detail.costCenter ? `${detail.costCenter.code} ${detail.costCenter.name}` : '—'}</dd>
            <dt>Responsable</dt><dd>{detail.responsible ? `${detail.responsible.firstName} ${detail.responsible.lastName}` : '—'}</dd>
            <dt>Ubicación</dt><dd>{detail.location ?? '—'}</dd>
            <dt>Estado y vigencia</dt><dd>{detail.status === 'ACTIVE' ? 'Activa' : 'Inactiva'} · {day(detail.effectiveFrom)} – {day(detail.effectiveTo)}</dd>
            <dt>Unidades dependientes</dt><dd>{detail.children.length ? detail.children.map((c) => `${c.code ?? ''} ${c.name}${c.status === 'INACTIVE' ? ' (inactiva)' : ''}`).join(' · ') : '—'}</dd>
          </dl>
          {detail.status === 'ACTIVE'
            ? <button className="btn" onClick={() => { const reason = window.prompt('Motivo de la desactivación'); if (reason) void act(() => api.post(`/org-units/${detail.id}/deactivate`, { reason }), 'Unidad desactivada (se conserva su historial)'); }}>Desactivar</button>
            : <button className="btn" onClick={() => { const reason = window.prompt('Motivo de la reactivación'); if (reason) void act(() => api.post(`/org-units/${detail.id}/reactivate`, { reason }), 'Unidad reactivada'); }}>Reactivar</button>}
          <h4>Posiciones asociadas</h4>
          <table className="table">
            <thead><tr><th>Código</th><th>Denominación</th><th>Cargo</th><th>Estado</th><th>Ocupantes vigentes</th><th>Contratos (historia)</th></tr></thead>
            <tbody>{detail.positions.map((p) => <tr key={p.id}><td>{p.code}</td><td>{p.title}</td><td>{p.cargo ? `${p.cargo.code} ${p.cargo.name}` : '—'}</td><td>{p.status === 'ACTIVE' ? 'Activa' : 'Inactiva'}</td><td>{p.occupants}</td><td>{p.contractsHistory}</td></tr>)}</tbody>
          </table>
          <h4>Historial</h4>
          <table className="table">
            <thead><tr><th>Versión</th><th>Cambio</th><th>Efecto</th><th>Código y denominación</th><th>Nivel</th><th>Estado</th><th>Motivo</th><th>Usuario</th><th>Registro</th></tr></thead>
            <tbody>{detail.versions.map((v) => <tr key={v.id}><td>{v.version}</td><td>{v.changeType}</td><td>{day(v.effectiveDate)}</td><td>{v.code} {v.name}</td><td>ORG_N{v.level}</td><td>{v.status}</td><td>{v.reason ?? '—'}</td><td>{v.performedBy ?? '—'}</td><td>{new Date(v.performedAt).toLocaleString('es-CL')}</td></tr>)}</tbody>
          </table>
        </div>
      )}
      {orgDel && <OrgDeleteDialog kind="unit" id={orgDel} onClose={() => setOrgDel(null)} onDone={(m) => { setOrgDel(null); load(); setNotice(m); }} />}
      {orgMove && <OrgMoveDialog id={orgMove} onClose={() => setOrgMove(null)} onDone={(m) => { setOrgMove(null); load(); setNotice(m); }} />}
    </div>
  );
}
