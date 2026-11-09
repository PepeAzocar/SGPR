import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import './portal.css';
import { errorText, portalApi, setAssistSession, setUnauthorizedHandler } from './portalApi';
import { PortalHomePage } from './pages/PortalHomePage';
import { MyVacationsPage } from './pages/MyVacationsPage';
import { MyCompensatoryPage } from './pages/MyCompensatoryPage';
import { MyCertificatesPage } from './pages/MyCertificatesPage';
import { MyRequestsPage } from './pages/MyRequestsPage';
import { TeamPage } from './pages/TeamPage';
import { ProfilePage } from './pages/ProfilePage';
import { NotificationsPage } from './pages/NotificationsPage';
import { MyDocumentsPage } from './pages/MyDocumentsPage';
import { MyPrivacyPage } from './pages/MyPrivacyPage';
import { MyContractPage, MyMedicalLeavesPage, MyPayslipsPage, MyPersonalDataPage } from './pages/MyRecordsPages';
import { PortalModeCtx, usePortalMode, type AssistInfo } from './portalMode';

interface SessionInfo { email: string; mfaEnabled: boolean; mfaPending: boolean; passwordRecovery: boolean; mfa: boolean; emailNotifications: boolean }
interface Ctx { session: SessionInfo | null; reload: () => Promise<void>; logout: () => Promise<void> }
export const PortalCtx = createContext<Ctx>({ session: null, reload: async () => undefined, logout: async () => undefined });
export const usePortal = () => useContext(PortalCtx);

export function PortalApp() {
  // El Portal Público nunca opera en modo asistencia (aunque la pestaña venga de una asistencia).
  setAssistSession(null);
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    try { setSession(await portalApi.get<SessionInfo>('/portal/auth/session')); }
    catch { setSession(null); }
    finally { setLoading(false); }
  }, []);
  const logout = useCallback(async () => {
    try { await portalApi.post('/portal/auth/logout'); } catch { /* sesión ya cerrada */ }
    setSession(null);
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => { setUnauthorizedHandler(() => setSession(null)); return () => setUnauthorizedHandler(null); }, []);

  if (loading) return <div className="pp pp-center"><p className="pp-muted">Cargando…</p></div>;
  return (
    <PortalCtx.Provider value={{ session, reload, logout }}>
      <Routes>
        <Route path="ingresar" element={session && !session.mfaPending ? <Navigate to="/colaborador" replace /> : <LoginPage />} />
        <Route path="recuperar" element={<RecoverPage />} />
        <Route path="restablecer" element={<ResetPage />} />
        <Route path="*" element={!session ? <Navigate to="/colaborador/ingresar" replace /> : session.mfaPending ? <Navigate to="/colaborador/ingresar" replace /> : <PortalModeCtx.Provider value={{ base: '/colaborador', readOnly: false, assist: null }}><PortalShell /></PortalModeCtx.Provider>} />
      </Routes>
    </PortalCtx.Provider>
  );
}

// Rutas relativas a la base del modo (Portal Público: /colaborador; Portal Local en asistencia: /portal/asistencia).
// personal: secciones propias de la cuenta del colaborador que no se muestran en asistencia.
const NAV = [
  { to: '', label: 'Inicio', end: true, icon: '⌂' },
  { to: '/datos', label: 'Mis datos personales', icon: '☺' },
  { to: '/contrato', label: 'Mi contrato', icon: '§' },
  { to: '/vacaciones', label: 'Mis vacaciones', icon: '☀' },
  { to: '/descansos', label: 'Mis descansos compensatorios', icon: '◷' },
  { to: '/solicitudes', label: 'Mis solicitudes', icon: '✎' },
  { to: '/liquidaciones', label: 'Mis liquidaciones', icon: '$' },
  { to: '/licencias', label: 'Mis licencias médicas', icon: '✚' },
  { to: '/certificados', label: 'Mis certificados', icon: '✓' },
  { to: '/documentos', label: 'Mis documentos', icon: '▤' },
  { to: '/notificaciones', label: 'Mis notificaciones', icon: '✉', personal: true },
  { to: '/perfil', label: 'Mi perfil y seguridad', icon: '⚙', personal: true },
  { to: '/privacidad', label: 'Privacidad / Mis Datos', icon: '◈' },
];

/** Banda visible del modo asistencia: operador, colaborador atendido, motivo y vencimiento. */
function AssistBanner({ a, onEnd }: { a: AssistInfo; onEnd?: () => void }) {
  return (
    <div className="pp-assist" role="status" aria-live="polite">
      <strong>MODO ASISTENCIA · SOLO LECTURA</strong>
      <span>Atendiendo a <b>{a.employeeName}</b>{a.rut ? ` (${a.rut})` : ''} · operador {a.operator}</span>
      <span className="pp-assist-reason">Motivo: {a.reason} · vence {new Date(a.expiresAt).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })}</span>
      {onEnd && <button className="pp-btn pp-btn-sm" onClick={onEnd}>Terminar asistencia</button>}
    </div>
  );
}

/** Interfaz del portal compartida por el Portal Público y el Portal Local (modo asistencia). */
export function PortalShell({ onEndAssist }: { onEndAssist?: () => void } = {}) {
  const { session, logout } = usePortal();
  const { base, assist } = usePortalMode();
  const [open, setOpen] = useState(false);
  const [isManager, setIsManager] = useState(false);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  useEffect(() => { portalApi.get<{ isManager: boolean }>('/portal/home').then((h) => setIsManager(h.isManager)).catch(() => undefined); }, []);
  const items = NAV.filter((n) => !(assist && n.personal));
  const nav = (isManager && !assist ? [...items.slice(0, 6), { to: '/equipo', label: 'Solicitudes de mi equipo', icon: '☷' }, ...items.slice(6)] : items).map((n) => ({ ...n, to: `${base}${n.to}` }));
  return (
    <div className={`pp pp-shell${assist ? ' pp-assist-mode' : ''}`}>
      {assist && <AssistBanner a={assist} onEnd={onEndAssist} />}
      <header className="pp-top">
        <button className="pp-burger" aria-label="Abrir menú" onClick={() => setOpen((o) => !o)}>☰</button>
        <Link to={base} className="pp-brand"><span className="pp-logo">G</span><span>Portal del Colaborador</span></Link>
        <div className="pp-top-right">{assist ? <span className="pp-user">Vista del colaborador: {assist.employeeName}</span> : <><span className="pp-user">{session?.email}</span><button className="pp-btn pp-btn-ghost" onClick={() => void logout()}>Cerrar sesión</button></>}</div>
      </header>
      <div className="pp-body">
        <nav className={`pp-nav ${open ? 'open' : ''}`} aria-label="Secciones del portal">
          {nav.map((n) => <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => `pp-nav-link ${isActive ? 'active' : ''}`}><span className="pp-nav-ico" aria-hidden>{n.icon}</span>{n.label}</NavLink>)}
        </nav>
        <main className="pp-main">
          <Routes>
            <Route index element={<PortalHomePage />} />
            <Route path="datos" element={<MyPersonalDataPage />} />
            <Route path="privacidad" element={<MyPrivacyPage />} />
            <Route path="contrato" element={<MyContractPage />} />
            <Route path="liquidaciones" element={<MyPayslipsPage />} />
            <Route path="licencias" element={<MyMedicalLeavesPage />} />
            <Route path="vacaciones" element={<MyVacationsPage />} />
            <Route path="descansos" element={<MyCompensatoryPage />} />
            <Route path="solicitudes" element={<MyRequestsPage />} />
            <Route path="certificados" element={<MyCertificatesPage />} />
            <Route path="documentos" element={<MyDocumentsPage />} />
            {!assist && <Route path="equipo" element={<TeamPage />} />}
            {!assist && <Route path="notificaciones" element={<NotificationsPage />} />}
            {!assist && <Route path="perfil" element={<ProfilePage />} />}
            <Route path="*" element={<Navigate to={base} replace />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

function AuthCard({ title, children, subtitle }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <div className="pp pp-auth">
      <div className="pp-auth-card">
        <div className="pp-auth-brand"><span className="pp-logo lg">G</span><div><strong>GPR</strong><span>Portal del Colaborador</span></div></div>
        <h1>{title}</h1>
        {subtitle && <p className="pp-muted">{subtitle}</p>}
        {children}
      </div>
      <p className="pp-auth-foot">Acceso exclusivo para colaboradores. Tus datos se tratan conforme a la Ley 19.628 sobre protección de la vida privada.</p>
    </div>
  );
}

function LoginPage() {
  const { session, reload } = usePortal();
  const nav = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [caps, setCaps] = useState<{ passwordRecovery: boolean } | null>(null);
  useEffect(() => { portalApi.get<{ passwordRecovery: boolean }>('/portal/auth/capabilities').then(setCaps).catch(() => setCaps({ passwordRecovery: false })); }, []);
  const mfaStep = !!session?.mfaPending;

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(''); setBusy(true);
    try {
      if (mfaStep) await portalApi.post('/portal/auth/mfa', { code });
      else await portalApi.post('/portal/auth/login', { email, password });
      await reload();
      nav('/colaborador', { replace: true });
    } catch (err) { setError(errorText(err)); if (mfaStep) await reload(); }
    finally { setBusy(false); setPassword(''); }
  }

  if (mfaStep) return (
    <AuthCard title="Verificación en dos pasos" subtitle="Ingresa el código de 6 dígitos de tu aplicación autenticadora.">
      <form onSubmit={submit} className="pp-form">
        <label>Código<input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></label>
        {error && <div className="pp-alert error" role="alert">{error}</div>}
        <button className="pp-btn pp-btn-primary" disabled={busy}>{busy ? 'Verificando…' : 'Verificar'}</button>
        <button type="button" className="pp-btn pp-btn-ghost" onClick={async () => { await portalApi.post('/portal/auth/logout').catch(() => undefined); await reload(); }}>Volver</button>
      </form>
    </AuthCard>
  );
  return (
    <AuthCard title="Ingresa a tu portal" subtitle="Consulta tus vacaciones, descansos, certificados y documentos laborales.">
      <form onSubmit={submit} className="pp-form">
        <label>Correo electrónico<input type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label>Contraseña<input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {error && <div className="pp-alert error" role="alert">{error}</div>}
        <button className="pp-btn pp-btn-primary" disabled={busy}>{busy ? 'Ingresando…' : 'Ingresar'}</button>
      </form>
      {caps?.passwordRecovery
        ? <p className="pp-auth-link"><Link to="/colaborador/recuperar">¿Olvidaste tu contraseña?</Link></p>
        : caps && <p className="pp-muted pp-small">¿Olvidaste tu contraseña? La recuperación por correo aún no está habilitada en este servidor: solicita a Recursos Humanos el restablecimiento.</p>}
    </AuthCard>
  );
}

function RecoverPage() {
  const [email, setEmail] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault(); setError(''); setBusy(true);
    try { setMsg((await portalApi.post<{ message: string }>('/portal/auth/recover', { email })).message); }
    catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  }
  return (
    <AuthCard title="Recupera tu acceso" subtitle="Te enviaremos un enlace para crear una nueva contraseña.">
      {msg ? <div className="pp-alert ok" role="status">{msg}</div> : (
        <form onSubmit={submit} className="pp-form">
          <label>Correo electrónico<input type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          {error && <div className="pp-alert error" role="alert">{error}</div>}
          <button className="pp-btn pp-btn-primary" disabled={busy}>{busy ? 'Enviando…' : 'Enviar enlace'}</button>
        </form>
      )}
      <p className="pp-auth-link"><Link to="/colaborador/ingresar">Volver al inicio de sesión</Link></p>
    </AuthCard>
  );
}

function ResetPage() {
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // El token se quita de la barra de direcciones y del historial apenas se lee.
  useEffect(() => { if (window.location.hash) window.history.replaceState(null, '', window.location.pathname); }, []);
  async function submit(e: FormEvent) {
    e.preventDefault(); setError('');
    if (password !== confirm) { setError('Las contraseñas no coinciden'); return; }
    setBusy(true);
    try { setMsg((await portalApi.post<{ message: string }>('/portal/auth/reset', { token, password })).message); }
    catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  }
  if (!token && !msg) return <AuthCard title="Enlace no válido" subtitle="El enlace está incompleto. Solicita uno nuevo."><p className="pp-auth-link"><Link to="/colaborador/recuperar">Solicitar un enlace nuevo</Link></p></AuthCard>;
  return (
    <AuthCard title="Crea tu nueva contraseña" subtitle="Mínimo 12 caracteres, con mayúscula, minúscula, número y símbolo.">
      {msg ? <><div className="pp-alert ok" role="status">{msg}</div><p className="pp-auth-link"><Link to="/colaborador/ingresar">Ir al inicio de sesión</Link></p></> : (
        <form onSubmit={submit} className="pp-form">
          <label>Nueva contraseña<input type="password" autoComplete="new-password" required minLength={12} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          <label>Repite la contraseña<input type="password" autoComplete="new-password" required minLength={12} value={confirm} onChange={(e) => setConfirm(e.target.value)} /></label>
          {error && <div className="pp-alert error" role="alert">{error}</div>}
          <button className="pp-btn pp-btn-primary" disabled={busy}>{busy ? 'Guardando…' : 'Guardar contraseña'}</button>
        </form>
      )}
    </AuthCard>
  );
}

/** Verificación pública de certificados: muestra solo autenticidad y estado (sin datos sensibles). */
export function VerifyCertificatePage({ code }: { code: string }) {
  const [r, setR] = useState<null | { found: boolean; valid?: boolean; status?: string; number?: string; type?: string; issuedAt?: string; issuer?: string; holderInitials?: string; sha256?: string; shaMatches?: boolean | null; message: string }>(null);
  const [sha, setSha] = useState('');
  const [error, setError] = useState('');
  const check = useCallback(async (s?: string) => {
    setError('');
    try { setR(await portalApi.get(`/public/certificates/${encodeURIComponent(code)}${s ? `?sha256=${s}` : ''}`)); }
    catch (e) { setError(errorText(e)); }
  }, [code]);
  useEffect(() => { void check(); }, [check]);
  return (
    <AuthCard title="Verificación de certificado" subtitle={`Código ${code}`}>
      {error && <div className="pp-alert error">{error}</div>}
      {r && (!r.found ? <div className="pp-alert error">{r.message}</div> : (
        <>
          <div className={`pp-alert ${r.valid ? 'ok' : 'error'}`}>{r.message}</div>
          <dl className="pp-dl">
            <dt>Certificado</dt><dd>{r.number} · {r.type}</dd>
            <dt>Emisor</dt><dd>{r.issuer}</dd>
            <dt>Titular</dt><dd>{r.holderInitials}</dd>
            <dt>Emitido</dt><dd>{r.issuedAt ? new Date(r.issuedAt).toLocaleString('es-CL') : '—'}</dd>
            <dt>SHA-256</dt><dd className="pp-mono">{r.sha256}</dd>
          </dl>
          <form className="pp-form" onSubmit={(e) => { e.preventDefault(); void check(sha.trim()); }}>
            <label>Compara la huella SHA-256 de tu archivo (opcional)<input className="pp-mono" value={sha} onChange={(e) => setSha(e.target.value)} placeholder="64 caracteres hexadecimales" pattern="[0-9a-fA-F]{64}" /></label>
            <button className="pp-btn">Comparar</button>
          </form>
          {r.shaMatches !== null && r.shaMatches !== undefined && <div className={`pp-alert ${r.shaMatches ? 'ok' : 'error'}`}>{r.shaMatches ? 'La huella coincide: el archivo no fue alterado.' : 'La huella NO coincide: el archivo fue modificado o no corresponde a este certificado.'}</div>}
        </>
      ))}
    </AuthCard>
  );
}
