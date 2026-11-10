/**
 * ARQ-PORTAL-02 · E-3: superficie de la API por proceso.
 *
 * Un mismo build se ejecuta como dos procesos sobre la única base oficial:
 *  - `portal`: servicio público. Lista EXPLÍCITA de rutas permitidas; todo lo demás responde 404
 *    (denegación por defecto) antes de llegar al enrutador de Nest, a los guardias o a los controladores.
 *  - `admin`: servicio administrativo (solo por túnel o red privada). No atiende las rutas del portal
 *    público: la sesión del colaborador solo existe en el servicio público.
 *  - `all`: modo local de desarrollo y operación en un solo equipo (comportamiento histórico).
 *
 * La comparación es sobre la ruta normalizada en minúsculas (Express enruta sin distinguir mayúsculas)
 * y se rechazan rutas ambiguas (segmentos `..`, barras dobles, barras invertidas, codificaciones de
 * `.`, `/` o `\`), para que ninguna variante alcance un controlador administrativo.
 */
export type ApiSurface = 'all' | 'portal' | 'admin';

export function apiSurface(env: NodeJS.ProcessEnv = process.env): ApiSurface {
  const v = (env.GPR_API_SURFACE ?? 'all').trim().toLowerCase();
  if (v === 'all' || v === 'portal' || v === 'admin') return v;
  throw new Error(`GPR_API_SURFACE inválido: «${v}» (use portal, admin o all)`);
}

/** Rutas del servicio público (única lista permitida). */
export const PORTAL_ALLOW: readonly RegExp[] = [
  /^\/api\/portal(\/|$)/, // autenticación, sesión y autoservicio del colaborador (incluye /api/portal/privacy)
  /^\/api\/public\/certificates(\/|$)/, // verificación pública de certificados por código
  /^\/api\/health$/, // estado del servicio, sin datos
];

/** Rutas que el servicio administrativo NO atiende (pertenecen al servicio público). */
export const ADMIN_DENY: readonly RegExp[] = [/^\/api\/portal(\/|$)/, /^\/api\/public(\/|$)/];

const AMBIGUOUS = /(^|\/)\.{1,2}(\/|$)|\/\/|\\|%2e|%2f|%5c|%00|\0/i;

/** Ruta canónica para la decisión, o null si es ambigua. */
export function canonicalPath(rawPath: string): string | null {
  const path = String(rawPath ?? '').split('?')[0];
  if (!path.startsWith('/') || AMBIGUOUS.test(path)) return null;
  return path.toLowerCase().replace(/\/+$/, '') || '/';
}

export function surfaceAllows(surface: ApiSurface, rawPath: string): boolean {
  if (surface === 'all') return true;
  const path = canonicalPath(rawPath);
  if (path === null) return false;
  if (surface === 'portal') return PORTAL_ALLOW.some((re) => re.test(path));
  return !ADMIN_DENY.some((re) => re.test(path));
}

type Req = { path: string; originalUrl?: string; url?: string };
type Res = { status: (c: number) => Res; setHeader: (k: string, v: string) => void; json: (b: unknown) => void };

/** Middleware Express: se registra ANTES que cualquier otro (CORS, cuerpo, rutas). */
export function surfaceMiddleware(surface: ApiSurface) {
  return (req: Req, res: Res, next: () => void) => {
    // originalUrl conserva la ruta tal como llegó (con codificaciones); req.path ya viene decodificada en parte.
    const raw = (req.originalUrl ?? req.url ?? req.path).split('?')[0];
    if (surfaceAllows(surface, raw) && surfaceAllows(surface, req.path)) return next();
    res.setHeader('Cache-Control', 'no-store');
    res.status(404).json({ statusCode: 404, message: 'Not Found' });
  };
}
