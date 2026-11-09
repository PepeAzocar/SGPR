/**
 * DP-02 — Sesión administrativa en la página. Un solo lugar decide cómo autenticar cada solicitud:
 * - Modo Bearer (actual): token en localStorage → encabezado Authorization.
 * - Modo cookie (cuando la API responde cookieSession, con ADMIN_COOKIE_AUTH=on): el token vive solo en
 *   una cookie HttpOnly que la página no puede leer; se envía con credentials 'include' y cada solicitud
 *   lleva el token CSRF (x-gpr-csrf) leído de la cookie gpr_admin_csrf.
 * Sin la activación del servidor el comportamiento es idéntico al anterior.
 */
const TOKEN = 'gpr_token', USER = 'gpr_user', MODE = 'gpr_session';

const readCookie = (name: string) => document.cookie.split(';').map((c) => c.trim()).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1) ?? '';

export const cookieMode = () => localStorage.getItem(MODE) === 'cookie';
export const hasSession = () => cookieMode() || Boolean(localStorage.getItem(TOKEN));

export function authHeaders(): Record<string, string> {
  if (cookieMode()) { const csrf = decodeURIComponent(readCookie('gpr_admin_csrf')); return csrf ? { 'x-gpr-csrf': csrf } : {}; }
  const token = localStorage.getItem(TOKEN);
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** Opciones de fetch para una solicitud autenticada (encabezados + envío de la cookie en modo cookie). */
export const authInit = (): { headers: Record<string, string>; credentials?: RequestCredentials } => (cookieMode() ? { headers: authHeaders(), credentials: 'include' } : { headers: authHeaders() });

export function storeSession(res: { accessToken?: string; cookieSession?: boolean; user: unknown }) {
  if (res.cookieSession) { localStorage.setItem(MODE, 'cookie'); localStorage.removeItem(TOKEN); }
  else if (res.accessToken) { localStorage.removeItem(MODE); localStorage.setItem(TOKEN, res.accessToken); }
  localStorage.setItem(USER, JSON.stringify(res.user));
}

export function clearSession() {
  localStorage.removeItem(TOKEN); localStorage.removeItem(USER); localStorage.removeItem(MODE);
}
