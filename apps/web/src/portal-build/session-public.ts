/**
 * ARQ-PORTAL-02 · E-6: sustituto de `api/session` en el build público del portal.
 * El portal público se autentica solo con su cookie HttpOnly (credentials: 'include' en portalApi) y nunca
 * lee ni envía credenciales administrativas (token Bearer o cookie de administración).
 */
export const authInit = (): { headers: Record<string, string>; credentials?: RequestCredentials } => ({ headers: {} });
export const authHeaders = (): Record<string, string> => ({});
export const hasSession = () => false;
export const cookieMode = () => false;
