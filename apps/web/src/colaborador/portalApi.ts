/**
 * Cliente del Portal del Colaborador. Separado del cliente administrativo: no usa el token Bearer de
 * localStorage; la sesión viaja en una cookie HttpOnly y cada operación que modifica datos envía el
 * token CSRF (cookie legible del mismo sitio) en el encabezado x-gpr-csrf.
 */
const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api';

export class PortalError extends Error {
  status: number;
  messages: string[];
  constructor(status: number, messages: string[]) {
    super(messages.join(' '));
    this.status = status;
    this.messages = messages;
  }
}

function csrf(): string {
  const m = document.cookie.split(';').map((c) => c.trim()).find((c) => c.startsWith('gpr_portal_csrf='));
  return m ? decodeURIComponent(m.slice('gpr_portal_csrf='.length)) : '';
}

let onUnauthorized: (() => void) | null = null;

/**
 * Modo asistencia (Portal Local): las mismas rutas /portal/* se atienden en /portal-assist/s/:id/*
 * con la sesión administrativa del operador (Bearer) y SOLO consultas: toda escritura se rechaza
 * aquí y, además, no existe en el servidor.
 */
let assistId: string | null = null;
export const setAssistSession = (id: string | null) => { assistId = id; };
export const isAssistMode = () => assistId !== null;

function target(path: string): { url: string; init: RequestInit } {
  if (!assistId) return { url: `${API_URL}${path}`, init: { credentials: 'include' } };
  if (!path.startsWith('/portal/') || path.startsWith('/portal/auth/') && path !== '/portal/auth/session') throw new PortalError(403, ['No disponible en modo asistencia']);
  const token = localStorage.getItem('gpr_token');
  return { url: `${API_URL}/portal-assist/s/${assistId}/${path.slice('/portal/'.length).replace(/^auth\//, '')}`, init: { headers: token ? { Authorization: `Bearer ${token}` } : {} } };
}
export const setUnauthorizedHandler = (fn: (() => void) | null) => { onUnauthorized = fn; };

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (assistId && method !== 'GET') throw new PortalError(403, ['Modo asistencia: solo lectura. El colaborador debe realizar esta acción desde su portal.']);
  const t = target(path);
  const headers: Record<string, string> = { ...(t.init.headers as Record<string, string> | undefined) };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers['x-gpr-csrf'] = csrf();
  const res = await fetch(t.url, { ...t.init, method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) {
    let messages = [`Error ${res.status}`];
    try {
      const j = await res.json();
      messages = Array.isArray(j.message) ? j.message : [j.message ?? messages[0]];
    } catch { /* sin cuerpo */ }
    if (res.status === 401 && !path.startsWith('/portal/auth/login') && onUnauthorized) onUnauthorized();
    throw new PortalError(res.status, messages);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const portalApi = {
  get: <T>(p: string) => request<T>('GET', p),
  post: <T>(p: string, b?: unknown) => request<T>('POST', p, b ?? {}),
  /** Descarga un archivo con la sesión del portal (sin exponer enlaces reutilizables). */
  /** LIQ-OFICIAL: archivo con la sesión del portal (para mostrarlo en pantalla sin enlaces reutilizables). */
  async file(p: string, fallbackName: string) {
    const t = target(p);
    const res = await fetch(t.url, t.init);
    if (!res.ok) {
      let msg = `Error ${res.status}`;
      try { const j = await res.json(); msg = Array.isArray(j.message) ? j.message.join(' ') : j.message ?? msg; } catch { /* */ }
      throw new PortalError(res.status, [msg]);
    }
    const blob = await res.blob();
    const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? fallbackName;
    return { blob, name };
  },
  async download(p: string, fallbackName: string) {
    const { blob, name } = await portalApi.file(p, fallbackName);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  },
};

export const errorText = (e: unknown) => (e instanceof PortalError ? e.messages.join(' ') : e instanceof Error ? e.message : 'Ocurrió un error inesperado');

export const fmtDay = (d?: string | null) => (d ? `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}` : '—');
export const fmtDateTime = (d?: string | null) => (d ? new Date(d).toLocaleString('es-CL', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
export const days = (n?: number | null) => (n === null || n === undefined ? '—' : `${Number.isInteger(n) ? n : n.toLocaleString('es-CL', { maximumFractionDigits: 2 })} ${Math.abs(n) === 1 ? 'día' : 'días'}`);

// ── Tipos de las respuestas ───────────────────────────────────────────────────────────────────────
export interface Annuality { index: number; from: string; to: string; acquiredOn: string; baseDays: number; progressiveDays: number; totalDays: number; status: 'ADQUIRIDA' | 'EN_CURSO'; usedDays: number; remainingDays: number }
export interface VacationBalance {
  referenceDate: string; annualities: Annuality[]; acquired: number; progressiveAcquired: number; adjustments: number; accrued: number; enjoyed: number; committed: number;
  inRequest: number; advanced: number; available: number; advanceCapacity: number; accumulatedPeriods: number; warnings: string[]; nextAnniversary: string | null;
  normsUsed: Array<{ code: string; version: number; status: string; article: string }>;
}
export interface Summary {
  employee: { id: string; fullName: string; rut: string | null };
  legalEntity: { id: string; name: string };
  contract: { number: string; startDate: string; endDate: string | null; weeklyHours: number; typeName: string; regimeName: string; position: string };
  referenceDate: string; terminated: boolean; regimeSupported: boolean; regimeNotice: string | null; today: string; nextAnniversary: string | null; previousYears: number;
  config: { advanceAllowed: boolean; minNoticeDays: number; extremeZone: boolean; art74Applies: boolean };
  vacation: VacationBalance | null;
  companyDays: { granted: number; used: number; pending: number; available: number };
  compensatory: { availableDays: number; availableDaysExact: number; availableMinutes: number; pendingMinutes: number; expiredDays: number; dailyMinutes: number; hasPact: boolean; totalMinutes: number; usedMinutes: number; credits: Array<{ workDate: string; restMinutes: number; remainingMinutes: number; expiresAt: string | null; expired: boolean }> };
}
export interface RequestDetail {
  id: string; number: string; typeCode: string; typeName: string; status: string; statusLabel: string; startDate: string; endDate: string; businessDays: number; calendarDays: number;
  balanceBefore: number | null; balanceAfter: number | null; requiresSplitAgreement: boolean; comment: string | null; createdAt: string; resolvedAt: string | null; currentStepLabel: string | null;
  employeeName: string | null; channel: string;
  circuit: Array<{ order: number; label: string; type: string }>;
  steps: Array<{ order: number | null; label: string | null; action: string; comment: string | null; actorEmail: string; channel: string; at: string }>;
  documents: Array<{ id: string; number: string; title: string; version: number; sha256: string | null; kind: string }>;
  excluded: Array<{ date: string; reason: string; name?: string }>;
}
export interface Simulation {
  ok: boolean; errors: string[]; warnings: string[]; type: { code: string; name: string; countingRule: string }; startDate: string; endDate: string; businessDays: number; calendarDays: number;
  excluded: Array<{ date: string; reason: string; name?: string }>; balanceBefore: number | null; balanceAfter: number | null; requiresSplitAgreement: boolean; circuit: string[];
}
export interface AbsenceType { code: string; name: string; description: string | null; legalBasis: string; balanceKind: string; countingRule: string; payrollImpact: string }
export interface Certificate { id: string; number: string; typeCode: string; typeName: string | null; issuedAt: string; sha256: string; verificationCode: string; status: string; annulReason: string | null; verifyUrl: string; params: Record<string, string> }
export interface CertificateType { code: string; name: string; description: string | null; generator: string; signaturePolicy: string }
export interface Notification { id: string; kind: string; title: string; body: string; link: string | null; createdAt: string; readAt: string | null }
export interface Home extends Summary {
  companies: Array<{ id: string; name: string }>;
  pendingRequests: RequestDetail[]; recentRequests: RequestDetail[]; certificates: Certificate[]; unreadNotifications: number; notifications: Notification[];
  payslips: Array<{ id: string; period: string; type: string; netAmount: number }>; isManager: boolean;
  recentLeaves: Array<{ id: string; number: string; startDate: string; endDate: string; days: number; status: string }>;
}
