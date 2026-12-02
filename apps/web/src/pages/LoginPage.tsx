import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth, type AuthUser } from '../auth/AuthContext';
import { landingPath } from '../auth/landing';
import { api, ApiError } from '../api/client';

type Step = { kind: 'password' } | { kind: 'verify'; mfaToken: string } | { kind: 'enroll'; mfaToken: string; secret?: string; uri?: string } | { kind: 'codes'; codes: string[] } | { kind: 'warning'; remaining: number };

/** Ingreso administrativo. SEG-CIERRE: operadores con verificación en dos pasos (aplicación autenticadora). */
export function LoginPage() {
  const { login, completeMfa } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('admin@gpr.local');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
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
      } else if (step.kind === 'codes' || step.kind === 'warning') {
        go();
      } else {
        const extra = await completeMfa(step.kind === 'verify' ? 'verify' : 'enroll/confirm', step.mfaToken, code.trim(), useRecovery ? code.trim() : undefined);
        setCode('');
        if (extra.recoveryCodes?.length) return setStep({ kind: 'codes', codes: extra.recoveryCodes });
        if (extra.recoveryCodesRemaining !== undefined && extra.recoveryCodesRemaining <= 3) return setStep({ kind: 'warning', remaining: extra.recoveryCodesRemaining });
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
              <h2>{step.kind === 'password' ? 'Iniciar sesión' : step.kind === 'verify' ? 'Verificación en dos pasos' : step.kind === 'codes' ? 'Códigos de recuperación' : step.kind === 'warning' ? 'Quedan pocos códigos' : 'Active la verificación en dos pasos'}</h2>
              <p className="subtitle">{step.kind === 'password' ? 'Ingresa con tu correo corporativo' : step.kind === 'verify' ? (useRecovery ? 'Ingrese uno de sus códigos de recuperación (un solo uso)' : 'Ingrese el código de 6 dígitos de su aplicación autenticadora') : step.kind === 'codes' ? 'Guárdelos ahora: no se volverán a mostrar' : step.kind === 'warning' ? 'Regenere sus códigos de recuperación' : 'Obligatoria para operadores administrativos'}</p>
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
          {step.kind === 'codes' && (
            <div>
              <p className="subtitle">Cada código sirve UNA vez si pierde el acceso a su aplicación autenticadora. Guárdelos fuera del computador (papel en lugar seguro o gestor de contraseñas). Se almacenan cifrados de forma irreversible: nadie podrá volver a verlos.</p>
              <ol style={{ columns: 2, fontFamily: 'monospace', fontSize: '1.05rem' }}>{step.codes.map((c) => <li key={c}>{c}</li>)}</ol>
            </div>
          )}
          {step.kind === 'warning' && <p className="error">Le quedan {step.remaining} código(s) de recuperación. Regénerelos en Seguridad → Usuarios → «Regenerar mis códigos».</p>}
          {(step.kind === 'verify' || step.kind === 'enroll') && (
            <label>
              {useRecovery ? 'Código de recuperación' : 'Código'}
              {useRecovery
                ? <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase().slice(0, 11))} required autoFocus placeholder="XXXXX-XXXXX" />
                : <input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" required pattern="\d{6}" autoFocus />}
            </label>
          )}
          {step.kind === 'verify' && (
            <button type="button" className="secondary" onClick={() => { setUseRecovery((v) => !v); setCode(''); setError(null); }}>{useRecovery ? 'Usar la aplicación autenticadora' : 'No tengo mi teléfono: usar un código de recuperación'}</button>
          )}
          {error && <p className="error">{error}</p>}
          <button type="submit" disabled={loading || ((step.kind === 'verify' || step.kind === 'enroll') && (useRecovery ? code.replace(/[^A-Z0-9]/g, '').length !== 10 : code.length !== 6))}>
            {loading ? 'Verificando...' : step.kind === 'password' ? 'Ingresar' : step.kind === 'verify' ? 'Verificar' : step.kind === 'codes' ? 'Ya los guardé: continuar' : step.kind === 'warning' ? 'Continuar' : 'Activar y entrar'}
          </button>
          {(step.kind === 'verify' || step.kind === 'enroll') && (
            <button type="button" className="secondary" onClick={() => { setStep({ kind: 'password' }); setCode(''); setUseRecovery(false); setError(null); }}>Volver</button>
          )}
          <p className="subtitle" style={{ marginTop: 8 }}>Tras 5 intentos fallidos la cuenta se bloquea 15 minutos (y una dirección con muchos fallos, temporalmente). Si perdió su teléfono, use un código de recuperación o solicite a otro administrador restablecer su segundo factor.</p>
        </form>
        {/* DOC-01: verificador documental público (no requiere sesión; solo antecedentes no confidenciales). */}
        <p className="subtitle" style={{ textAlign: 'center', marginTop: 12 }}><Link to="/verificar-documento">Verificar documento</Link></p>
        <p className="login-footer">GPR · Sistema de Gestión de Personas y Remuneraciones</p>
      </section>
    </div>
  );
}
