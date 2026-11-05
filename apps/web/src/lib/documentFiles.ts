import { ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api';
const auth = () => ({ Authorization: `Bearer ${localStorage.getItem('gpr_token') ?? ''}` });

async function failOf(res: Response) {
  let m = `Error ${res.status}`;
  try { const b = await res.json(); m = Array.isArray(b.message) ? b.message.join(', ') : b.message ?? m; } catch { /* sin cuerpo */ }
  return new ApiError(res.status, m);
}

/** Envía un formulario con archivo (multipart) a la API. */
export async function postForm<T>(path: string, form: FormData): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, { method: 'POST', headers: auth(), body: form });
  if (!res.ok) throw await failOf(res);
  return res.json() as Promise<T>;
}

/** Descarga un archivo de la API (la API verifica su SHA-256 antes de entregarlo). */
export async function downloadFile(path: string, fallbackName: string) {
  const res = await fetch(`${API_URL}${path}`, { headers: auth() });
  if (!res.ok) throw await failOf(res);
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** Mismo criterio que el backend (PermissionsGuard): ADMIN legado o permiso RBAC. */
export function useCan() {
  const { user } = useAuth();
  return (permission: string) => user?.role === 'ADMIN' || (user?.permissions ?? []).includes(permission);
}

export const fmtDate = (v?: string | null) => (v ? v.slice(0, 10).split('-').reverse().join('-') : '—');
export const fmtDateTime = (v?: string | null) => (v ? `${fmtDate(v)} ${v.slice(11, 16)}` : '—');
export const shortHash = (h?: string | null) => (h ? `${h.slice(0, 12)}…` : '—');

export const STATUS_LABEL: Record<string, string> = {
  BORRADOR: 'Borrador', VIGENTE: 'Vigente', VENCIDO: 'Vencido', ANULADO: 'Anulado',
  EMITIDO: 'Emitido', ENTREGADO: 'Entregado', RECIBIDO: 'Recibido',
  PENDIENTE_APROBACION: 'Pendiente de aprobación', APROBADA: 'Aprobada', EN_FIRMA: 'En firma', COMPLETADA: 'Completada',
  RECHAZADA: 'Rechazada', VENCIDA: 'Vencida', ANULADA: 'Anulada', ERROR: 'Error',
  PENDIENTE: 'Pendiente', HABILITADO: 'Habilitado', FIRMADO: 'Firmado', RECHAZADO: 'Rechazado',
  OTORGADO: 'Otorgado', REVOCADO: 'Revocado',
};
export const label = (s?: string | null) => (s ? STATUS_LABEL[s] ?? s : '—');
