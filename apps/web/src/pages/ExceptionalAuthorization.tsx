import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { Modal } from '../components/Modal';

/**
 * IDN-02 — Autorización excepcional doble. Solo cuando la cadena de verificación impide en forma permanente asignar
 * roles a una persona (p. ej. el administrador inicial) o ampliar un rol que ella posee. Un administrador solicita con
 * motivo; OTRO, independiente del solicitante y ajeno al beneficio, aprueba. Nunca otorga permisos de Seguridad ni el
 * alcance global. Todo queda en la bitácora.
 */
type Role = { id: string; code: string; name: string; isActive: boolean; permissions: string[] };
type Req = { id: string; tipo: string; destino: string; codigos: string[]; motivo: string; estado: string; solicitadoPor: string; solicitadoEn: string };
const excluded = (r: Role) => r.code === 'PAYROLL_GLOBAL_SCOPE' || r.permissions.some((p) => p.startsWith('security.') || p === 'payroll.scope.global');

export function ExceptionalRolesDialog({ user, roles, onClose, onDone }: { user: { id: string; email: string; roles: string[] }; roles: Role[]; onClose: () => void; onDone: (m: string) => void }) {
  const [selected, setSelected] = useState<string[]>([]);
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const options = roles.filter((r) => r.isActive && !excluded(r) && !user.roles.includes(r.code));
  async function submit() {
    setBusy(true); setError('');
    try { await api.post(`/security/users/${user.id}/exceptional-roles`, { roles: selected, motivo }); onDone('Autorización excepcional solicitada: queda pendiente hasta que otro administrador independiente la apruebe.'); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo solicitar'); } finally { setBusy(false); }
  }
  return <Modal title={`Autorización excepcional · ${user.email}`} subtitle="solo si la asignación normal está bloqueada por la cadena de verificación" onClose={onClose}>
    {error && <p className="error">{error}</p>}
    <p>Úsela cuando «Modificar» rechaza la asignación porque esta persona verificó su identidad (o la de quien la verificó a usted). Un <strong>segundo administrador</strong>, que no haya verificado ni sido verificado por usted, debe aprobarla. No incluye roles de Seguridad ni de alcance global.</p>
    <div style={{ maxHeight: 260, overflowY: 'auto' }}>{options.map((r) => <label key={r.id} style={{ display: 'block', margin: '4px 0' }}><input type="checkbox" checked={selected.includes(r.code)} onChange={() => setSelected((v) => v.includes(r.code) ? v.filter((x) => x !== r.code) : [...v, r.code])} /> <strong>{r.name}</strong> <span className="subtitle">({r.code})</span></label>)}</div>
    <label>Motivo<textarea value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Necesidad funcional (mínimo 15 caracteres)" /></label>
    <div className="row-actions" style={{ marginTop: '0.75rem' }}><button type="button" disabled={busy || !selected.length || motivo.trim().length < 15} onClick={submit}>{busy ? 'Enviando…' : 'Solicitar'}</button><button type="button" className="secondary" onClick={onClose}>Cancelar</button></div>
  </Modal>;
}

/** Solicitud de ampliación excepcional de un rol (permisos marcados que la vía normal no pudo guardar). */
export async function requestRolePermissions(roleId: string, permisos: string[]) {
  const motivo = window.prompt(`Autorización excepcional: ${permisos.length} permiso(s) para un rol que posee una persona de su cadena de verificación. Otro administrador independiente debe aprobarla. Motivo (mínimo 15 caracteres):`);
  if (!motivo?.trim()) return null;
  await api.post(`/security/roles/${roleId}/exceptional-permissions`, { permisos, motivo });
  return 'Ampliación excepcional solicitada: queda pendiente de aprobación por otro administrador independiente.';
}

export function ExceptionalRequestsPanel({ canManage, onChanged, refreshKey = 0 }: { canManage: boolean; onChanged?: () => void; refreshKey?: number }) {
  const [rows, setRows] = useState<Req[]>([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const load = () => api.get<Req[]>('/security/exceptional-requests?estado=PENDIENTE').then(setRows).catch(() => setRows([]));
  useEffect(() => { void load(); }, [refreshKey]);
  async function act(r: Req, kind: 'approve' | 'reject') {
    const text = window.prompt(kind === 'approve' ? `Aprobar la autorización excepcional para ${r.destino} (${r.codigos.join(', ')}). Comentario de la verificación de la necesidad (mínimo 10 caracteres):` : `Motivo del rechazo (mínimo 10 caracteres):`);
    if (!text?.trim()) return;
    setError(''); setMessage('');
    try { await api.post(`/security/exceptional-requests/${r.id}/${kind}`, kind === 'approve' ? { comentario: text } : { motivo: text }); setMessage(kind === 'approve' ? 'Autorización aprobada y aplicada.' : 'Autorización rechazada.'); await load(); onChanged?.(); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo resolver'); }
  }
  if (!rows.length && !message && !error) return null;
  return <div className="card">
    <h2>Autorizaciones excepcionales pendientes</h2>
    <p className="subtitle">Requieren un administrador distinto del solicitante, independiente de él por verificación y ajeno al beneficio.</p>
    {error && <p className="error">{error}</p>}{message && <p className="success">{message}</p>}
    {rows.length > 0 && <table><thead><tr><th>Destino</th><th>Tipo</th><th>Solicita</th><th>Motivo</th><th>Solicitado por</th><th></th></tr></thead><tbody>
      {rows.map((r) => <tr key={r.id}><td>{r.destino}</td><td>{r.tipo === 'ROLES_USUARIO' ? 'Roles para la persona' : 'Permisos para el rol'}</td><td>{r.codigos.join(', ')}</td><td>{r.motivo}</td><td>{r.solicitadoPor}<div className="subtitle">{new Date(r.solicitadoEn).toLocaleString('es-CL')}</div></td>
        <td>{canManage && <div className="row-actions"><button type="button" onClick={() => act(r, 'approve')}>Aprobar</button><button type="button" className="secondary" onClick={() => act(r, 'reject')}>Rechazar</button></div>}</td></tr>)}
    </tbody></table>}
  </div>;
}
