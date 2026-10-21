/**
 * Campos de fecha sin hora (vigencias): se guardan a las 00:00 UTC del día indicado.
 * Se toma el día tal como lo informó el operador ('AAAA-MM-DD', o el prefijo de una
 * fecha ISO), sin conversión de zona horaria: no se resta ni se agrega un día.
 */
export function toDateOnly(value: unknown): unknown {
  if (value === null || value === undefined || value === '') return value === '' ? undefined : value;
  const text = value instanceof Date ? (Number.isNaN(value.getTime()) ? '' : value.toISOString()) : String(value);
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (!m) return new Date(NaN);
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00.000Z`);
  return d.getUTCDate() === Number(m[3]) ? d : new Date(NaN);
}

/** Día 'AAAA-MM-DD' de un campo de fecha sin hora. */
export const dayOfDate = (d: Date) => d.toISOString().slice(0, 10);
