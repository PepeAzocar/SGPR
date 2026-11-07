import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth, type AuthUser } from '../auth/AuthContext';
import { landingPath } from '../auth/landing';
import { api, ApiError } from '../api/client';

type Step = { kind: 'password' } | { kind: 'verify'; mfaToken: string } | { kind: 'enroll'; mfaToken: string; secret?: string; uri?: string };

/** Ingreso administrativo. SEG-CIERRE: operadores con verificación en dos pasos (aplicación autenticadora). */
export function LoginPage() {
  const { login, completeMfa } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('admin@gpr.local');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<Step>({ kind: 'password' });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const go = () => {
    const stored = localStorage.getItem('gpr_user');
    navigate(landingPath(stored ? (JSON.parse(stored) as AuthUser) : null));
  };
  const fail = (err: unknown) => setError(err instanceof ApiError ? err.message : 'No se pudo iniciar sesión');

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (step.kind === 'password') {
        const r = await login(email, password);
        setPassword('');
        if (r.done) return go();
        if (r.kind === 'verify') setStep({ kind: 'verify', mfaToken: r.mfaToken });
        else {
          const k = await api.post<{ secret: string; otpauthUri: string }>('/auth/mfa/enroll/start', { mfaToken: r.mfaToken });
          setStep({ kind: 'enroll', mfaToken: r.mfaToken, secret: k.secret, uri: k.otpauthUri });
        }
      } else {
        await completeMfa(step.kind === 'verify' ? 'verify' : 'enroll/confirm', step.mfaToken, code.trim());
        go();
      }
    } catch (err) {
      fail(err);
      if (err instanceof ApiError && /expir|vuelva a ingresar/i.test(err.message)) { setStep({ kind: 'password' }); setCode(''); }
    } finally {
      setLoading(false);
    }
  }

  const grouped = step.kind === 'enroll' && step.secret ? step.secret.match(/.{1,4}/g)?.join(' ') : '';

  return (
    <div className="login-page">
      <section className="login-brand">
        <div className="login-brand-mark">GPR</div>
        <h1>Sistema de Gestión de Personas y Remuneraciones</h1>
        <p>Personas, contratos, solicitudes y nómina en un solo lugar.</p>
        <ul>
          <li>Gestión de Personas</li>
          <li>Nómina y liquidaciones</li>
          <li>Portal del Colaborador</li>
        </ul>
      </section>
      <section className="login-panel">
        <form className="login-card" onSubmit={handleSubmit}>
          <div className="login-card-head">
            <span className="login-card-mark">GPR</span>
            <div>
              <h2>{step.kind === 'password' ? 'Iniciar sesión' : step.kind === 'verify' ? 'Verificación en dos pasos' : 'Active la verificación en dos pasos'}</h2>
              <p className="subtitle">{step.kind === 'password' ? 'Ingresa con tu correo corporativo' : step.kind === 'verify' ? 'Ingrese el código de 6 dígitos de su aplicación autenticadora' : 'Obligatoria para operadores administrativos'}</p>
            </div>
          </div>
          {step.kind === 'password' && (
            <>
              <label>
                Correo
                <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" required autoComplete="username" />
              </label>
              <label>
                Contraseña
                <input value={password} onChange={(e) => setPassword(e.target.value)} type="password" required autoComplete="current-password" />
              </label>
            </>
          )}
          {step.kind === 'enroll' && (
            <div>
              <p className="subtitle">1. Abra una aplicación autenticadora gratuita (Google Authenticator, Microsoft Authenticator, FreeOTP u otra) y agregue una cuenta con esta clave:</p>
              <p><code style={{ fontSize: '1.05rem', wordBreak: 'break-all' }}>{grouped}</code></p>
              <p className="subtitle" style={{ wordBreak: 'break-all' }}>Tipo: basada en tiempo · Cuenta: {email} · Emisor: GPR Administración</p>
              <p className="subtitle">2. Ingrese el código de 6 dígitos que muestra la aplicación.</p>
            </div>
          )}
          {step.kind !== 'password' && (
            <label>
              Código
              <input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" required pattern="\d{6}" autoFocus />
            </label>
          )}
          {error && <p className="error">{error}</p>}
          <button type="submit" disabled={loading || (step.kind !== 'password' && code.length !== 6)}>
            {loading ? 'Verificando...' : step.kind === 'password' ? 'Ingresar' : step.kind === 'verify' ? 'Verificar' : 'Activar y entrar'}
          </button>
          {step.kind !== 'password' && (
            <button type="button" className="secondary" onClick={() => { setStep({ kind: 'password' }); setCode(''); setError(null); }}>Volver</button>
          )}
          <p className="subtitle" style={{ marginTop: 8 }}>Tras 5 intentos fallidos la cuenta se bloquea 15 minutos. Si perdió su teléfono, solicite a otro administrador restablecer su segundo factor.</p>
        </form>
        <p className="login-footer">GPR · Sistema de Gestión de Personas y Remuneraciones</p>
      </section>
    </div>
  );
}
