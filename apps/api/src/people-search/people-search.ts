/** Reglas puras del buscador de personas: normalización, términos y situación contractual. */
const FROM = 'áàäâãéèëêíìïîóòöôõúùüûñç', TO = 'aaaaaeeeeiiiiooooouuuunc';

export const normalize = (v: string) => [...v.toLowerCase()].map((c) => { const i = FROM.indexOf(c); return i >= 0 ? TO[i] : c; }).join('').replace(/\s+/g, ' ').trim();
/**
 * Expresión SQL equivalente a `normalize` (sin la extensión unaccent). Quita tildes en mayúsculas y
 * minúsculas ANTES de lower(): con la configuración regional de esta base, lower('Ñ') no cambia.
 */
export const sqlNormalize = (expr: string) => `lower(translate(${expr}, '${FROM.toUpperCase()}${FROM}', '${TO.toUpperCase()}${TO}'))`;

export interface Terms { rut: string | null; words: string[] }

/** Separa lo que parece RUT (dígitos, puntos, guion, K) de las palabras del nombre. */
export function parseQuery(q: string): Terms {
  const words: string[] = [];
  let rut: string | null = null;
  for (const t of normalize(q).split(' ').filter(Boolean)) {
    if (/^[0-9][0-9.]*-?[0-9k]?$/.test(t) && /\d{2,}/.test(t.replace(/\./g, ''))) rut = (rut ?? '') + t.replace(/[^0-9k]/g, '');
    else words.push(t.replace(/[%_\\]/g, ''));
  }
  return { rut, words: words.filter((w) => w.length > 0) };
}
export const searchable = (t: Terms) => (t.rut?.length ?? 0) >= 2 || t.words.some((w) => w.length >= 2);

export type Situation = 'ACTIVO' | 'FUTURO_INGRESO' | 'DESVINCULADO' | 'SIN_CONTRATO';
/** Situación según contratos: vigente hoy, aún no comienza o todos terminados. */
export function situation(contracts: Array<{ startDate: string; endDate: string | null }>, today: string): Situation {
  if (!contracts.length) return 'SIN_CONTRATO';
  if (contracts.some((c) => c.startDate <= today && (!c.endDate || c.endDate >= today))) return 'ACTIVO';
  if (contracts.some((c) => c.startDate > today)) return 'FUTURO_INGRESO';
  return 'DESVINCULADO';
}

/** RUT con puntos y guion para mostrar (el dato guardado puede venir con o sin formato). */
export function formatRut(rut: string | null) {
  if (!rut) return null;
  const clean = rut.replace(/[^0-9kK]/g, '').toUpperCase();
  if (clean.length < 2) return rut;
  const body = clean.slice(0, -1).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${body}-${clean.slice(-1)}`;
}

/** Marca homónimos: mismo nombre normalizado en más de un resultado. */
export function markHomonyms<T extends { fullName: string }>(rows: T[]): Array<T & { similarName: boolean }> {
  const count = new Map<string, number>();
  for (const r of rows) count.set(normalize(r.fullName), (count.get(normalize(r.fullName)) ?? 0) + 1);
  return rows.map((r) => ({ ...r, similarName: (count.get(normalize(r.fullName)) ?? 0) > 1 }));
}
