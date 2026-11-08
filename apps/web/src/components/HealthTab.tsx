import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import type { HealthInstitution } from '../api/types';
import { civil } from './AfpTab';
import { MaintainerAuditPanel, type AuditRow } from './MaintainerAuditPanel';
import { LockButton, PayrollLockPanel, type PayrollLock } from './PayrollLockPanel';

interface Row {
  id: string; healthInstitutionId: string; healthInstitution: { id: string; name: string; type: string } | null; planUfValue: number | null;
  effectiveFrom: string; effectiveTo: string | null; status: 'ACTIVE' | 'FINISHED' | 'PENDING' | 'ANNULLED' | 'REGULARIZED'; notes: string | null;
  protectedPeriods: string[]; payrollLocks: PayrollLock[]; removable: boolean; auditCount: number;
}
const STATUS: Record<string, string> = { ACTIVE: 'Vigente', FINISHED: 'Finalizada', PENDING: 'Pendiente', ANNULLED: 'Anulada', REGULARIZED: 'Regularizada' };
const FIELDS: Record<string, string> = { healthInstitutionId: 'Institución', planUfValue: 'Plan (UF)', effectiveFrom: 'Vigente desde', effectiveTo: 'Vigente hasta', status: 'Estado', notes: 'Observaciones' };
const msg = (e: unknown, fb: string) => (e instanceof ApiError ? e.message : fb);
const empty = { healthInstitutionId: '', planUfValue: '', effectiveFrom: '', notes: '' };

/** Ficha Persona → Salud: alta con cierre automático, corrección y baja con motivo, filtros e historial. */
export function HealthTab({ employeeId, onChange }: { employeeId: string; onChange: () => Promise<void> }) {
  const [institutions, setInstitutions] = useState<HealthInstitution[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [form, setForm] = useState(empty);
  const [mode, setMode] = useState<'none' | 'new' | { correct: Row } | { remove: Row } | { detail: Row } | { lock: Row }>('none');
  const [filter, setFilter] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [audit, setAudit] = useState<{ row: Row; items: AuditRow[] } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => { setRows(await api.get<Row[]>(`/health-affiliations?employeeId=${employeeId}`)); }, [employeeId]);
  useEffect(() => { api.get<HealthInstitution[]>('/health-institutions').then(setInstitutions).catch(() => setInstitutions([])); load().catch((e) => setError(msg(e, 'No se pudo cargar el historial de salud'))); }, [load]);

  const names = useMemo(() => Object.fromEntries(institutions.map((i) => [i.id, i.name])), [institutions]);
  const selected = institutions.find((i) => i.id === form.healthInstitutionId);
  const visible = rows.filter((r) => !filter || r.status === filter);
  const newValidity = (r: Row) => (r.status === 'ACTIVE' && !r.effectiveTo ? (day: string) => { setForm({ ...empty, healthInstitutionId: r.healthInstitutionId, planUfValue: r.planUfValue?.toString() ?? '', effectiveFrom: day }); setError(null); setMode('new'); } : undefined);
  const done = async (text: string) => { setNotice(text); setMode('none'); setForm(empty); await load(); await onChange(); };

  async function create(e: FormEvent) {
    e.preventDefault(); setError(null); setNotice(null); setBusy(true);
    try {
      const r = await api.post<{ closedPrevious: { effectiveTo: string } | null }>('/health-affiliations', { employeeId, healthInstitutionId: form.healthInstitutionId, planUfValue: form.planUfValue ? Number(form.planUfValue) : undefined, effectiveFrom: form.effectiveFrom, notes: form.notes || undefined });
      await done(`Afiliación registrada desde el ${civil(form.effectiveFrom)}.${r.closedPrevious ? ` La anterior se cerró el ${civil(r.closedPrevious.effectiveTo)}.` : ''}`);
    } catch (err) { setError(msg(err, 'No se pudo registrar la afiliación de salud')); } finally { setBusy(false); }
  }

  return (
    <div>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="success" role="status">{notice}</p>}
      <div className="page-header">
        <p className="hint">Historial de salud (Fonasa/Isapre). Al registrar un cambio, la afiliación anterior se cierra el día previo. Correcciones y bajas exigen motivo y quedan en el historial.</p>
        <div className="row-actions">
          <label>Estado <select aria-label="Filtrar por estado" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="">Todos</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <button onClick={() => { setMode(mode === 'new' ? 'none' : 'new'); setError(null); }}>{mode === 'new' ? 'Cancelar' : 'Registrar cambio de salud'}</button>
        </div>
      </div>

      {mode === 'new' && (
        <form className="card form-grid" onSubmit={create}>
          <label>Institución<select value={form.healthInstitutionId} onChange={(e) => setForm({ ...form, healthInstitutionId: e.target.value })} required><option value="">Seleccionar...</option>{institutions.filter((i) => i.isActive).map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></label>
          {selected?.type === 'ISAPRE' && <label>Valor del plan (UF)<input type="number" step="0.0001" min="0" value={form.planUfValue} onChange={(e) => setForm({ ...form, planUfValue: e.target.value })} /></label>}
          <label>Vigente desde<input type="date" min="1900-01-01" max="2200-12-31" value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} required /></label>
          <label>Observaciones<input maxLength={500} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
          <div className="form-actions"><button type="submit" disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button></div>
        </form>
      )}
      {typeof mode === 'object' && 'correct' in mode && <CorrectForm row={mode.correct} institutions={institutions} onNewValidity={newValidity(mode.correct)} onCancel={() => setMode('none')} onDone={(t) => void done(t)} onError={setError} />}
      {typeof mode === 'object' && 'remove' in mode && <RemoveForm row={mode.remove} onCancel={() => setMode('none')} onDone={(t) => void done(t)} onError={setError} />}
      {typeof mode === 'object' && 'detail' in mode && (
        <div className="card"><div className="page-header"><h3>Detalle de la afiliación</h3><button className="secondary" onClick={() => setMode('none')}>Cerrar</button></div>
          <dl className="compact"><dt>Institución</dt><dd>{mode.detail.healthInstitution?.name}</dd><dt>Tipo</dt><dd>{mode.detail.healthInstitution?.type}</dd><dt>Plan (UF)</dt><dd>{mode.detail.planUfValue ?? '—'}</dd><dt>Vigencia</dt><dd>{civil(mode.detail.effectiveFrom)} – {mode.detail.effectiveTo ? civil(mode.detail.effectiveTo) : 'Vigente'}</dd><dt>Estado</dt><dd>{STATUS[mode.detail.status]}</dd><dt>Observaciones</dt><dd>{mode.detail.notes ?? '—'}</dd><dt>Liquidaciones que la protegen</dt><dd>{mode.detail.protectedPeriods.join(', ') || 'Ninguna'}</dd></dl></div>
      )}

      {typeof mode === 'object' && 'lock' in mode && <PayrollLockPanel subject={`${mode.lock.healthInstitution?.name ?? ''} desde ${civil(mode.lock.effectiveFrom)}`} locks={mode.lock.payrollLocks} regularize={{ type: 'HEALTH_AFFILIATION', id: mode.lock.id }} onNewValidity={newValidity(mode.lock)} onClose={() => setMode('none')} />}

      <table className="table">
        <thead><tr><th>Institución</th><th>Plan (UF)</th><th>Vigente desde</th><th>Vigente hasta</th><th>Estado</th><th>Acciones</th></tr></thead>
        <tbody>
          {visible.map((h) => (
            <tr key={h.id} className={h.status === 'ANNULLED' ? 'muted' : ''}>
              <td>{h.healthInstitution?.name}</td><td>{h.planUfValue ?? '-'}</td><td>{civil(h.effectiveFrom)}</td><td>{h.effectiveTo ? civil(h.effectiveTo) : h.status === 'ANNULLED' || h.status === 'REGULARIZED' ? '—' : 'Vigente'}</td>
              <td><span className={`badge ${h.status.toLowerCase()}`}>{STATUS[h.status] ?? h.status}</span> <LockButton locks={h.payrollLocks} onOpen={() => { setMode({ lock: h }); setError(null); }} /></td>
              <td className="actions">
                <button type="button" className="secondary" onClick={() => setMode({ detail: h })}>Ver</button>
                {h.status !== 'ANNULLED' && h.status !== 'REGULARIZED' && <button type="button" className="secondary" onClick={() => { setMode({ correct: h }); setError(null); }}>Corregir</button>}
                {h.status !== 'ANNULLED' && h.status !== 'REGULARIZED' && h.protectedPeriods.length === 0 && <button type="button" className="secondary" onClick={() => { setMode({ remove: h }); setError(null); }}>{h.removable ? 'Eliminar' : 'Anular'}</button>}
                <button type="button" className="secondary" onClick={() => api.get<AuditRow[]>(`/health-affiliations/${h.id}/audit`).then((items) => setAudit({ row: h, items })).catch((e) => setError(msg(e, 'No se pudo cargar el historial')))}>Historial ({h.auditCount})</button>
              </td>
            </tr>
          ))}
          {visible.length === 0 && <tr><td colSpan={6} className="empty">Sin afiliación de salud registrada.</td></tr>}
        </tbody>
      </table>
      {audit && <MaintainerAuditPanel title={`${audit.row.healthInstitution?.name ?? ''} desde ${civil(audit.row.effectiveFrom)}`} items={audit.items} fields={FIELDS} names={names} onClose={() => setAudit(null)} />}
    </div>
  );
}

function CorrectForm({ row, institutions, onNewValidity, onCancel, onDone, onError }: { row: Row; institutions: HealthInstitution[]; onNewValidity?: (day: string) => void; onCancel: () => void; onDone: (t: string) => void; onError: (e: string | null) => void }) {
  const locked = row.protectedPeriods.length > 0;
  const [f, setF] = useState({ healthInstitutionId: row.healthInstitutionId, planUfValue: row.planUfValue?.toString() ?? '', effectiveFrom: row.effectiveFrom, effectiveTo: row.effectiveTo ?? '', notes: row.notes ?? '', reason: '' });
  const [closing, setClosing] = useState(!!row.effectiveTo);
  const [busy, setBusy] = useState(false);
  const isapre = institutions.find((i) => i.id === f.healthInstitutionId)?.type === 'ISAPRE';
  async function submit(e: FormEvent) {
    e.preventDefault(); onError(null); setBusy(true);
    const body: Record<string, unknown> = { reason: f.reason, notes: f.notes || null };
    if (!locked) Object.assign(body, { healthInstitutionId: f.healthInstitutionId, planUfValue: isapre && f.planUfValue ? Number(f.planUfValue) : null, effectiveFrom: f.effectiveFrom, effectiveTo: (closing && f.effectiveTo) || null });
    try { await api.patch(`/health-affiliations/${row.id}`, body); onDone('Corrección registrada en el historial.'); }
    catch (err) { onError(msg(err, 'No se pudo corregir la afiliación')); } finally { setBusy(false); }
  }
  return (
    <form className="card form-grid" onSubmit={submit}>
      <h3 style={{ gridColumn: '1 / -1' }}>Corregir afiliación {row.healthInstitution?.name} desde {civil(row.effectiveFrom)}</h3>
      {locked && <PayrollLockPanel subject={`${row.healthInstitution?.name ?? ''} desde ${civil(row.effectiveFrom)}`} locks={row.payrollLocks} regularize={{ type: 'HEALTH_AFFILIATION', id: row.id }} onNewValidity={onNewValidity} />}
      <label>Institución<select disabled={locked} value={f.healthInstitutionId} onChange={(e) => setF({ ...f, healthInstitutionId: e.target.value })}>{institutions.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></label>
      {isapre && <label>Valor del plan (UF)<input type="number" step="0.0001" min="0" disabled={locked} value={f.planUfValue} onChange={(e) => setF({ ...f, planUfValue: e.target.value })} /></label>}
      <label>Vigente desde<input type="date" disabled={locked} value={f.effectiveFrom} onChange={(e) => setF({ ...f, effectiveFrom: e.target.value })} required /></label>
      <label>Término<select disabled={locked} value={closing ? 'si' : 'no'} onChange={(e) => { const c = e.target.value === 'si'; setClosing(c); if (!c) setF({ ...f, effectiveTo: '' }); }}><option value="no">Sigue vigente</option><option value="si">Tiene fecha de término</option></select></label>
      {closing && <label>Vigente hasta<input type="date" disabled={locked} required value={f.effectiveTo} onChange={(e) => setF({ ...f, effectiveTo: e.target.value })} /></label>}
      <label>Observaciones<input maxLength={500} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
      <label style={{ gridColumn: '1 / -1' }}>Motivo de la corrección (obligatorio)<input minLength={10} maxLength={500} required value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>
      <div className="form-actions"><button type="button" className="secondary" onClick={onCancel}>Cancelar</button><button type="submit" disabled={busy}>{busy ? 'Guardando…' : 'Registrar corrección'}</button></div>
    </form>
  );
}

function RemoveForm({ row, onCancel, onDone, onError }: { row: Row; onCancel: () => void; onDone: (t: string) => void; onError: (e: string | null) => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const verb = row.removable ? 'Eliminar' : 'Anular';
  async function submit(e: FormEvent) {
    e.preventDefault(); onError(null); setBusy(true);
    try {
      const r = await api.delete<{ mode: string; reopenedPrevious: string | null }>(`/health-affiliations/${row.id}`, { reason });
      onDone(`${r.mode === 'ELIMINADO' ? 'Afiliación eliminada (sus valores quedan en la bitácora).' : 'Afiliación anulada (se conserva en el historial).'}${r.reopenedPrevious ? ' La afiliación anterior se reabrió.' : ''}`);
    } catch (err) { onError(msg(err, `No se pudo ${verb.toLowerCase()} la afiliación`)); } finally { setBusy(false); }
  }
  return (
    <form className="card form-grid" onSubmit={submit}>
      <h3 style={{ gridColumn: '1 / -1' }}>{verb} afiliación {row.healthInstitution?.name} desde {civil(row.effectiveFrom)}</h3>
      <p className="hint" style={{ gridColumn: '1 / -1' }}>{row.removable ? 'No hay liquidaciones en su vigencia: se eliminará definitivamente y sus valores quedarán en la bitácora.' : 'Tiene liquidaciones abiertas: se anulará y seguirá visible en el historial.'}</p>
      <label style={{ gridColumn: '1 / -1' }}>Motivo (obligatorio)<input minLength={10} maxLength={500} required value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <div className="form-actions"><button type="button" className="secondary" onClick={onCancel}>Cancelar</button><button type="submit" disabled={busy}>{busy ? 'Procesando…' : `Confirmar: ${verb.toLowerCase()}`}</button></div>
    </form>
  );
}
