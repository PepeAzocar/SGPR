import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth, type AuthUser } from '../auth/AuthContext';
import { landingPath } from '../auth/landing';
import { ApiError } from '../api/client';

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('admin@gpr.local');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await login(email, password);
      const stored = localStorage.getItem('gpr_user');
      navigate(landingPath(stored ? (JSON.parse(stored) as AuthUser) : null));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo iniciar sesión');
    } finally {
      setLoading(false);
    }
  }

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
              <h2>Iniciar sesión</h2>
              <p className="subtitle">Ingresa con tu correo corporativo</p>
            </div>
          </div>
          <label>
            Correo
            <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" required autoComplete="username" />
          </label>
          <label>
            Contraseña
            <input value={password} onChange={(e) => setPassword(e.target.value)} type="password" required autoComplete="current-password" />
          </label>
          {error && <p className="error">{error}</p>}
          <button type="submit" disabled={loading}>
            {loading ? 'Ingresando...' : 'Ingresar'}
          </button>
        </form>
        <p className="login-footer">GPR · Sistema de Gestión de Personas y Remuneraciones</p>
      </section>
    </div>
  );
}
