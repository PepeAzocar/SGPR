import { Prisma } from '../../generated/prisma/client.js';
import { cleanRut } from '../validators/rut.util.js';

/**
 * Generador de archivos técnicos parametrizables (bancos y declaraciones). El formato nunca se supone: se describe
 * en una especificación versionada. Un valor que no cabe o no se puede codificar es un error, jamás se trunca.
 */
export type FieldType = 'TEXT' | 'NUMBER' | 'DATE';
export interface LayoutField {
  name: string;
  /** Valor: `row.x`, `ctx.x`, `count`, `seq` o `sum:x`. Excluyente con `constant`. */
  source?: string;
  constant?: string;
  type: FieldType;
  length?: number;
  required?: boolean;
  pad?: 'LEFT' | 'RIGHT';
  padChar?: string;
  decimals?: number;
  dateFormat?: string;
  /** Tabla de equivalencias a aplicar (p. ej. `bank`, `accountType`). */
  equivalence?: string;
  rutPart?: 'FULL' | 'BODY' | 'DV' | 'NODASH';
}
export interface LayoutSpec {
  kind: 'DELIMITED' | 'FIXED';
  encoding: 'utf8' | 'latin1' | 'ascii';
  separator?: string;
  lineEnding: 'CRLF' | 'LF';
  dateFormat: string;
  fileNamePattern: string;
  extension: string;
  header?: LayoutField[];
  detail: LayoutField[];
  footer?: LayoutField[];
  equivalences?: Record<string, Record<string, string>>;
}
export type Values = Record<string, unknown>;

const SECTIONS = ['header', 'detail', 'footer'] as const;
const canEncode = (s: string, enc: LayoutSpec['encoding']) => (enc === 'utf8' ? true : [...s].every((c) => c.codePointAt(0)! <= (enc === 'ascii' ? 127 : 255)));

export function specErrors(spec: Partial<LayoutSpec> | null | undefined): string[] {
  if (!spec || typeof spec !== 'object') return ['Falta la especificación'];
  const e: string[] = [];
  if (spec.kind !== 'DELIMITED' && spec.kind !== 'FIXED') e.push('Indique si el archivo es delimitado o de ancho fijo');
  if (!['utf8', 'latin1', 'ascii'].includes(spec.encoding ?? '')) e.push('Codificación no soportada');
  if (spec.kind === 'DELIMITED' && !spec.separator) e.push('Falta el separador');
  if (!['CRLF', 'LF'].includes(spec.lineEnding ?? '')) e.push('Fin de línea no válido');
  if (!spec.dateFormat) e.push('Falta el formato de fecha');
  if (!spec.fileNamePattern || /[\\/]|\.\./.test(spec.fileNamePattern)) e.push('Nombre de archivo no válido');
  if (!spec.extension || !/^[A-Za-z0-9]{1,6}$/.test(spec.extension)) e.push('Extensión no válida');
  if (!spec.detail?.length) e.push('El detalle debe tener al menos un campo');
  for (const s of SECTIONS) for (const f of spec[s] ?? []) {
    const where = `${s}.${f.name || '?'}`;
    if (!f.name) e.push(`${where}: falta el nombre`);
    if (!['TEXT', 'NUMBER', 'DATE'].includes(f.type)) e.push(`${where}: tipo no válido`);
    if ((f.source === undefined) === (f.constant === undefined)) e.push(`${where}: indique origen o valor constante`);
    if (spec.kind === 'FIXED' && !(Number(f.length) > 0)) e.push(`${where}: el ancho fijo exige longitud`);
    if (f.equivalence && !spec.equivalences?.[f.equivalence]) e.push(`${where}: falta la tabla de equivalencias ${f.equivalence}`);
  }
  return e;
}

export function formatDate(day: string, format: string) {
  const [y, m, d] = day.slice(0, 10).split('-');
  return format.replace('yyyy', y).replace('yy', y.slice(2)).replace('MM', m).replace('dd', d);
}

function rutValue(v: string, part: LayoutField['rutPart']) {
  const clean = cleanRut(v), [body, dv] = clean.split('-');
  return part === 'BODY' ? body : part === 'DV' ? dv : part === 'NODASH' ? `${body}${dv}` : clean;
}

function resolve(f: LayoutField, spec: LayoutSpec, row: Values | null, ctx: Values, rows: Values[], seq: number): unknown {
  if (f.constant !== undefined) return f.constant;
  const s = f.source!;
  if (s === 'count') return rows.length;
  if (s === 'seq') return seq;
  if (s.startsWith('sum:')) return rows.reduce<Prisma.Decimal>((t, r) => t.plus(String(r[s.slice(4)] ?? 0)), new Prisma.Decimal(0)).toString();
  if (s.startsWith('ctx.')) return ctx[s.slice(4)];
  if (s.startsWith('row.') && row) return row[s.slice(4)];
  return undefined;
}

function cell(f: LayoutField, spec: LayoutSpec, raw: unknown, where: string, errors: string[]) {
  let v = raw === null || raw === undefined ? '' : String(raw);
  if (v === '') {
    if (f.required) errors.push(`${where}: campo ${f.name} obligatorio sin valor`);
  } else if (f.equivalence) {
    const mapped = spec.equivalences?.[f.equivalence]?.[v];
    if (mapped === undefined) errors.push(`${where}: ${f.name} sin equivalencia para el código ${v}`);
    v = mapped ?? '';
  }
  if (v !== '' && f.rutPart) v = rutValue(v, f.rutPart);
  if (v !== '' && f.type === 'NUMBER') {
    let n: Prisma.Decimal | null = null;
    try { n = new Prisma.Decimal(v); } catch { errors.push(`${where}: ${f.name} no es numérico`); }
    if (n) v = n.toFixed(f.decimals ?? 0).replace('.', '');
  }
  if (v !== '' && f.type === 'DATE') v = formatDate(v, f.dateFormat ?? spec.dateFormat);
  if (f.length && v.length > f.length) errors.push(`${where}: ${f.name} excede ${f.length} posiciones`);
  if (!canEncode(v, spec.encoding)) errors.push(`${where}: ${f.name} tiene caracteres no representables en ${spec.encoding}`);
  if (spec.kind === 'DELIMITED' && spec.separator && v.includes(spec.separator)) errors.push(`${where}: ${f.name} contiene el separador`);
  if (f.length && (spec.kind === 'FIXED' || f.pad)) {
    const char = f.padChar ?? (f.type === 'NUMBER' ? '0' : ' ');
    v = (f.pad ?? (f.type === 'NUMBER' ? 'LEFT' : 'RIGHT')) === 'LEFT' ? v.padStart(f.length, char) : v.padEnd(f.length, char);
  }
  return v;
}

export function renderFile(spec: LayoutSpec, ctx: Values, rows: Values[]): { content: Buffer; fileName: string; errors: string[] } {
  const errors = specErrors(spec);
  const lines: string[] = [];
  const line = (fields: LayoutField[], row: Values | null, seq: number, where: string) => {
    const cells = fields.map((f) => cell(f, spec, resolve(f, spec, row, ctx, rows, seq), where, errors));
    lines.push(cells.join(spec.kind === 'DELIMITED' ? spec.separator! : ''));
  };
  if (!errors.length) {
    if (spec.header?.length) line(spec.header, null, 0, 'cabecera');
    rows.forEach((r, i) => line(spec.detail, r, i + 1, `registro ${i + 1}`));
    if (spec.footer?.length) line(spec.footer, null, rows.length + 1, 'registro final');
  }
  const eol = spec.lineEnding === 'CRLF' ? '\r\n' : '\n';
  const content = Buffer.from(lines.length ? lines.join(eol) + eol : '', spec.encoding === 'ascii' ? 'latin1' : spec.encoding);
  const base = (spec.fileNamePattern ?? '').replace(/\{(\w+)(?::([^}]+))?\}/g, (_m, k: string, fmt?: string) => (fmt ? formatDate(String(ctx[k] ?? ''), fmt) : String(ctx[k] ?? '')));
  return { content, fileName: `${base}.${spec.extension}`, errors };
}
