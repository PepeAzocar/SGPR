import { createContext, useContext, useState, type ReactNode } from 'react';
import { api } from '../api/client';

export interface AuthUser {
  id: string;
  email: string;
  role: 'ADMIN' | 'RRHH' | 'EMPLOYEE';
  employeeId?: string | null;
  accessRoles?: string[];
  permissions?: string[];
}

interface LoginResponse {
  accessToken: string;
  user: AuthUser;
}
/** SEG-CIERRE: el primer factor puede exigir verificar o enrolar el segundo factor. */
export type LoginStep = { done: true } | { done: false; kind: 'verify' | 'enroll'; mfaToken: string };
type LoginResult = LoginResponse | { mfaRequired?: boolean; mfaEnrollmentRequired?: boolean; mfaToken: string };

interface AuthContextValue {
  user: AuthUser | null;
  login: (email: string, password: string) => Promise<LoginStep>;
  completeMfa: (path: 'verify' | 'enroll/confirm', mfaToken: string, code: string) => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function readStoredUser(): AuthUser | null {
  const raw = localStorage.getItem('gpr_user');
  return raw ? (JSON.parse(raw) as AuthUser) : null;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(readStoredUser);

  function store(res: LoginResponse) {
    localStorage.setItem('gpr_token', res.accessToken);
    localStorage.setItem('gpr_user', JSON.stringify(res.user));
    setUser(res.user);
  }

  async function login(email: string, password: string): Promise<LoginStep> {
    const res = await api.post<LoginResult>('/auth/login', { email, password });
    if ('accessToken' in res) { store(res); return { done: true }; }
    return { done: false, kind: res.mfaRequired ? 'verify' : 'enroll', mfaToken: res.mfaToken };
  }

  async function completeMfa(path: 'verify' | 'enroll/confirm', mfaToken: string, code: string) {
    store(await api.post<LoginResponse>(`/auth/mfa/${path}`, { mfaToken, code }));
  }

  function logout() {
    localStorage.removeItem('gpr_token');
    localStorage.removeItem('gpr_user');
    setUser(null);
  }

  return <AuthContext.Provider value={{ user, login, completeMfa, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth debe usarse dentro de AuthProvider');
  return ctx;
}
