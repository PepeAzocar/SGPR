import { ApiError } from '../api/client';

export const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api';
const auth = () => ({ Authorization: `Bearer ${localStorage.getItem('gpr_token') ?? ''}` });

export async function downloadFile(path: string, fallbackName: string) {
  const res = await fetch(`${API_URL}${path}`, { headers: auth() });
  if (!res.ok) throw new ApiError(res.status, `Error ${res.status}`);
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a'); a.href = url; a.download = decodeURIComponent(name); a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export async function upload<T>(path: string, form: FormData): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, { method: 'POST', headers: auth(), body: form });
  if (!res.ok) {
    let m = `Error ${res.status}`;
    try { const b = await res.json(); m = Array.isArray(b.message) ? b.message.join(', ') : b.message ?? m; } catch { /* */ }
    throw new ApiError(res.status, m);
  }
  return res.json() as Promise<T>;
}

export const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
export const clp = (v: number | string | null | undefined) => (v === null || v === undefined || v === '' ? '—' : `$${Number(v).toLocaleString('es-CL')}`);
export const qs = (o: Record<string, string | undefined>) => new URLSearchParams(Object.entries(o).filter(([, v]) => v) as Array<[string, string]>).toString();
export const currentPeriod = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date()).slice(0, 7);

export const MEMBER_STATUS: Record<string, { label: string; badge: string }> = {
  REGISTRADO: { label: 'Integrante registrado', badge: 'inactive' },
  RECONOCIDA: { label: 'Carga reconocida', badge: 'open' },
  PAGO_AUTORIZADO: { label: 'Carga con pago autorizado', badge: 'active' },
  EXTINGUIDA: { label: 'Extinguida', badge: 'inactive' },
};
export const RELATIONSHIPS: Record<string, string> = {
  CONYUGE: 'Cónyuge', CONVIVIENTE_CIVIL: 'Conviviente civil', HIJO: 'Hijo/a', HIJASTRO: 'Hijastro/a', NIETO: 'Nieto/a', BISNIETO: 'Bisnieto/a',
  MADRE_VIUDA: 'Madre viuda', ASCENDIENTE: 'Ascendiente', MENOR_A_CARGO: 'Menor a cargo', OTRO: 'Otro',
};
export const CHARGE_TYPES: Record<string, string> = { SIMPLE: 'Simple', DOBLE: 'Doble (invalidez)', MATERNAL: 'Maternal' };
export const CLASS_BADGE: Record<string, string> = { VALIDO: 'active', OBSERVADO: 'open', RECHAZADO: 'inactive' };
