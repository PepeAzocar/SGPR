import { useEffect, useState } from 'react';
import { api } from '../api/client';

type MyIdentity = { email: string; registrada: boolean; rut: string | null; origen: 'CUENTA' | 'FICHA' | null };

/**
 * IDN-01 — «Mi identidad»: quien administra Seguridad necesita una identidad individual (RUN). Una cuenta sin RUN
 * (p. ej. el administrador inicial) la registra aquí UNA sola vez; no otorga privilegios, queda auditada y el RUN no
 * puede pertenecer a otra cuenta. Con identidad registrada el panel solo la informa.
 */
export function MyIdentityPanel() {
  const [me, setMe] = useState<MyIdentity | null>(null);
  const [rut, setRut] = useState('');
  const [declared, setDeclared] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api.get<MyIdentity>('/security/me/identity').then(setMe).catch(() => setMe(null));
  useEffect(() => { void load(); }, []);
  if (!me) return null;
  if (me.registrada) return <p className="subtitle">Mi identidad: RUN {me.rut} ({me.origen === 'FICHA' ? 'de su ficha de colaborador' : 'registrado en la cuenta'}).</p>;
  async function submit() {
    setBusy(true); setError('');
    // Tras registrar se recarga la pantalla: la lista de usuarios y los avisos de identidad se actualizan.
    try { await api.post('/security/me/identity', { personRut: rut.trim(), declaracion: declared }); window.location.reload(); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo registrar'); }
    finally { setBusy(false); }
  }
  return <div className="card" style={{ borderLeft: '4px solid #d97706' }}>
    <h2>Mi identidad: regularización requerida</h2>
    <p>Su cuenta <strong>{me.email}</strong> no tiene RUN registrado. Sin identidad individual no puede crear cuentas, asignar roles o permisos, desbloquear ni restablecer el segundo factor: la segregación de funciones no podría reconocer sus otras cuentas. Puede seguir consultando y usando el resto del sistema.</p>
    <p className="subtitle">El registro se hace <strong>una sola vez</strong>, no otorga privilegios, queda en la bitácora de seguridad y el RUN no se puede cambiar después. Si el RUN ya pertenece a otra cuenta suya, pida a otro administrador que lo vincule.</p>
    {error && <div className="error">{error}</div>}
    <div className="row-actions" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
      <label>RUN de su persona<br /><input value={rut} onChange={(e) => setRut(e.target.value)} placeholder="12345678-K" maxLength={14} /></label>
      <label style={{ maxWidth: 520 }}><input type="checkbox" checked={declared} onChange={(e) => setDeclared(e.target.checked)} /> Declaro que este RUN corresponde a mi persona, titular de esta cuenta.</label>
      <button type="button" disabled={busy || !declared || rut.trim().length < 3} onClick={submit}>{busy ? 'Registrando…' : 'Registrar mi identidad'}</button>
    </div>
  </div>;
}
