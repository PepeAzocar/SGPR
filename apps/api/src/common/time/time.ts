/**
 * TZ-01 — Política transversal de fechas y horas de GPR (docs/zona_horaria/POLITICA_FECHAS_HORAS.md).
 * - INSTANTE (acontecimiento: creación, modificación, auditoría, aprobación, firma): se almacena en UTC
 *   (Prisma: timestamp en UTC o TIMESTAMPTZ; sesiones de la base en UTC) y se PRESENTA en la zona de la empresa.
 * - FECHA CIVIL / FECHA EFECTIVA / PERÍODO: día calendario sin hora (date, o timestamp a medianoche UTC por
 *   convención): nunca se convierte de zona; se presenta tal cual (AAAA-MM-DD → DD-MM-AAAA).
 * - "HOY" se calcula en la zona de la empresa (America/Santiago por defecto), con su horario de verano e invierno
 *   según la base de datos IANA; nunca con desplazamientos fijos ni con la fecha UTC.
 */
export const DEFAULT_TIME_ZONE = 'America/Santiago';

/** Zona IANA válida (o la predeterminada). */
export function zoneOrDefault(tz?: string | null): string {
  if (!tz) return DEFAULT_TIME_ZONE;
  try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }); return tz; } catch { return DEFAULT_TIME_ZONE; }
}
export const isValidTimeZone = (tz: string) => { try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }); return true; } catch { return false; } };

/** Fecha civil de "hoy" (AAAA-MM-DD) en la zona indicada. */
export function todayCivil(tz?: string | null, now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zoneOrDefault(tz), year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** Instante presentado en la zona de la empresa: DD-MM-AAAA HH:MM (24 h). */
export function formatInstant(v: Date | string | null | undefined, tz?: string | null, withSeconds = false): string {
  if (!v) return '';
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zoneOrDefault(tz), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day}-${p.month}-${p.year} ${p.hour}:${p.minute}${withSeconds ? `:${p.second}` : ''}`;
}

/** Abreviatura/desfase vigente en ese instante (p. ej. «GMT-3»), para rotular documentos. */
export function zoneLabel(v: Date | string, tz?: string | null): string {
  const d = v instanceof Date ? v : new Date(v);
  return new Intl.DateTimeFormat('en-US', { timeZone: zoneOrDefault(tz), timeZoneName: 'shortOffset' }).formatToParts(d).find((x) => x.type === 'timeZoneName')?.value ?? '';
}

/** Fecha civil almacenada (date o medianoche UTC) como DD-MM-AAAA, sin conversión de zona. */
export function formatCivil(v: Date | string | null | undefined): string {
  if (!v) return '';
  const s = v instanceof Date ? v.toISOString() : String(v);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? `${s.slice(8, 10)}-${s.slice(5, 7)}-${s.slice(0, 4)}` : '';
}
