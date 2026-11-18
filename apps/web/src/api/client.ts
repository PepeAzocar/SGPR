import { authInit, clearSession, hasSession } from './session';
const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api';

export class ApiError extends Error {
  status: number;
  /** Motivos específicos que entrega el servidor ante un conflicto funcional (p. ej., dependencias que bloquean). */
  details: string[];
  /**
   * 404 de RUTA inexistente (la API en ejecución no tiene esa función: versión anterior o ruta mal
   * formada), distinto del 404 de RECURSO inexistente («Persona no encontrada»). Express responde la
   * ruta inexistente con una página HTML «Cannot GET /api/...», sin JSON.
   */
  routeMissing: boolean;
  constructor(status: number, message: string, details: string[] = [], routeMissing = false) {
    super(message);
    this.status = status;
    this.details = details;
    this.routeMissing = routeMissing;
  }
}

const CANNOT = /Cannot (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) ([^\s<]+)/;

/**
 * Interpreta el cuerpo de una respuesta de error (JSON de Nest, o HTML/texto de Express).
 * Exportada para pruebas.
 */
export function parseErrorBody(status: number, text: string): { message: string; details: string[]; routeMissing: boolean } {
  let message = `Error ${status}`;
  let details: string[] = [];
  let raw = '';
  try {
    const body = JSON.parse(text);
    raw = Array.isArray(body?.message) ? body.message.join(', ') : typeof body?.message === 'string' ? body.message : '';
    if (raw) message = raw;
    if (Array.isArray(body?.motivos)) details = body.motivos.filter((m: unknown) => typeof m === 'string' && m !== message);
  } catch {
    raw = text;
  }
  const m = status === 404 ? CANNOT.exec(raw) : null;
  if (m) return { message: `La función solicitada no existe en la API en ejecución (${m[1]} ${m[2]}): la API puede ser de una versión anterior.`, details, routeMissing: true };
  return { message, details, routeMissing: false };
}

/** 404 por ruta inexistente en la API en ejecución (no por recurso inexistente). */
export const isRouteMissing = (e: unknown) => e instanceof ApiError && e.status === 404 && e.routeMissing;

/** Nunca mostrar al usuario el texto genérico del servidor («Internal server error», «Forbidden resource»). */
export { friendly };
function friendly(status: number, message: string) {
  // CIERRE: el texto genérico de los guardias de la API no dice nada al usuario: es una falta de permiso, no un error.
  if (status === 403 && /^forbidden resource$/i.test(message.trim())) return 'Su cuenta no tiene permiso para esta consulta u operación. Si la necesita, solicítela al administrador de seguridad.';
  if (status >= 500 && /^(internal server error|error \d+)$/i.test(message.trim())) {
    return 'Ocurrió un error inesperado en el servidor de GPR y la operación no se completó. Si se repite, informe al administrador del sistema (queda registrado en el servidor).';
  }
  return message;
}


export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const session = hasSession();
  const auth = authInit();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string>),
    ...auth.headers,
  };

  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { ...options, headers, ...(auth.credentials ? { credentials: auth.credentials } : {}) });
  } catch {
    throw new ApiError(0, 'No se pudo conectar con el servidor de GPR');
  }

  if (!res.ok) {
    // SEG-CIERRE: sesión no válida (p. ej., anterior a la verificación en dos pasos): volver a ingresar.
    if (res.status === 401 && session && !path.startsWith('/auth/')) {
      clearSession();
      if (window.location.pathname !== '/login') window.location.assign('/login');
    }
    let text = '';
    try { text = await res.text(); } catch { /* sin cuerpo */ }
    const { message, details, routeMissing } = parseErrorBody(res.status, text);
    throw new ApiError(res.status, friendly(res.status, message), details, routeMissing);
  }

  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

/** LIQ-OFICIAL: archivo binario autenticado (p. ej., el PDF oficial emitido). */
export async function apiFile(path: string): Promise<{ blob: Blob; name: string | null }> {
  const res = await fetch(`${API_URL}${path}`, authInit());
  if (!res.ok) {
    let text = '';
    try { text = await res.text(); } catch { /* sin cuerpo */ }
    const { message, routeMissing } = parseErrorBody(res.status, text);
    throw new ApiError(res.status, friendly(res.status, message), [], routeMissing);
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? null;
  return { blob: await res.blob(), name: name ? decodeURIComponent(name) : null };
}

export const api = {
  get: <T>(path: string) => apiFetch<T>(path),
  post: <T>(path: string, data?: unknown) =>
    apiFetch<T>(path, { method: 'POST', body: data ? JSON.stringify(data) : undefined }),
  put: <T>(path: string, data?: unknown) =>
    apiFetch<T>(path, { method: 'PUT', body: data ? JSON.stringify(data) : undefined }),
  patch: <T>(path: string, data?: unknown, headers?: Record<string, string>) =>
    apiFetch<T>(path, { method: 'PATCH', headers, body: data ? JSON.stringify(data) : undefined }),
  delete: <T>(path: string, data?: unknown, headers?: Record<string, string>) => apiFetch<T>(path, { method: 'DELETE', headers, body: data ? JSON.stringify(data) : undefined }),
};

/** Descarga en el navegador un archivo entregado en base64. */
export function saveBase64(base64: string, fileName: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes]));
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(a.href);
}
