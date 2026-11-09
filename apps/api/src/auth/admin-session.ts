import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Response } from 'express';
import { parseCookies } from '../portal/portal-config.js';

/**
 * DP-02 — Sesión administrativa en cookie (PREPARADA; se activa solo con ADMIN_COOKIE_AUTH=on).
 * - Cookie gpr_admin_sid: HttpOnly + Secure + SameSite=Strict con el mismo JWT firmado y la misma
 *   expiración; el JavaScript de la página no puede leerla (mitiga el robo del token por XSS).
 * - CSRF de doble envío firmado: cookie legible gpr_admin_csrf = HMAC(JWT_SECRET, token). Toda escritura
 *   autenticada por cookie exige el encabezado x-gpr-csrf con ese valor.
 * - Transición: Authorization: Bearer sigue aceptándose; una solicitud con Bearer no usa la cookie.
 * - La cookie del Portal del Colaborador y esta cookie no se abren mutuamente (nombres y guardias distintos).
 */
export const ADMIN_COOKIE = 'gpr_admin_sid';
export const ADMIN_CSRF_COOKIE = 'gpr_admin_csrf';
export const CSRF_HEADER = 'x-gpr-csrf';
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

export const adminCookieAuthOn = () => process.env.ADMIN_COOKIE_AUTH === 'on';
const secure = () => process.env.ADMIN_COOKIE_SECURE !== 'false';
const secret = () => process.env.JWT_SECRET ?? 'change-me-in-production';

/** Duración de la sesión en ms a partir de JWT_EXPIRES_IN (p. ej. 8h, 30m, 3600). */
export function sessionMs(v = process.env.JWT_EXPIRES_IN ?? '8h') {
  const m = /^(\d+)\s*([smhd])?$/.exec(String(v).trim());
  if (!m) return 8 * 3_600_000;
  return Number(m[1]) * ({ s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }[(m[2] ?? 's') as 's' | 'm' | 'h' | 'd']);
}

export const csrfFor = (token: string) => createHmac('sha256', secret()).update(`csrf:${token}`).digest('base64url');

export function setAdminCookies(res: Response, token: string) {
  const maxAge = sessionMs();
  res.cookie(ADMIN_COOKIE, token, { httpOnly: true, secure: secure(), sameSite: 'strict', path: '/api', maxAge });
  res.cookie(ADMIN_CSRF_COOKIE, csrfFor(token), { httpOnly: false, secure: secure(), sameSite: 'strict', path: '/', maxAge });
}

export function clearAdminCookies(res: Response) {
  res.clearCookie(ADMIN_COOKIE, { httpOnly: true, secure: secure(), sameSite: 'strict', path: '/api' });
  res.clearCookie(ADMIN_CSRF_COOKIE, { secure: secure(), sameSite: 'strict', path: '/' });
}

type Req = { method?: string; headers: Record<string, string | string[] | undefined> };
const hasBearer = (req: Req) => typeof req.headers.authorization === 'string' && /^Bearer\s+\S/.test(req.headers.authorization);

/** Extractor de passport-jwt: solo con el interruptor activo y solo si la solicitud no trae Bearer. */
export function adminCookieToken(req: Req): string | null {
  if (!adminCookieAuthOn() || hasBearer(req)) return null;
  const c = req.headers.cookie;
  return parseCookies(typeof c === 'string' ? c : undefined)[ADMIN_COOKIE] ?? null;
}

/** null = válido; texto = motivo del rechazo. Solo aplica a escrituras autenticadas por cookie. */
export function csrfProblem(req: Req): string | null {
  if (SAFE.has((req.method ?? 'GET').toUpperCase())) return null;
  const token = adminCookieToken(req);
  if (!token) return null;
  const sent = req.headers[CSRF_HEADER];
  if (typeof sent !== 'string' || !sent) return 'Falta el encabezado de protección CSRF';
  const a = Buffer.from(sent), b = Buffer.from(csrfFor(token));
  return a.length === b.length && timingSafeEqual(a, b) ? null : 'Token CSRF inválido';
}
