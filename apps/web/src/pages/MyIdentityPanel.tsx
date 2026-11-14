import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { LevelBadge } from './IdentityAdmin';

type MyIdentity = { email: string; rut: string | null; nivel: 'DECLARADO' | 'VALIDADO' | 'VERIFICADO' | null; verificadoPor: string | null; via: string | null; solicitudPendiente: { tipo: string; rutPropuesto: string } | null; verificada: boolean };

/**
 * IDN-01 — «Mi identidad». Para administrar Seguridad la identidad debe estar VERIFICADA por otro administrador
 * (el dígito verificador no acredita identidad). La persona solo DECLARA su RUN una vez: sin coincidencias queda
 * VALIDADO; si coincide con otra cuenta o ficha queda como solicitud DECLARADA, sin efecto, hasta su verificación.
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
  if (me.verificada) return <p className="subtitle">Mi identidad: RUN {me.rut} <LevelBadge level="VERIFICADO" /> {me.verificadoPor ? `por ${me.verificadoPor}` : ''}.</p>;
  async function submit() {
    setBusy(true); setError('');
    // Tras declarar se recarga la pantalla: la lista de usuarios y los avisos de identidad se actualizan.
    try { await api.post('/security/me/identity', { personRut: rut.trim(), declaracion: declared }); window.location.reload(); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo registrar'); }
    finally { setBusy(false); }
  }
  return <div className="card" style={{ borderLeft: '4px solid #d97706' }}>
    <h2>Mi identidad: verificación requerida</h2>
    <p>Para crear cuentas, asignar roles o permisos, desbloquear o restablecer el segundo factor, su identidad debe estar <strong>VERIFICADA</strong> por otro administrador autorizado, que la compara con su documento. Puede seguir usando el resto del sistema.</p>
    {me.nivel === 'VALIDADO' && <p>RUN registrado: <strong>{me.rut}</strong> <LevelBadge level="VALIDADO" />. Pida a otro administrador que verifique su identidad (Seguridad → Usuarios → «Verificar identidad»).</p>}
    {me.nivel === 'DECLARADO' && <p>Declaró el RUN <strong>{me.solicitudPendiente?.rutPropuesto}</strong> <LevelBadge level="DECLARADO" />: coincide con otra cuenta o ficha, por lo que no tiene efecto hasta que otro administrador verifique su identidad.</p>}
    {!me.nivel && <>
      <p className="subtitle">Declare su RUN una sola vez. No otorga privilegios y queda en la bitácora. Si usted es el administrador inicial y aún no existe otro administrador verificado, la verificación se hace con el procedimiento local excepcional (ver procedimiento IDN-01).</p>
      {error && <div className="error">{error}</div>}
      <div className="row-actions" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
        <label>RUN de su persona<br /><input value={rut} onChange={(e) => setRut(e.target.value)} placeholder="12345678-K" maxLength={14} /></label>
        <label style={{ maxWidth: 520 }}><input type="checkbox" checked={declared} onChange={(e) => setDeclared(e.target.checked)} /> Declaro que este RUN corresponde a mi persona, titular de esta cuenta.</label>
        <button type="button" disabled={busy || !declared || rut.trim().length < 3} onClick={submit}>{busy ? 'Registrando…' : 'Declarar mi RUN'}</button>
      </div>
    </>}
  </div>;
}
