import { authInit, clearSession, hasSession } from './session';
const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api';

export class ApiError extends Error {
  status: number;
  /** Motivos específicos que entrega el servidor ante un conflicto funcional (p. ej., dependencias que bloquean). */
  details: string[];
  constructor(status: number, message: string, details: string[] = []) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

/** Nunca mostrar al usuario el texto genérico del servidor («Internal server error»). */
function friendly(status: number, message: string) {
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
    let message = `Error ${res.status}`;
    let details: string[] = [];
    try {
      const body = await res.json();
      message = Array.isArray(body.message) ? body.message.join(', ') : body.message ?? message;
      if (Array.isArray(body.motivos)) details = body.motivos.filter((m: unknown) => typeof m === 'string' && m !== message);
    } catch {
      // ignore
    }
    throw new ApiError(res.status, friendly(res.status, message), details);
  }

  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

/** LIQ-OFICIAL: archivo binario autenticado (p. ej., el PDF oficial emitido). */
export async function apiFile(path: string): Promise<{ blob: Blob; name: string | null }> {
  const res = await fetch(`${API_URL}${path}`, authInit());
  if (!res.ok) {
    let message = `Error ${res.status}`;
    try { const b = await res.json(); message = Array.isArray(b.message) ? b.message.join(', ') : b.message ?? message; } catch { /* sin cuerpo */ }
    throw new ApiError(res.status, friendly(res.status, message));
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
