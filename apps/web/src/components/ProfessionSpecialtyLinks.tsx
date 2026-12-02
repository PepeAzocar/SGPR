import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import { useMaintainerFor } from '../api/masterData';
import { Modal } from './Modal';
import { HistoryTable } from './OrgMaintainer';
import { SPECIALTY_SCOPES, specialtyScope } from '../lib/positionRules';
import { todayCivil } from '../lib/datetime';

/**
 * PROF-ESP-01 — Asociaciones profesión ↔ especialidad (muchos a muchos) sobre los mantenedores existentes de
 * Profesiones y Especialidades: una profesión tiene varias especialidades y una especialidad puede asociarse a
 * varias profesiones (salvo las exclusivas). Cada asociación tiene vigencia, estado e historial; no se elimina.
 */
type Item = { id: string; code: string; name: string; status: string; attributes?: { alcance?: unknown } | null };
type Link = { id: string; professionId: string; specialtyId: string; status: string; effectiveFrom: string; effectiveTo: string | null; notes: string | null; profession: Item; specialty: Item };
const day = (v: string | null) => (v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : '—');
const today = () => todayCivil();
const msgOf = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);

export function ProfessionSpecialtyLinks({ canWrite }: { canWrite: boolean }) {
  const { def } = useMaintainerFor('/position-catalogs/PROFESSIONAL_SPECIALTY');
  const can = { update: def ? def.can.update : canWrite, status: def ? def.can.status : canWrite };
  const [links, setLinks] = useState<Link[]>([]);
  const [professions, setProfessions] = useState<Item[]>([]);
  const [specialties, setSpecialties] = useState<Item[]>([]);
  const [fp, setFp] = useState(''); const [fs, setFs] = useState(''); const [fst, setFst] = useState('ACTIVE');
  const [form, setForm] = useState<{ id?: string; professionId: string; specialtyId: string; effectiveFrom: string; effectiveTo: string; status: string; notes: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [history, setHistory] = useState<Link | null>(null);
  const [page, setPage] = useState(0);
  const load = () => api.get<Link[]>(`/profession-specialties${fp ? `?professionId=${fp}` : ''}`).then(setLinks).catch((e) => setError(msgOf(e, 'No se pudieron cargar las asociaciones')));
  useEffect(() => {
    api.get<Item[]>('/position-catalogs/PROFESSION').then(setProfessions).catch(() => setProfessions([]));
    api.get<Item[]>('/position-catalogs/PROFESSIONAL_SPECIALTY').then(setSpecialties).catch(() => setSpecialties([]));
  }, []);
  useEffect(() => { void load(); setPage(0); }, [fp]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = useMemo(() => {
    const q = fs.trim().toLowerCase();
    return links.filter((l) => (!fst || l.status === fst) && (!q || `${l.specialty.code} ${l.specialty.name}`.toLowerCase().includes(q)))
      .sort((a, b) => a.profession.name.localeCompare(b.profession.name) || a.specialty.name.localeCompare(b.specialty.name));
  }, [links, fs, fst]);
  const PAGE = 50, shown = rows.slice(page * PAGE, (page + 1) * PAGE);
  const sel = specialties.find((s) => s.id === form?.specialtyId);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (!form) return; setError(null);
    if (form.effectiveTo && form.effectiveTo < form.effectiveFrom) { setError('La vigencia hasta no puede ser anterior a la vigencia desde'); return; }
    if (!form.id && form.status === 'ACTIVE' && links.some((l) => l.status === 'ACTIVE' && l.professionId === form.professionId && l.specialtyId === form.specialtyId && (!l.effectiveTo || l.effectiveTo.slice(0, 10) >= form.effectiveFrom) && (!form.effectiveTo || l.effectiveFrom.slice(0, 10) <= form.effectiveTo))) {
      setError('Ya existe una asociación activa de esta profesión y especialidad en ese período'); return;
    }
    try {
      if (form.id) await api.patch(`/profession-specialties/${form.id}`, { effectiveFrom: form.effectiveFrom, effectiveTo: form.effectiveTo || '', status: form.status, notes: form.notes });
      else await api.post('/profession-specialties', { professionId: form.professionId, specialtyId: form.specialtyId, effectiveFrom: form.effectiveFrom, ...(form.effectiveTo ? { effectiveTo: form.effectiveTo } : {}), notes: form.notes || undefined });
      setNotice(form.id ? 'Asociación modificada (queda registrada en el historial)' : 'Asociación creada'); setForm(null); void load();
    } catch (err) { setError(msgOf(err, 'No se pudo guardar la asociación')); }
  };
  const deactivate = async (l: Link) => {
    if (!window.confirm(`¿Desactivar la asociación «${l.profession.name}» – «${l.specialty.name}»? Se cierra su vigencia; no se elimina.`)) return;
    try { await api.delete(`/profession-specialties/${l.id}`); setNotice('Asociación desactivada'); void load(); } catch (err) { setError(msgOf(err, 'No se pudo desactivar')); }
  };
  return (
    <div className="card">
      <h3>Asociaciones profesión – especialidad</h3>
      <p className="hint">Una profesión puede tener varias especialidades y una especialidad puede asociarse a varias profesiones, salvo las exclusivas (una sola profesión a la vez). Las transversales aplican a cualquier profesión. Las asociaciones no se eliminan: se desactivan o se cierra su vigencia. La asociación describe el catálogo y no constituye una acreditación profesional del colaborador.</p>
      <div className="row-actions" style={{ flexWrap: 'wrap', gap: '0.5rem', alignItems: 'end' }}>
        <label>Profesión<select value={fp} onChange={(e) => setFp(e.target.value)}><option value="">Todas</option>{professions.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></label>
        <label>Especialidad<input value={fs} placeholder="Buscar por código o nombre" onChange={(e) => { setFs(e.target.value); setPage(0); }} /></label>
        <label>Estado<select value={fst} onChange={(e) => { setFst(e.target.value); setPage(0); }}><option value="">Todos</option><option value="ACTIVE">Activas</option><option value="INACTIVE">Inactivas</option></select></label>
        {can.update && <button type="button" className="btn primary" onClick={() => { setError(null); setForm({ professionId: fp, specialtyId: '', effectiveFrom: today(), effectiveTo: '', status: 'ACTIVE', notes: '' }); }}>+ Nueva asociación</button>}
      </div>
      {notice && <p className="ok">{notice}</p>}
      {error && !form && <p className="error">{error}</p>}
      <table className="table">
        <thead><tr><th>Profesión</th><th>Especialidad</th><th>Alcance</th><th>Desde</th><th>Hasta</th><th>Estado</th><th>Observación</th><th /></tr></thead>
        <tbody>
          {shown.map((l) => (
            <tr key={l.id}>
              <td>{l.profession.code} · {l.profession.name}</td><td>{l.specialty.code} · {l.specialty.name}</td><td>{SPECIALTY_SCOPES[specialtyScope(l.specialty)]}</td>
              <td>{day(l.effectiveFrom)}</td><td>{day(l.effectiveTo)}</td>
              <td><span className={`badge ${l.status === 'ACTIVE' ? 'active' : 'terminated'}`}>{l.status === 'ACTIVE' ? 'Activa' : 'Inactiva'}</span></td><td>{l.notes ?? ''}</td>
              <td className="row-actions">
                {can.update && <button type="button" className="btn" onClick={() => { setError(null); setForm({ id: l.id, professionId: l.professionId, specialtyId: l.specialtyId, effectiveFrom: l.effectiveFrom.slice(0, 10), effectiveTo: l.effectiveTo?.slice(0, 10) ?? '', status: l.status, notes: l.notes ?? '' }); }}>Editar</button>}
                {can.status && l.status === 'ACTIVE' && <button type="button" className="btn" onClick={() => void deactivate(l)}>Desactivar</button>}
                <button type="button" className="btn" onClick={() => setHistory(l)}>Historial</button>
              </td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={8} className="empty">Sin asociaciones para el filtro</td></tr>}
        </tbody>
      </table>
      {rows.length > PAGE && <div className="row-actions"><button type="button" className="btn" disabled={!page} onClick={() => setPage(page - 1)}>Anterior</button><small>{page * PAGE + 1}–{Math.min(rows.length, (page + 1) * PAGE)} de {rows.length}</small><button type="button" className="btn" disabled={(page + 1) * PAGE >= rows.length} onClick={() => setPage(page + 1)}>Siguiente</button></div>}
      {form && (
        <Modal title={form.id ? 'Modificar asociación' : 'Nueva asociación profesión – especialidad'} onClose={() => setForm(null)}>
          <form className="form-grid" onSubmit={submit}>
            <label>Profesión *<select required disabled={!!form.id} value={form.professionId} onChange={(e) => setForm({ ...form, professionId: e.target.value })}><option value="">—</option>
              {professions.filter((p) => p.status === 'ACTIVE' || p.id === form.professionId).map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></label>
            <label>Especialidad *<select required disabled={!!form.id} value={form.specialtyId} onChange={(e) => setForm({ ...form, specialtyId: e.target.value })}><option value="">—</option>
              {specialties.filter((s) => s.status === 'ACTIVE' || s.id === form.specialtyId).map((s) => <option key={s.id} value={s.id}>{s.code} · {s.name}{specialtyScope(s) !== 'ESPECIFICA' ? ` (${specialtyScope(s) === 'EXCLUSIVA' ? 'exclusiva' : 'transversal'})` : ''}</option>)}</select></label>
            {sel && <small style={{ gridColumn: '1 / -1' }}>Alcance: {SPECIALTY_SCOPES[specialtyScope(sel)]}</small>}
            <label>Vigencia desde *<input type="date" required value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} /></label>
            <label>Vigencia hasta<input type="date" value={form.effectiveTo} onChange={(e) => setForm({ ...form, effectiveTo: e.target.value })} /></label>
            {form.id && <label>Estado<select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}><option value="ACTIVE">Activa</option><option value="INACTIVE">Inactiva</option></select></label>}
            <label style={{ gridColumn: '1 / -1' }}>Observación<input maxLength={300} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
            {error && <p className="error" style={{ gridColumn: '1 / -1' }}>{error}</p>}
            <div className="form-actions row-actions" style={{ gridColumn: '1 / -1' }}><button type="submit" className="btn primary">Guardar</button><button type="button" className="btn" onClick={() => setForm(null)}>Cancelar</button></div>
          </form>
        </Modal>
      )}
      {history && <Modal title={`Historial: ${history.profession.name} – ${history.specialty.name}`} onClose={() => setHistory(null)}><HistoryTable entity="ProfessionSpecialty" id={history.id} /></Modal>}
    </div>
  );
}
