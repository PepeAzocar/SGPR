import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { Modal } from '../components/Modal';

/**
 * IDN-01 (cierre) — Verificación administrativa de identidad, corrección de RUN y solicitudes pendientes.
 * Niveles: DECLARADO (solicitud sin efecto) · VALIDADO (formato y dígito verificador: no acredita identidad) ·
 * VERIFICADO (comparado con un documento oficial por un administrador distinto, con evidencia).
 */
export const LEVEL_LABEL: Record<string, string> = { DECLARADO: 'Declarado', VALIDADO: 'Validado (no verificado)', VERIFICADO: 'Verificado' };
const DOCS: Array<[string, string]> = [['CEDULA_IDENTIDAD', 'Cédula de identidad'], ['PASAPORTE', 'Pasaporte'], ['OTRO_DOCUMENTO_OFICIAL', 'Otro documento oficial']];

export function LevelBadge({ level }: { level: string | null | undefined }) {
  if (!level) return null;
  return <span className={`badge ${level === 'VERIFICADO' ? 'active' : 'inactive'}`} title={level === 'VALIDADO' ? 'El dígito verificador no acredita identidad' : undefined}>{LEVEL_LABEL[level] ?? level}</span>;
}

type Target = { id: string; email: string; personRut?: string | null };
type Mode = { kind: 'verify'; user: Target } | { kind: 'correct'; user: Target } | { kind: 'approve'; requestId: string; user: Target; rutPropuesto: string };

/** Diálogo de verificación (también aprueba solicitudes) y de solicitud de corrección. */
export function IdentityDialog({ mode, onClose, onDone }: { mode: Mode; onClose: () => void; onDone: (msg: string) => void }) {
  const [rut, setRut] = useState('');
  const [documento, setDocumento] = useState('CEDULA_IDENTIDAD');
  const [evidencia, setEvidencia] = useState('');
  const [motivo, setMotivo] = useState('');
  const [vincular, setVincular] = useState(false);
  const [coincidencias, setCoincidencias] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true); setError('');
    try {
      if (mode.kind === 'correct') {
        await api.post(`/security/users/${mode.user.id}/identity/correction`, { rutNuevo: rut, motivo, evidencia });
        onDone('Corrección solicitada: queda pendiente hasta que OTRO administrador la apruebe verificando el documento.');
      } else {
        const body = { rut, documento, evidencia, vincular };
        if (mode.kind === 'approve') await api.post(`/security/identity-requests/${mode.requestId}/approve`, body);
        else await api.post(`/security/users/${mode.user.id}/identity/verify`, body);
        onDone(`Identidad de ${mode.user.email} VERIFICADA y registrada en la bitácora.`);
      }
    } catch (e) {
      if (e instanceof ApiError && e.details.length) setCoincidencias(e.details);
      setError(e instanceof Error ? e.message : 'No se pudo completar');
    } finally { setBusy(false); }
  }
  const title = mode.kind === 'correct' ? `Corregir RUN · ${mode.user.email}` : `Verificar identidad · ${mode.user.email}`;
  return <Modal title={title} subtitle={mode.kind === 'correct' ? 'requiere aprobación de otro administrador' : 'compare con el documento original de la persona'} onClose={onClose}>
    {error && <p className="error">{error}</p>}
    {mode.kind === 'correct' ? <>
      <p>RUN registrado: <strong>{mode.user.personRut}</strong>. La corrección no rige hasta que otro administrador, distinto de usted y de la persona, la apruebe digitando el RUN desde el documento.</p>
      <label>RUN correcto<input value={rut} onChange={(e) => setRut(e.target.value)} placeholder="12345678-K" maxLength={14} /></label>
      <label>Motivo<input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ej.: RUN digitado con error al crear la cuenta" /></label>
      <label>Evidencia<textarea value={evidencia} onChange={(e) => setEvidencia(e.target.value)} placeholder="Documento revisado, número de serie, fecha y quién lo revisó" /></label>
    </> : <>
      <p>Revise el documento de la persona y <strong>digite el RUN tal como aparece en él</strong>{mode.kind === 'approve' ? ` (propuesto: ${mode.rutPropuesto})` : mode.user.personRut ? ` (registrado: ${mode.user.personRut})` : ''}. No puede verificar su propia identidad ni la de quien verificó la suya.</p>
      <label>RUN según el documento<input value={rut} onChange={(e) => setRut(e.target.value)} placeholder="12345678-K" maxLength={14} /></label>
      <label>Documento revisado<select value={documento} onChange={(e) => setDocumento(e.target.value)}>{DOCS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      <label>Evidencia de la verificación<textarea value={evidencia} onChange={(e) => setEvidencia(e.target.value)} placeholder="Número de serie, vigencia, fecha, en persona o por videollamada con documento, etc. (mínimo 20 caracteres)" /></label>
      {coincidencias.length > 0 && <label style={{ display: 'block' }}><input type="checkbox" checked={vincular} onChange={(e) => setVincular(e.target.checked)} /> Verifiqué que <strong>{coincidencias.join(', ')}</strong> corresponde(n) a la MISMA persona y autorizo su vinculación.</label>}
    </>}
    <div className="row-actions" style={{ marginTop: '0.75rem' }}>
      <button type="button" disabled={busy || rut.trim().length < 3 || evidencia.trim().length < 20 || (mode.kind === 'correct' && motivo.trim().length < 15)} onClick={submit}>{busy ? 'Procesando…' : mode.kind === 'correct' ? 'Solicitar corrección' : 'Verificar identidad'}</button>
      <button type="button" className="secondary" onClick={onClose}>Cancelar</button>
    </div>
  </Modal>;
}

type Req = { id: string; tipo: string; estado: string; rutAnterior: string | null; rutPropuesto: string; motivo: string; evidencia: string | null; coincidencias: Array<{ ref: string }> | null; solicitadoPor: string; solicitadoEn: string; user: { email: string; personRut: string | null } ; userId: string };

/** Solicitudes de identidad pendientes (declaraciones con coincidencias y correcciones de RUN). */
export function IdentityRequestsPanel({ canManage, onChanged }: { canManage: boolean; onChanged: () => void }) {
  const [rows, setRows] = useState<Req[]>([]);
  const [dialog, setDialog] = useState<Mode | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const load = () => api.get<Req[]>('/security/identity-requests?estado=PENDIENTE').then(setRows).catch(() => setRows([]));
  useEffect(() => { void load(); }, []);
  async function reject(r: Req) {
    const motivo = window.prompt(`Motivo del rechazo de la solicitud de ${r.user.email} (mínimo 10 caracteres):`);
    if (!motivo?.trim()) return;
    setError('');
    try { await api.post(`/security/identity-requests/${r.id}/reject`, { motivo }); setMessage('Solicitud rechazada.'); await load(); onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo rechazar'); }
  }
  if (!rows.length && !message) return null;
  return <div className="card">
    <h2>Solicitudes de identidad pendientes</h2>
    <p className="subtitle">No tienen efecto hasta que un administrador distinto del solicitante y de la persona las resuelva comparando el documento.</p>
    {error && <p className="error">{error}</p>}{message && <p className="success">{message}</p>}
    {rows.length > 0 && <table><thead><tr><th>Cuenta</th><th>Tipo</th><th>RUN</th><th>Coincidencias</th><th>Solicitado por</th><th></th></tr></thead><tbody>
      {rows.map((r) => <tr key={r.id}>
        <td>{r.user.email}</td><td>{r.tipo === 'CORRECCION' ? 'Corrección de RUN' : 'Declaración (DECLARADO)'}</td>
        <td>{r.rutAnterior ? `${r.rutAnterior} → ` : ''}<strong>{r.rutPropuesto}</strong><div className="subtitle">{r.motivo}</div></td>
        <td>{r.coincidencias?.map((c) => c.ref).join(', ') || '—'}</td>
        <td>{r.solicitadoPor}<div className="subtitle">{new Date(r.solicitadoEn).toLocaleString('es-CL')}</div></td>
        <td>{canManage && <div className="row-actions"><button type="button" onClick={() => setDialog({ kind: 'approve', requestId: r.id, rutPropuesto: r.rutPropuesto, user: { id: r.userId, email: r.user.email, personRut: r.user.personRut } })}>Verificar y aprobar</button><button type="button" className="secondary" onClick={() => reject(r)}>Rechazar</button></div>}</td>
      </tr>)}
    </tbody></table>}
    {dialog && <IdentityDialog mode={dialog} onClose={() => setDialog(null)} onDone={async (m) => { setDialog(null); setMessage(m); await load(); onChanged(); }} />}
  </div>;
}
