/**
 * ARQ-PORTAL-02 · E-5: reglas puras de la cola de correo.
 */

/** Espera antes del intento N+1 (segundos). Configurable con PORTAL_MAIL_BACKOFF_SECONDS="60,300,…". */
export const DEFAULT_BACKOFF_SECONDS = [60, 300, 900, 3600, 14400];

export function backoffSeconds(attemptsDone: number, env: NodeJS.ProcessEnv = process.env): number {
  const list = (env.PORTAL_MAIL_BACKOFF_SECONDS ?? '').split(',').map((s) => s.trim()).filter((s) => s !== '').map(Number).filter((n) => Number.isFinite(n) && n >= 0);
  const steps = list.length ? list : DEFAULT_BACKOFF_SECONDS;
  return steps[Math.min(Math.max(attemptsDone - 1, 0), steps.length - 1)];
}

export function maxAttempts(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.PORTAL_MAIL_MAX_ATTEMPTS ?? 6);
  return Number.isInteger(n) && n >= 1 && n <= 20 ? n : 6;
}

/** Resultado de un intento → próximo estado de la fila. */
export function nextState(attemptsDone: number, max: number, outcome: 'ENVIADO' | 'ERROR', now: Date, env: NodeJS.ProcessEnv = process.env):
  { status: 'ENVIADO' | 'PENDIENTE' | 'FALLIDO'; nextAttemptAt: Date | null; notification: 'ENVIADO' | 'REINTENTO' | 'FALLIDO' } {
  if (outcome === 'ENVIADO') return { status: 'ENVIADO', nextAttemptAt: null, notification: 'ENVIADO' };
  if (attemptsDone >= max) return { status: 'FALLIDO', nextAttemptAt: null, notification: 'FALLIDO' };
  return { status: 'PENDIENTE', nextAttemptAt: new Date(now.getTime() + backoffSeconds(attemptsDone, env) * 1000), notification: 'REINTENTO' };
}

/**
 * Contenido sensible que NUNCA debe viajar en un correo encolado: montos ($ o miles con punto), RUT,
 * enlaces con token o fragmentos de restablecimiento. Si un título lo contuviera, se reemplaza por uno genérico.
 */
const SENSITIVE = [/\$\s?\d/, /\b\d{1,3}(\.\d{3}){1,}\b/, /\b\d{7,8}-[\dkK]\b/, /token=|#token|restablecer/i, /\b(diagn[oó]stico|CIE-?10)\b/i];

export function containsSensitive(text: string): boolean {
  return SENSITIVE.some((re) => re.test(text));
}

export function safeTitle(title: string): string {
  const t = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 150);
  return !t || containsSensitive(t) ? 'Tienes una novedad en el Portal del Colaborador' : t;
}
