import type { EffectiveRecord } from '../api/types';

// Presentación común de registros asociados a Persona con fecha efectiva.
// Las reglas (rangos, solapamientos, cierre del anterior) son del backend.

/** "2026-09-01T00:00:00.000Z" → "01-09-2026" (día calendario, sin desfase horario). */
export function fmtDay(value?: string | null): string {
  if (!value) return '—';
  const iso = value.slice(0, 10);
  return `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;
}

export function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export type Vigencia = { label: string; badge: string };

export function vigencia(record: EffectiveRecord, today = todayIso()): Vigencia {
  if (record.status === 'INACTIVE') return { label: 'Anulado', badge: 'cancelled' };
  const from = record.effectiveFrom.slice(0, 10);
  const to = record.effectiveTo?.slice(0, 10);
  if (from > today) return { label: 'Futuro', badge: 'open' };
  if (to && to < today) return { label: 'Histórico', badge: 'historic' };
  return { label: 'Vigente', badge: 'active' };
}

/** Presentación del RUT canónico "12345678-K" como "12.345.678-K" (solo formato). */
export function formatRutDisplay(rut?: string | null): string {
  if (!rut) return '-';
  const [body, dv] = rut.split('-');
  if (!dv) return rut;
  return `${body.replace(/\B(?=(\d{3})+(?!\d))/g, '.')}-${dv}`;
}

/** Da formato de presentación a lo digitado ("123456785" → "12.345.678-5"); no valida el DV. */
export function formatRutInput(raw: string): string {
  const clean = raw.replace(/[^0-9kK]/g, '').toUpperCase();
  if (clean.length < 2) return raw;
  return formatRutDisplay(`${clean.slice(0, -1)}-${clean.slice(-1)}`);
}

/** Presentación de la vigencia de acuerdos contractuales calculada por el backend. */
export const AGREEMENT_VALIDITY: Record<string, { label: string; badge: string }> = {
  VIGENTE: { label: 'Vigente', badge: 'active' },
  FUTURO: { label: 'Futuro', badge: 'open' },
  FINALIZADO: { label: 'Finalizado', badge: 'historic' },
  NO_VIGENTE: { label: 'No vigente', badge: 'historic' },
  ANULADO: { label: 'Anulado', badge: 'cancelled' },
};

/** "01-01-2026 → 31-12-2026" o "01-01-2026 → sin término". */
export function periodLabel(from: string, to?: string | null): string {
  return `${fmtDay(from)} → ${to ? fmtDay(to) : 'sin término'}`;
}
