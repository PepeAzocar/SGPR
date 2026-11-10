/**
 * LRE-01 — Reglas puras del Libro de Remuneraciones Electrónico (DT). Sin acceso a datos: reciben el
 * catálogo versionado (campos, tablas y fórmulas de totales) y los valores ya leídos de las nóminas
 * definitivas. Nunca recalculan remuneraciones: solo clasifican, totalizan según el Suplemento y validan.
 */
export type LreGroup = 'IDENTIFICACION' | 'HABERES' | 'DESCUENTOS' | 'APORTES' | 'TOTALES';
export interface LreField { code: number; name: string; group: LreGroup | string; subgroup: string | null; type: string; size: number; required: boolean; table: string | null; decimal: boolean }
export interface LreTotalRule { sumGroup?: string; except?: number[]; sum?: number[]; minus?: number[] }
export interface LreCatalog {
  id: string; label: string;
  format: { delimiter: string; fileName: string; encoding: string; maxLength: number; header: string; unverified?: string[] };
  totals: Record<string, LreTotalRule>;
  fields: LreField[];
  tables: Record<string, Record<string, string>>;
}

/** Orden de presentación oficial de los cinco grupos (Manual de Usuarios, estructura del LRE). */
export const GROUP_ORDER: LreGroup[] = ['IDENTIFICACION', 'HABERES', 'APORTES', 'DESCUENTOS', 'TOTALES'];
export const GROUP_LABEL: Record<LreGroup, string> = { IDENTIFICACION: 'Identificación del trabajador', HABERES: 'Haberes', APORTES: 'Aportes del empleador', DESCUENTOS: 'Descuentos', TOTALES: 'Totales' };
export const SUBGROUP_LABEL: Record<string, string> = {
  IMPONIBLE_TRIBUTABLE: 'Imponibles y tributables', IMPONIBLE_NO_TRIBUTABLE: 'Imponibles y no tributables',
  NO_IMPONIBLE_NO_TRIBUTABLE: 'No imponibles y no tributables', NO_IMPONIBLE_TRIBUTABLE: 'No imponibles y tributables',
};

// ── Mapeo GPR → LRE ───────────────────────────────────────────────────────
export type Treatment = 'CODIGO' | 'CUOTA_SINDICAL' | 'INFORMATIVO' | 'PENDIENTE';
export interface MappingEntry { concept: string; treatment: Treatment; lreCode?: number; basis: string }

/**
 * Mapeo inicial PROPUESTO (versión 1, en BORRADOR: requiere aprobación de una persona distinta de quien
 * lo registre). Cada línea cita el criterio del Suplemento. Lo dudoso queda PENDIENTE: nunca se inventa
 * una columna ni se fuerza un código.
 */
export const DEFAULT_MAPPING: MappingEntry[] = [
  { concept: 'SUELDO_BASE', treatment: 'CODIGO', lreCode: 2101, basis: 'Sueldo (cód 2101)' },
  { concept: '1010', treatment: 'CODIGO', lreCode: 2102, basis: 'Sobresueldo: remuneración de horas extraordinarias (cód 2102)' },
  { concept: 'GRATIFICACION', treatment: 'CODIGO', lreCode: 2106, basis: 'Gratificación mensual (cód 2106); si se paga anual, corresponde 2122' },
  { concept: 'ASIGNACION_FAMILIAR', treatment: 'CODIGO', lreCode: 2311, basis: 'Asignación familiar legal (cód 2311), con cargas en 1111 y tramo en 1114' },
  { concept: 'ASIGNACION_FAMILIAR_RETROACTIVA', treatment: 'CODIGO', lreCode: 2311, basis: 'Asignación familiar legal pagada en el mes (cód 2311)' },
  { concept: 'COLACION', treatment: 'CODIGO', lreCode: 2301, basis: 'Colación (Art. 41) (cód 2301)' },
  { concept: 'MOVILIZACION', treatment: 'CODIGO', lreCode: 2302, basis: 'Movilización (Art. 41) (cód 2302)' },
  { concept: 'LICENCIA_MEDICA_SUBSIDIO_ANTICIPADO', treatment: 'CODIGO', lreCode: 2201, basis: 'Subsidio por incapacidad laboral pagado en el mes (cód 2201). Validar' },
  { concept: 'LICENCIA_MEDICA_DIAS', treatment: 'INFORMATIVO', basis: 'Línea informativa de días: alimenta cód 1116, no es un monto' },
  { concept: 'LICENCIA_MEDICA_SUBSIDIO_REFERENCIAL', treatment: 'INFORMATIVO', basis: 'Subsidio referencial pagado por la entidad, no por el empleador' },
  { concept: 'LICENCIA_MEDICA_AJUSTE', treatment: 'PENDIENTE', basis: 'Ajuste de remuneración por licencia: definir código según su naturaleza' },
  { concept: 'LICENCIA_MEDICA_CARENCIA', treatment: 'PENDIENTE', basis: 'Días de carencia pagados por el empleador: definir código' },
  { concept: 'LICENCIA_MEDICA_COMPLEMENTO_TOPE', treatment: 'PENDIENTE', basis: 'Complemento de subsidio por tope: definir código' },
  { concept: 'LICENCIA_MEDICA_APORTE_EMPLEADOR', treatment: 'PENDIENTE', basis: 'Aporte empresarial por licencia: definir código' },
  { concept: 'AFP', treatment: 'CODIGO', lreCode: 3141, basis: 'Cotización obligatoria: 10% más comisión de la AFP (cód 3141; Suplemento, art. 17 DL 3.500)' },
  { concept: 'AFP_COMISION', treatment: 'CODIGO', lreCode: 3141, basis: 'La comisión integra la cotización obligatoria (cód 3141)' },
  { concept: 'SALUD', treatment: 'CODIGO', lreCode: 3143, basis: 'Cotización obligatoria de salud 7% (cód 3143)' },
  { concept: 'SALUD_ADICIONAL', treatment: 'CODIGO', lreCode: 3144, basis: 'Cotización de salud que excede el 7% (cód 3144)' },
  { concept: 'AFC', treatment: 'CODIGO', lreCode: 3151, basis: 'Cotización AFC de cargo del trabajador (cód 3151)' },
  { concept: 'IMPUESTO_UNICO', treatment: 'CODIGO', lreCode: 3161, basis: 'Impuesto retenido por remuneraciones (cód 3161)' },
  { concept: 'APV_A', treatment: 'CODIGO', lreCode: 3155, basis: 'APV individual modalidad A (cód 3155)' },
  { concept: 'APV_B', treatment: 'CODIGO', lreCode: 3156, basis: 'APV individual modalidad B (cód 3156)' },
  { concept: 'AHORRO_VOLUNTARIO', treatment: 'CODIGO', lreCode: 3183, basis: 'Ahorro voluntario (cuenta 2) solicitado por el trabajador (cód 3183). Validar' },
  { concept: 'RJ_PENSION_ALIMENTOS', treatment: 'CODIGO', lreCode: 3186, basis: 'Pensiones de alimentos retenidas por resolución judicial (cód 3186)' },
  { concept: 'RJ_EMBARGO', treatment: 'PENDIENTE', basis: 'Embargo judicial: no tiene un código propio; definir criterio jurídico' },
  { concept: 'RJ_OTRA', treatment: 'PENDIENTE', basis: 'Otra orden judicial: definir criterio (p. ej. 3187 si es art. 59)' },
  { concept: 'SIN_*', treatment: 'CUOTA_SINDICAL', basis: 'Cuota sindical N (cód 3171 a 3180) según el orden del RUT sindical informado en 1171 a 1180' },
  { concept: 'AFC_EMPLEADOR', treatment: 'CODIGO', lreCode: 4151, basis: 'Aporte AFC del empleador (cód 4151)' },
  { concept: 'MUTUAL_BASICA', treatment: 'CODIGO', lreCode: 4152, basis: 'Aporte Ley 16.744 y Ley SANNA (cód 4152)' },
  { concept: 'MUTUAL_ADICIONAL', treatment: 'CODIGO', lreCode: 4152, basis: 'Aporte Ley 16.744 (cód 4152)' },
  { concept: 'MUTUAL_EXTRAORDINARIA', treatment: 'CODIGO', lreCode: 4152, basis: 'Aporte Ley 16.744 (cód 4152)' },
  { concept: 'MUTUAL_SANNA', treatment: 'CODIGO', lreCode: 4152, basis: 'Ley SANNA, que integra el cód 4152 según el Suplemento' },
  { concept: 'SIS_EMPLEADOR', treatment: 'CODIGO', lreCode: 4155, basis: 'Aporte del empleador al SIS (cód 4155)' },
  { concept: 'APORTE_21735_CCI', treatment: 'PENDIENTE', basis: 'Ley 21.735: la DT no publicó un código propio en el catálogo vigente (v8.0)' },
  { concept: 'APORTE_21735_CEV', treatment: 'PENDIENTE', basis: 'Ley 21.735: sin código propio en el catálogo vigente (v8.0)' },
  { concept: 'APORTE_21735_CRP', treatment: 'PENDIENTE', basis: 'Ley 21.735: sin código propio en el catálogo vigente (v8.0)' },
];

export function mappingFor(entries: MappingEntry[], concept: string): MappingEntry | null {
  return entries.find((e) => e.concept === concept) ?? (concept.startsWith('SIN_') ? entries.find((e) => e.concept === 'SIN_*') ?? null : null);
}

/** Problemas del mapeo frente al catálogo: códigos inexistentes, de identificación o de totales. */
export function mappingIssues(entries: MappingEntry[], cat: LreCatalog): string[] {
  const codes = new Map(cat.fields.map((f) => [f.code, f]));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (seen.has(e.concept)) out.push(`${e.concept}: concepto repetido`);
    seen.add(e.concept);
    if (!e.basis || e.basis.trim().length < 5) out.push(`${e.concept}: falta el fundamento`);
    if (e.treatment !== 'CODIGO') continue;
    const f = e.lreCode ? codes.get(e.lreCode) : undefined;
    if (!f) out.push(`${e.concept}: el código ${e.lreCode ?? '—'} no existe en el catálogo ${cat.id}`);
    else if (!['HABERES', 'DESCUENTOS', 'APORTES'].includes(f.group)) out.push(`${e.concept}: el código ${f.code} es de ${f.group}, no de montos`);
    else if (cat.totals[String(f.code)]) out.push(`${e.concept}: ${f.code} es un total calculado`);
  }
  return out;
}

// ── Formatos ──────────────────────────────────────────────────────────────
/** RUT sin puntos, con guion y dígito verificador (entre 9 y 10 caracteres). null si no es válido. */
export function lreRut(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.replace(/[.\s]/g, '').toUpperCase();
  const m = /^0*(\d{1,8})-?([\dK])$/.exec(s);
  if (!m) return null;
  const body = m[1];
  let sum = 0, mul = 2;
  for (let i = body.length - 1; i >= 0; i--) { sum += Number(body[i]) * mul; mul = mul === 7 ? 2 : mul + 1; }
  const r = 11 - (sum % 11);
  const dv = r === 11 ? '0' : r === 10 ? 'K' : String(r);
  if (dv !== m[2]) return null;
  const out = `${body}-${dv}`;
  return out.length >= 9 && out.length <= 10 ? out : null;
}
export const dmy = (day: string | null | undefined) => (day && /^\d{4}-\d{2}-\d{2}/.test(day) ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
export const lastDay = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
export const periodCode = (year: number, month: number) => `${year}${String(month).padStart(2, '0')}`;

/** Normaliza nombres de instituciones para encontrarlas en las tablas oficiales (sin tildes ni mayúsculas). */
export const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export function tableCodeByName(table: Record<string, string>, name: string | null | undefined): string | null {
  if (!name) return null;
  const n = norm(name).replace(/^(afp|isapre|caja de compensacion|ccaf|mutual de seguridad|mutual)\s+/, '');
  // Comparación sin espacios ni tildes («PlanVital» = «Plan Vital», «Nueva Masvida» = «Nueva Más Vida»).
  const c = n.replace(/ /g, '');
  const hit = Object.entries(table).find(([, g]) => { const ng = norm(g).replace(/^isapre de /, '').replace(/ /g, ''); return ng === c || (c.length >= 4 && (c.includes(ng) || ng.includes(c))); });
  return hit ? hit[0] : null;
}

/** Causal de término de GPR (Finiquitos) → código de la Tabla N°1. null si no tiene equivalente oficial. */
export function causeCode(gprCause: string | null | undefined): number | null {
  if (!gprCause) return null;
  const c = gprCause.toUpperCase().replace(/^CAUSAL:/, '');
  const T: Record<string, number> = { '159_1': 3, '159_2': 4, '159_3': 5, '159_4': 6, '159_5': 7, '159_6': 8, '160_1_A': 24, '160_1_B': 25, '160_1_C': 26, '160_1_D': 27, '160_1_E': 28, '160_1_F': 29, '160_2': 11, '160_3': 12, '160_4': 13, '160_5': 14, '160_6': 15, '160_7': 16, '161_1': 18, '161_2': 19, '163_BIS': 20 };
  return T[c] ?? null;
}

/** Tipo de jornada (Tabla N°6) desde los antecedentes del contrato. */
export function workdayCode(weeklyHours: number | null, exemptArt22: boolean): { code: number; derived: string } {
  if (exemptArt22) return { code: 701, derived: 'excluido de la limitación de jornada (art. 22 inc. 2°)' };
  if (weeklyHours !== null && weeklyHours > 0 && weeklyHours <= 30) return { code: 201, derived: `jornada parcial de ${weeklyHours} h (art. 40 bis)` };
  return { code: 101, derived: weeklyHours ? `jornada ordinaria de ${weeklyHours} h` : 'jornada ordinaria (sin horas registradas)' };
}

// ── Totales (Suplemento, Cód 5xxx) ────────────────────────────────────────
export type Values = Record<number, number>;
export function computeTotals(values: Values, cat: LreCatalog): Values {
  const out: Values = { ...values };
  const v = (c: number) => out[c] ?? 0;
  const order = ['5210', '5220', '5230', '5240', '5201', '5301', '5361', '5362', '5341', '5302', '5410', '5501', '5502', '5564', '5565'];
  for (const k of order) {
    const r = cat.totals[k];
    if (!r) continue;
    let t = 0;
    if (r.sumGroup) for (const [c, a] of Object.entries(values)) { const n = Number(c); if (String(n).startsWith(r.sumGroup) && String(n).length === 4 && !(r.except ?? []).includes(n)) t += a; }
    if (r.sum) t = r.sum.reduce((s, c) => s + v(c), 0);
    if (r.minus) t = v(r.minus[0]) - r.minus.slice(1).reduce((s, c) => s + v(c), 0);
    out[Number(k)] = t;
  }
  return out;
}

// ── Validación de una fila (validaciones de forma del Manual, 7.1, y fondo propias) ──
export interface Issue { level: 'ERROR' | 'ADVERTENCIA'; code: number | null; message: string }
export function validateRow(row: Record<number, string | number | null | undefined>, cat: LreCatalog): Issue[] {
  const out: Issue[] = [];
  const max = cat.format.maxLength;
  for (const f of cat.fields) {
    const raw = row[f.code];
    const empty = raw === null || raw === undefined || raw === '';
    if (empty) { if (f.required) out.push({ level: 'ERROR', code: f.code, message: `${f.name}: dato obligatorio sin informar` }); continue; }
    const s = String(raw);
    if (s.length > max || s.length > Math.max(f.size, 1) + (f.decimal ? 3 : 0)) out.push({ level: 'ERROR', code: f.code, message: `${f.name}: largo ${s.length} excede el máximo (${f.size})` });
    if (f.code === 1101 || (f.code >= 1171 && f.code <= 1180)) { if (lreRut(s) !== s) out.push({ level: 'ERROR', code: f.code, message: `${f.name}: RUT inválido (formato 12345678-9, sin puntos)` }); continue; }
    if (f.type === 'date') { if (!/^\d{2}\/\d{2}\/\d{4}$/.test(s)) out.push({ level: 'ERROR', code: f.code, message: `${f.name}: fecha con formato dd/mm/aaaa` }); continue; }
    if (f.table) { if (!(s in (cat.tables[f.table] ?? {}))) out.push({ level: 'ERROR', code: f.code, message: `${f.name}: el valor ${s} no está en la tabla oficial ${f.table}` }); continue; }
    if (f.decimal) { if (!/^\d+(,\d+)?$/.test(s)) out.push({ level: 'ERROR', code: f.code, message: `${f.name}: número no válido (decimales con coma)` }); continue; }
    if (!/^\d+$/.test(s)) out.push({ level: 'ERROR', code: f.code, message: `${f.name}: debe ser un entero positivo o cero (valor ${s})` });
  }
  if (row[1103] && !row[1104]) out.push({ level: 'ERROR', code: 1104, message: 'Hay fecha de término del contrato (1103) sin causal (1104)' });
  if (row[1104] && !row[1103]) out.push({ level: 'ERROR', code: 1103, message: 'Hay causal de término (1104) sin fecha de término (1103)' });
  for (let i = 1; i <= 10; i++) if (Number(row[3170 + i] ?? 0) > 0 && !row[1170 + i]) out.push({ level: 'ERROR', code: 1170 + i, message: `Cuota sindical ${i} (${3170 + i}) sin el RUT de la organización (${1170 + i})` });
  return out;
}

// ── Archivo CSV/TXT ───────────────────────────────────────────────────────
export const headerOf = (f: LreField, cat: LreCatalog) => cat.format.header.replace('{nombre}', f.name).replace('{codigo}', String(f.code));
const cell = (v: string | number | null | undefined) => (v === null || v === undefined ? '' : String(v));
export function buildLreFile(rows: Array<Record<number, string | number | null | undefined>>, cat: LreCatalog): string {
  const d = cat.format.delimiter;
  const lines = [cat.fields.map((f) => headerOf(f, cat)).join(d), ...rows.map((r) => cat.fields.map((f) => cell(r[f.code])).join(d))];
  return lines.join('\r\n') + '\r\n';
}
/** Codificación ANSI (Windows-1252) exigida por las validaciones de fondo. Falla ante caracteres no representables. */
export function encodeAnsi(text: string): Buffer {
  const bad = [...text].find((ch) => ch.charCodeAt(0) > 0xff);
  if (bad) throw new Error(`Carácter no representable en ANSI: ${bad}`);
  return Buffer.from(text, 'latin1');
}
export function lreFileName(employerRut: string, year: number, month: number, ext: 'csv' | 'txt', cat: LreCatalog) {
  const rut = (lreRut(employerRut) ?? employerRut).replace('-', '');
  return `${cat.format.fileName.replace('{rut}', rut).replace('{aaaamm}', periodCode(year, month))}.${ext}`;
}

/** Monto LRE: entero (pesos). Los decimales de GPR se redondean y se informan. */
export function toLreAmount(amount: number): { value: number; rounded: boolean } {
  const value = Math.round(amount);
  return { value, rounded: Math.abs(value - amount) > 0.000001 };
}
