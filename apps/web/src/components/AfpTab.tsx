import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import type { AfpEntity } from '../api/types';
import { LockButton, PayrollLockPanel, type PayrollLock } from './PayrollLockPanel';

/** Fecha civil AAAA-MM-DD → DD-MM-AAAA, sin pasar por Date (evita el corrimiento por zona horaria). */
export const civil = (d?: string | null) => (d ? `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}` : '');

type Status = 'ACTIVE' | 'FINISHED' | 'PENDING' | 'ANNULLED' | 'REGULARIZED';
interface AfpRow {
  id: string; employeeId: string; afp: { id: string; name: string }; afpId: string;
  affiliationDate: string; afpJoinDate: string; effectiveFrom: string; effectiveTo: string | null; status: Status;
  fundType: string | null; mandatoryContributionPct: number | null; afpCommissionPct: number | null; additionalContributionPct: number | null;
  heavyWork: boolean; heavyWorkPct: number | null; notes: string | null; auditCount: number; protectedPeriods: string[]; payrollLocks: PayrollLock[];
}
interface Rate { value: number; version: number; effectiveFrom: string; source: string | null }
interface Rates { on: string; mandatory: Rate | null; commission: Rate | null; warnings: string[] }
interface AuditRow { id: string; action: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null; reason: string | null; performedBy: string; performedAt: string }

const STATUS: Record<Status, string> = { ACTIVE: 'Vigente', FINISHED: 'Finalizada', PENDING: 'Pendiente', ANNULLED: 'Anulada', REGULARIZED: 'Regularizada' };
const ACTION: Record<string, string> = { ALTA: 'Alta', CIERRE_AUTOMATICO: 'Cierre automático', CORRECCION: 'Corrección', ANULACION: 'Anulación' };
const FIELD: Record<string, string> = { afpId: 'AFP', affiliationDate: 'Afiliación al sistema', afpJoinDate: 'Incorporación a la AFP', effectiveFrom: 'Vigente desde', effectiveTo: 'Vigente hasta', status: 'Estado', fundType: 'Fondo', additionalContributionPct: 'Cotización adicional', heavyWork: 'Trabajo pesado', heavyWorkPct: '% trabajo pesado', notes: 'Observaciones', mandatoryContributionPct: 'Cotización obligatoria', afpCommissionPct: 'Comisión' };
const pct = (n: number | null) => (n === null ? '—' : `${n.toLocaleString('es-CL', { maximumFractionDigits: 3 })} %`);
const msg = (e: unknown, fb: string) => (e instanceof ApiError ? e.message : fb);

const empty = { afpId: '', affiliationDate: '', afpJoinDate: '', effectiveFrom: '', additionalContributionPct: '', fundType: '', heavyWork: false, heavyWorkPct: '', notes: '' };

/**
 * Ficha Persona → AFP. Historial cronológico con las tres fechas tal como se ingresaron; alta con
 * cierre automático de la afiliación anterior; corrección y anulación con motivo (auditadas). Las
 * tasas legales se muestran desde los parámetros versionados vigentes a la fecha de vigencia.
 */
export function AfpTab({ employeeId, onChange }: { employeeId: string; onChange: () => Promise<void> }) {
  const [afps, setAfps] = useState<AfpEntity[]>([]);
  const [rows, setRows] = useState<AfpRow[]>([]);
  const [form, setForm] = useState(empty);
  const [rates, setRates] = useState<Rates | null>(null);
  const [mode, setMode] = useState<'none' | 'new' | { correct: AfpRow } | { annul: AfpRow } | { lock: AfpRow }>('none');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [audit, setAudit] = useState<{ row: AfpRow; items: AuditRow[] } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => { setRows(await api.get<AfpRow[]>(`/employee-afp?employeeId=${employeeId}`)); }, [employeeId]);
  useEffect(() => { api.get<AfpEntity[]>('/afp-entities').then(setAfps).catch(() => setAfps([])); load().catch((e) => setError(msg(e, 'No se pudo cargar el historial AFP'))); }, [load]);
  useEffect(() => {
    if (!form.afpId || !/^\d{4}-\d{2}-\d{2}$/.test(form.effectiveFrom)) { setRates(null); return; }
    api.get<Rates>(`/employee-afp/rates?afpId=${form.afpId}&on=${form.effectiveFrom}`).then(setRates).catch(() => setRates(null));
  }, [form.afpId, form.effectiveFrom]);

  const done = async (text: string) => { setNotice(text); setMode('none'); setForm(empty); await load(); await onChange(); };

  async function create(e: FormEvent) {
    e.preventDefault(); setError(null); setNotice(null); setBusy(true);
    try {
      const r = await api.post<{ closedPrevious: { effectiveTo: string } | null; warnings: string[] }>('/employee-afp', {
        employeeId, afpId: form.afpId, affiliationDate: form.affiliationDate, afpJoinDate: form.afpJoinDate, effectiveFrom: form.effectiveFrom,
        fundType: form.fundType || undefined, additionalContributionPct: form.additionalContributionPct ? Number(form.additionalContributionPct) : undefined,
        heavyWork: form.heavyWork, heavyWorkPct: form.heavyWork && form.heavyWorkPct ? Number(form.heavyWorkPct) : undefined, notes: form.notes || undefined,
      });
      await done(`Afiliación registrada desde el ${civil(form.effectiveFrom)}.${r.closedPrevious ? ` La afiliación anterior se cerró el ${civil(r.closedPrevious.effectiveTo)}.` : ''}${r.warnings.length ? ` ${r.warnings.join(' ')}` : ''}`);
    } catch (err) { setError(msg(err, 'No se pudo registrar la afiliación AFP')); } finally { setBusy(false); }
  }

  const newValidity = (r: AfpRow) => (r.status === 'ACTIVE' && !r.effectiveTo ? (day: string) => { setForm({ ...empty, afpId: r.afpId, affiliationDate: r.affiliationDate, afpJoinDate: r.afpJoinDate, effectiveFrom: day, fundType: r.fundType ?? '' }); setError(null); setMode('new'); } : undefined);
  const active = rows.filter((r) => r.status !== 'ANNULLED');
  const current = active.find((r) => !r.effectiveTo) ?? null;

  return (
    <div>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="success" role="status">{notice}</p>}
      <div className="page-header">
        <p className="hint">Historial de afiliación AFP en orden cronológico. Al registrar un cambio, la afiliación anterior se cierra el día previo a la nueva vigencia. Las correcciones y anulaciones exigen motivo y quedan auditadas.</p>
        <button onClick={() => { setMode(mode === 'new' ? 'none' : 'new'); setError(null); }}>{mode === 'new' ? 'Cancelar' : 'Registrar cambio de AFP'}</button>
      </div>

      {mode === 'new' && (
        <form className="card form-grid" onSubmit={create}>
          <label>AFP<select value={form.afpId} onChange={(e) => setForm({ ...form, afpId: e.target.value })} required><option value="">Seleccionar...</option>{afps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
          <label>Fecha afiliación al sistema<input type="date" min="1900-01-01" max="2200-12-31" value={form.affiliationDate} onChange={(e) => setForm({ ...form, affiliationDate: e.target.value })} required /><small className="hint">Primera afiliación al sistema de pensiones.</small></label>
          <label>Fecha incorporación a esta AFP<input type="date" min="1900-01-01" max="2200-12-31" value={form.afpJoinDate} onChange={(e) => setForm({ ...form, afpJoinDate: e.target.value })} required /><small className="hint">Ingreso o traspaso a esta administradora.</small></label>
          <label>Vigente desde<input type="date" min="1900-01-01" max="2200-12-31" value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} required /><small className="hint">{current ? `La afiliación vigente (${current.afp.name}) se cerrará el día anterior.` : 'Desde cuándo rige en GPR.'}</small></label>
          <label>Cotización obligatoria<input value={rates ? pct(rates.mandatory?.value ?? null) : 'Elija AFP y fecha'} readOnly /><small className="hint">{rates?.mandatory ? `Parámetro legal v${rates.mandatory.version} vigente desde ${civil(rates.mandatory.effectiveFrom)}` : 'Desde parámetros legales versionados'}</small></label>
          <label>Comisión AFP<input value={rates ? pct(rates.commission?.value ?? null) : 'Elija AFP y fecha'} readOnly /><small className="hint">{rates?.commission ? `Parámetro legal v${rates.commission.version} vigente desde ${civil(rates.commission.effectiveFrom)}` : 'Desde parámetros legales versionados'}</small></label>
          <label>Cotización adicional voluntaria (%)<input type="number" step="0.001" min="0" max="100" value={form.additionalContributionPct} onChange={(e) => setForm({ ...form, additionalContributionPct: e.target.value })} /></label>
          <label>Tipo de fondo<select value={form.fundType} onChange={(e) => setForm({ ...form, fundType: e.target.value })}><option value="">No informado</option>{['A', 'B', 'C', 'D', 'E'].map((f) => <option key={f} value={f}>{f}</option>)}</select></label>
          <label>Trabajo pesado<select value={form.heavyWork ? 'true' : 'false'} onChange={(e) => setForm({ ...form, heavyWork: e.target.value === 'true' })}><option value="false">No</option><option value="true">Sí</option></select></label>
          {form.heavyWork && <label>% trabajo pesado<input type="number" step="0.01" min="0" max="100" required value={form.heavyWorkPct} onChange={(e) => setForm({ ...form, heavyWorkPct: e.target.value })} /></label>}
          <label>Observaciones<input maxLength={500} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
          {rates?.warnings.map((w, i) => <p key={i} className="hint">{w}</p>)}
          <div className="form-actions"><button type="submit" disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button></div>
        </form>
      )}

      {typeof mode === 'object' && 'correct' in mode && <CorrectForm row={mode.correct} afps={afps} onNewValidity={newValidity(mode.correct)} onCancel={() => setMode('none')} onDone={(t) => void done(t)} onError={setError} />}
      {typeof mode === 'object' && 'annul' in mode && <AnnulForm row={mode.annul} onCancel={() => setMode('none')} onDone={(t) => void done(t)} onError={setError} />}

      {typeof mode === 'object' && 'lock' in mode && <PayrollLockPanel subject={`${mode.lock.afp.name} desde ${civil(mode.lock.effectiveFrom)}`} locks={mode.lock.payrollLocks} regularize={{ type: 'EMPLOYEE_AFP', id: mode.lock.id }} onNewValidity={newValidity(mode.lock)} onClose={() => setMode('none')} />}

      <table className="table">
        <thead><tr><th>AFP</th><th>Afiliación al sistema</th><th>Incorporación a la AFP</th><th>Vigente desde</th><th>Vigente hasta</th><th>Cotización obligatoria</th><th>Comisión</th><th>Adicional</th><th>Fondo</th><th>Estado</th><th>Acciones</th></tr></thead>
        <tbody>
          {rows.map((h) => (
            <tr key={h.id} className={h.status === 'ANNULLED' ? 'muted' : ''}>
              <td>{h.afp.name}</td><td>{civil(h.affiliationDate)}</td><td>{civil(h.afpJoinDate)}</td><td><strong>{civil(h.effectiveFrom)}</strong></td>
              <td>{h.effectiveTo ? civil(h.effectiveTo) : h.status === 'ANNULLED' || h.status === 'REGULARIZED' ? '—' : 'Vigente'}</td>
              <td>{pct(h.mandatoryContributionPct)}</td><td>{pct(h.afpCommissionPct)}</td><td>{pct(h.additionalContributionPct)}</td><td>{h.fundType ?? '—'}</td>
              <td><span className={`badge ${h.status.toLowerCase()}`}>{STATUS[h.status] ?? h.status}</span> <LockButton locks={h.payrollLocks} onOpen={() => { setMode({ lock: h }); setError(null); }} /></td>
              <td className="actions">
                {h.status !== 'ANNULLED' && h.status !== 'REGULARIZED' && <button type="button" className="secondary" onClick={() => { setMode({ correct: h }); setError(null); }}>Corregir</button>}
                {h.status !== 'ANNULLED' && h.status !== 'REGULARIZED' && h.protectedPeriods.length === 0 && <button type="button" className="secondary" onClick={() => { setMode({ annul: h }); setError(null); }}>Anular</button>}
                <button type="button" className="secondary" onClick={() => api.get<AuditRow[]>(`/employee-afp/${h.id}/audit`).then((items) => setAudit({ row: h, items })).catch((e) => setError(msg(e, 'No se pudo cargar la auditoría')))}>Auditoría ({h.auditCount})</button>
              </td>
            </tr>
          ))}
          {rows.length === 0 && <tr><td colSpan={11} className="empty">Sin afiliación AFP registrada.</td></tr>}
        </tbody>
      </table>

      {audit && (
        <div className="card">
          <div className="page-header"><h3>Auditoría · {audit.row.afp.name} desde {civil(audit.row.effectiveFrom)}</h3><button className="secondary" onClick={() => setAudit(null)}>Cerrar</button></div>
          {audit.items.length === 0 ? <p className="hint">Registro anterior a la auditoría AFP: sin movimientos registrados.</p> : (
            <table className="table"><thead><tr><th>Fecha y hora</th><th>Acción</th><th>Usuario</th><th>Motivo</th><th>Cambios</th></tr></thead>
              <tbody>{audit.items.map((a) => <tr key={a.id}><td>{new Date(a.performedAt).toLocaleString('es-CL')}</td><td>{ACTION[a.action] ?? a.action}</td><td>{a.performedBy}</td><td>{a.reason ?? '—'}</td><td>{diff(a.before, a.after, afps)}</td></tr>)}</tbody></table>
          )}
        </div>
      )}
    </div>
  );
}

function diff(before: Record<string, unknown> | null, after: Record<string, unknown> | null, afps: AfpEntity[]) {
  const show = (k: string, v: unknown) => (v === null || v === undefined || v === '' ? '—' : k === 'afpId' ? afps.find((a) => a.id === v)?.name ?? String(v) : /Date|effective/.test(k) ? civil(String(v)) : typeof v === 'boolean' ? (v ? 'Sí' : 'No') : String(v));
  if (!after) return '—';
  const keys = Object.keys(FIELD).filter((k) => (before ? JSON.stringify(before[k]) !== JSON.stringify(after[k]) : after[k] !== null && after[k] !== undefined));
  return <ul className="compact">{keys.map((k) => <li key={k}>{FIELD[k]}: {before ? `${show(k, before[k])} → ` : ''}{show(k, after[k])}</li>)}</ul>;
}

function CorrectForm({ row, afps, onNewValidity, onCancel, onDone, onError }: { row: AfpRow; afps: AfpEntity[]; onNewValidity?: (day: string) => void; onCancel: () => void; onDone: (t: string) => void; onError: (e: string | null) => void }) {
  const locked = row.protectedPeriods.length > 0;
  const [f, setF] = useState({ afpId: row.afpId, affiliationDate: row.affiliationDate, afpJoinDate: row.afpJoinDate, effectiveFrom: row.effectiveFrom, effectiveTo: row.effectiveTo ?? '', fundType: row.fundType ?? '', additionalContributionPct: row.additionalContributionPct?.toString() ?? '', notes: row.notes ?? '', reason: '' });
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState(!!row.effectiveTo);
  async function submit(e: FormEvent) {
    e.preventDefault(); onError(null); setBusy(true);
    const body: Record<string, unknown> = { reason: f.reason, notes: f.notes || null };
    if (!locked) Object.assign(body, { afpId: f.afpId, affiliationDate: f.affiliationDate, afpJoinDate: f.afpJoinDate, effectiveFrom: f.effectiveFrom, effectiveTo: (closing && f.effectiveTo) || null, fundType: f.fundType || null, additionalContributionPct: f.additionalContributionPct ? Number(f.additionalContributionPct) : null });
    try { await api.patch(`/employee-afp/${row.id}`, body); onDone('Corrección registrada en la auditoría.'); }
    catch (err) { onError(msg(err, 'No se pudo corregir la afiliación')); } finally { setBusy(false); }
  }
  return (
    <form className="card form-grid" onSubmit={submit}>
      <h3 style={{ gridColumn: '1 / -1' }}>Corregir afiliación {row.afp.name} desde {civil(row.effectiveFrom)}</h3>
      {locked && <PayrollLockPanel subject={`${row.afp.name} desde ${civil(row.effectiveFrom)}`} locks={row.payrollLocks} regularize={{ type: 'EMPLOYEE_AFP', id: row.id }} onNewValidity={onNewValidity} />}
      <label>AFP<select disabled={locked} value={f.afpId} onChange={(e) => setF({ ...f, afpId: e.target.value })}>{afps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
      <label>Fecha afiliación al sistema<input type="date" disabled={locked} value={f.affiliationDate} onChange={(e) => setF({ ...f, affiliationDate: e.target.value })} required /></label>
      <label>Fecha incorporación a esta AFP<input type="date" disabled={locked} value={f.afpJoinDate} onChange={(e) => setF({ ...f, afpJoinDate: e.target.value })} required /></label>
      <label>Vigente desde<input type="date" disabled={locked} value={f.effectiveFrom} onChange={(e) => setF({ ...f, effectiveFrom: e.target.value })} required /></label>
      <label>Término de la afiliación
        <select disabled={locked} value={closing ? 'si' : 'no'} onChange={(e) => { const c = e.target.value === 'si'; setClosing(c); if (!c) setF({ ...f, effectiveTo: '' }); }}>
          <option value="no">Sigue vigente (sin término)</option>
          <option value="si">Tiene fecha de término</option>
        </select>
      </label>
      {closing && <label>Vigente hasta (último día en esta AFP)<input type="date" disabled={locked} value={f.effectiveTo} required onChange={(e) => setF({ ...f, effectiveTo: e.target.value })} /><small className="hint">Solo si terminó la relación previsional. Un cambio de AFP se registra con «Registrar cambio de AFP».</small></label>}
      <label>Tipo de fondo<select disabled={locked} value={f.fundType} onChange={(e) => setF({ ...f, fundType: e.target.value })}><option value="">No informado</option>{['A', 'B', 'C', 'D', 'E'].map((x) => <option key={x} value={x}>{x}</option>)}</select></label>
      <label>Cotización adicional (%)<input type="number" step="0.001" min="0" max="100" disabled={locked} value={f.additionalContributionPct} onChange={(e) => setF({ ...f, additionalContributionPct: e.target.value })} /></label>
      <label>Observaciones<input maxLength={500} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
      <label style={{ gridColumn: '1 / -1' }}>Motivo de la corrección (obligatorio)<input minLength={10} maxLength={500} required value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Ej.: Fecha de vigencia mal digitada según certificado de la AFP" /></label>
      <div className="form-actions"><button type="button" className="secondary" onClick={onCancel}>Cancelar</button><button type="submit" disabled={busy}>{busy ? 'Guardando…' : 'Registrar corrección'}</button></div>
    </form>
  );
}

function AnnulForm({ row, onCancel, onDone, onError }: { row: AfpRow; onCancel: () => void; onDone: (t: string) => void; onError: (e: string | null) => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault(); onError(null); setBusy(true);
    try {
      const r = await api.delete<{ reopenedPrevious: string | null }>(`/employee-afp/${row.id}`, { reason });
      onDone(`Afiliación anulada (el registro se conserva en el historial).${r.reopenedPrevious ? ' La afiliación anterior se reabrió con su vigencia original.' : ''}`);
    } catch (err) { onError(msg(err, 'No se pudo anular la afiliación')); } finally { setBusy(false); }
  }
  return (
    <form className="card form-grid" onSubmit={submit}>
      <h3 style={{ gridColumn: '1 / -1' }}>Anular afiliación {row.afp.name} desde {civil(row.effectiveFrom)}</h3>
      <p className="hint" style={{ gridColumn: '1 / -1' }}>La anulación no elimina el registro: queda en el historial como «Anulada» y deja de considerarse en vigencias y nómina.</p>
      <label style={{ gridColumn: '1 / -1' }}>Motivo de la anulación (obligatorio)<input minLength={10} maxLength={500} required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ej.: Registro duplicado ingresado por error" /></label>
      <div className="form-actions"><button type="button" className="secondary" onClick={onCancel}>Cancelar</button><button type="submit" disabled={busy}>{busy ? 'Anulando…' : 'Anular'}</button></div>
    </form>
  );
}
