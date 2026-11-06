/**
 * Configuración del Portal del Colaborador (variables de entorno, con valores seguros por defecto).
 * - PORTAL_PUBLIC_URL: dirección pública del portal (enlaces de correo y verificación de certificados).
 * - PORTAL_COOKIE_SECURE: 'false' solo para pruebas sin HTTPS fuera de localhost (por defecto true).
 * - PORTAL_SESSION_HOURS / PORTAL_IDLE_MINUTES: vida absoluta y por inactividad de la sesión.
 * - PORTAL_RESET_MINUTES: vigencia del enlace de recuperación.
 * - PORTAL_MAIL_CHANNEL: 'ARCHIVO' escribe los correos en PORTAL_MAIL_DIR (pruebas locales); sin valor
 *   no hay canal de correo y la recuperación por correo se informa como no disponible.
 * - PORTAL_MFA_KEY: material para cifrar los secretos MFA (si falta, se deriva de JWT_SECRET).
 */
export const portalConfig = () => ({
  cookieName: 'gpr_portal_sid',
  cookiePath: '/api/portal',
  cookieSecure: process.env.PORTAL_COOKIE_SECURE !== 'false',
  absoluteHours: Number(process.env.PORTAL_SESSION_HOURS ?? 8),
  idleMinutes: Number(process.env.PORTAL_IDLE_MINUTES ?? 30),
  resetMinutes: Number(process.env.PORTAL_RESET_MINUTES ?? 30),
  maxFailedLogins: Number(process.env.PORTAL_MAX_FAILED ?? 5),
  lockMinutes: Number(process.env.PORTAL_LOCK_MINUTES ?? 15),
  maxMfaAttempts: 5,
  publicUrl: (process.env.PORTAL_PUBLIC_URL ?? 'http://localhost:5173').replace(/\/+$/, ''),
  mailChannel: (process.env.PORTAL_MAIL_CHANNEL ?? '').toUpperCase(),
  mailDir: process.env.PORTAL_MAIL_DIR ?? '',
});

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k || k in out) continue;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* cookie mal formada: se ignora */ }
  }
  return out;
}
