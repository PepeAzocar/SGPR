import { useState } from 'react';
import type { FormEvent } from 'react';
import { Alert, Card, PageHead, useAsync } from '../components';
import { usePortal } from '../PortalApp';
import { errorText, fmtDateTime, portalApi } from '../portalApi';

export function ProfilePage() {
  const { session, reload } = usePortal();
  return (
    <>
      <PageHead title="Mi perfil y seguridad" subtitle={session?.email} />
      <div className="pp-grid2">
        <PasswordCard />
        <MfaCard enabled={!!session?.mfaEnabled} available={!!session?.mfa} onChange={reload} />
        <SessionsCard />
      </div>
    </>
  );
}

function PasswordCard() {
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [conf, setConf] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault(); setMsg(''); setErr('');
    if (next !== conf) { setErr('Las contraseñas nuevas no coinciden'); return; }
    try { setMsg((await portalApi.post<{ message: string }>('/portal/auth/password', { currentPassword: cur, newPassword: next })).message); setCur(''); setNext(''); setConf(''); }
    catch (e2) { setErr(errorText(e2)); }
  }
  return (
    <Card title="Cambiar contraseña">
      <form className="pp-form" onSubmit={submit}>
        <label>Contraseña actual<input type="password" autoComplete="current-password" required value={cur} onChange={(e) => setCur(e.target.value)} /></label>
        <label>Nueva contraseña<input type="password" autoComplete="new-password" required minLength={12} value={next} onChange={(e) => setNext(e.target.value)} /></label>
        <label>Repite la nueva contraseña<input type="password" autoComplete="new-password" required minLength={12} value={conf} onChange={(e) => setConf(e.target.value)} /></label>
        <p className="pp-small pp-muted">Mínimo 12 caracteres, con mayúscula, minúscula, número y símbolo. Al cambiarla se cierran tus otras sesiones.</p>
        {msg && <Alert kind="ok">{msg}</Alert>}{err && <Alert kind="error">{err}</Alert>}
        <button className="pp-btn pp-btn-primary">Cambiar contraseña</button>
      </form>
    </Card>
  );
}

function MfaCard({ enabled, available, onChange }: { enabled: boolean; available: boolean; onChange: () => Promise<void> }) {
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [code, setCode] = useState('');
  const [pwd, setPwd] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const run = async (fn: () => Promise<unknown>, ok: string) => { setErr(''); setMsg(''); try { await fn(); setMsg(ok); setCode(''); setPwd(''); setSetup(null); await onChange(); } catch (e) { setErr(errorText(e)); } };
  if (!available) return <Card title="Verificación en dos pasos"><p className="pp-muted">La verificación en dos pasos no está disponible en este servidor.</p></Card>;
  return (
    <Card title="Verificación en dos pasos">
      <p className="pp-small">Agrega una segunda protección: además de tu contraseña, se te pedirá un código de una aplicación autenticadora (Google Authenticator, Microsoft Authenticator u otra compatible).</p>
      {enabled ? (
        <form className="pp-form" onSubmit={(e) => { e.preventDefault(); void run(() => portalApi.post('/portal/auth/mfa/disable', { password: pwd, code }), 'Verificación en dos pasos desactivada.'); }}>
          <Alert kind="ok">Activa en tu cuenta.</Alert>
          <label>Contraseña<input type="password" required value={pwd} onChange={(e) => setPwd(e.target.value)} /></label>
          <label>Código actual<input inputMode="numeric" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></label>
          <button className="pp-btn pp-btn-danger">Desactivar</button>
        </form>
      ) : setup ? (
        <form className="pp-form" onSubmit={(e) => { e.preventDefault(); void run(() => portalApi.post('/portal/auth/mfa/enable', { code }), 'Verificación en dos pasos activada.'); }}>
          <p className="pp-small">1. En tu aplicación autenticadora, agrega una cuenta con esta clave (ingreso manual, tipo «basada en tiempo»):</p>
          <div className="pp-secret pp-mono">{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</div>
          <p className="pp-small">2. Escribe el código de 6 dígitos que muestra la aplicación:</p>
          <label>Código<input inputMode="numeric" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></label>
          <button className="pp-btn pp-btn-primary">Activar</button>
        </form>
      ) : <button className="pp-btn pp-btn-primary" onClick={() => portalApi.post<{ secret: string; otpauthUri: string }>('/portal/auth/mfa/setup').then(setSetup).catch((e) => setErr(errorText(e)))}>Configurar</button>}
      {msg && <Alert kind="ok">{msg}</Alert>}{err && <Alert kind="error">{err}</Alert>}
    </Card>
  );
}

function SessionsCard() {
  const { data, reload } = useAsync(() => portalApi.get<Array<{ id: string; createdAt: string; lastSeenAt: string; ip: string | null; userAgent: string | null; current: boolean }>>('/portal/auth/sessions'));
  const [err, setErr] = useState('');
  return (
    <Card title="Sesiones activas" className="pp-span2">
      <ul className="pp-list">{data?.map((s) => <li key={s.id}><div><strong>{s.current ? 'Esta sesión' : 'Otra sesión'}</strong><div className="pp-small pp-muted">Inicio {fmtDateTime(s.createdAt)} · última actividad {fmtDateTime(s.lastSeenAt)} · IP {s.ip ?? '—'}</div><div className="pp-tiny pp-muted">{s.userAgent}</div></div>{!s.current && <button className="pp-btn pp-btn-sm pp-btn-danger" onClick={() => portalApi.post(`/portal/auth/sessions/${s.id}/revoke`).then(reload).catch((e) => setErr(errorText(e)))}>Cerrar</button>}</li>)}</ul>
      {err && <Alert kind="error">{err}</Alert>}
      <p className="pp-small pp-muted">Las sesiones se cierran solas tras {`30`} minutos sin actividad.</p>
    </Card>
  );
}
