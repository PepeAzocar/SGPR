import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Limitador de solicitudes por ventana deslizante, en memoria del proceso. Complementa (no reemplaza)
 * el bloqueo persistente de cuentas y el limitador del proxy inverso descrito en deploy/portal.
 */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private readonly limit: number, private readonly windowMs: number) {}

  /** Registra un intento; lanza 429 si se excede el límite. */
  hit(key: string, now = Date.now()) {
    const from = now - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter((t) => t > from);
    if (list.length >= this.limit) {
      this.hits.set(key, list);
      throw new HttpException('Demasiadas solicitudes. Espera unos minutos e inténtalo nuevamente.', HttpStatus.TOO_MANY_REQUESTS);
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 50_000) this.sweep(now);
  }

  private sweep(now: number) {
    for (const [k, v] of this.hits) if (!v.some((t) => t > now - this.windowMs)) this.hits.delete(k);
  }

  /** SEG-CRIT: ¿ya alcanzó el límite en la ventana? (no registra) */
  blocked(key: string, now = Date.now()) {
    const list = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
    this.hits.set(key, list);
    return list.length >= this.limit;
  }

  /** SEG-CRIT: registra un evento (p. ej., un intento fallido); devuelve true si con él se alcanzó el límite. */
  record(key: string, now = Date.now()) {
    const list = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 50_000) this.sweep(now);
    return list.length === this.limit;
  }

  reset() { this.hits.clear(); }
}

const min = 60_000;
export const limiters = {
  loginByIp: new RateLimiter(Number(process.env.PORTAL_LOGIN_IP_LIMIT ?? 30), 15 * min),
  loginByEmail: new RateLimiter(Number(process.env.PORTAL_LOGIN_EMAIL_LIMIT ?? 10), 15 * min),
  recoverByIp: new RateLimiter(Number(process.env.PORTAL_RECOVER_IP_LIMIT ?? 10), 60 * min),
  recoverByEmail: new RateLimiter(3, 60 * min),
  resetByIp: new RateLimiter(20, 60 * min),
  verifyByIp: new RateLimiter(Number(process.env.PORTAL_VERIFY_IP_LIMIT ?? 60), 15 * min),
  portalByUser: new RateLimiter(Number(process.env.PORTAL_USER_RATE_LIMIT ?? 600), 5 * min),
};
