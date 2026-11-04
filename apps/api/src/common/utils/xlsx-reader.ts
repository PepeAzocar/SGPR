import { inflateRawSync } from 'node:zlib';

/**
 * Lector mínimo de libros Excel (.xlsx, Office Open XML) sin dependencias: lee una hoja como
 * matriz de celdas (texto o número). Complementa a xlsx.ts (escritura). Soporta cadenas
 * compartidas, cadenas en línea, números, booleanos y fórmulas con valor calculado.
 */
export type ReadCell = string | number | null;

function entries(buf: Buffer): Map<string, Buffer> {
  // Fin del directorio central (EOCD), buscado desde el final.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('El archivo no es un Excel .xlsx válido (zip sin directorio central)');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Directorio central del .xlsx dañado');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8');
    const lnlen = buf.readUInt16LE(local + 26), lelen = buf.readUInt16LE(local + 28);
    const data = buf.subarray(local + 30 + lnlen + lelen, local + 30 + lnlen + lelen + csize);
    out.set(name, method === 0 ? Buffer.from(data) : method === 8 ? inflateRawSync(data) : Buffer.alloc(0));
    p += 46 + nlen + elen + clen;
  }
  return out;
}

const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d))).replace(/&amp;/g, '&');
const texts = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescape(m[1])).join('');
const colIndex = (ref: string) => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };

/** Hojas del libro (nombre y ruta interna) en el orden del libro. */
function sheetPaths(files: Map<string, Buffer>): Array<{ name: string; path: string }> {
  const wb = files.get('xl/workbook.xml')?.toString('utf8') ?? '';
  const rels = files.get('xl/_rels/workbook.xml.rels')?.toString('utf8') ?? '';
  const target = new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [/Id="([^"]+)"/.exec(m[0])?.[1], /Target="([^"]+)"/.exec(m[0])?.[1]]));
  return [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => {
    const name = unescape(/name="([^"]*)"/.exec(m[0])?.[1] ?? '');
    const rid = /r:id="([^"]+)"/.exec(m[0])?.[1];
    const t = (rid && target.get(rid)) || '';
    return { name, path: t.startsWith('/') ? t.slice(1) : `xl/${t.replace(/^\.\//, '')}` };
  });
}

/** Lee la hoja N (1 = primera) como filas de celdas; las celdas vacías intermedias quedan en null. */
export function readSheet(buf: Buffer, sheet = 1): { sheetName: string; rows: ReadCell[][] } {
  const files = entries(buf);
  const sheets = sheetPaths(files);
  const s = sheets[sheet - 1];
  if (!s) throw new Error(`El libro no tiene la hoja ${sheet} (tiene ${sheets.length})`);
  const xml = files.get(s.path)?.toString('utf8');
  if (!xml) throw new Error(`No se encontró la hoja ${s.name} en el archivo`);
  const sst = [...(files.get('xl/sharedStrings.xml')?.toString('utf8') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]));
  const rows: ReadCell[][] = [];
  for (const rm of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g)) {
    const rAttr = /\br="(\d+)"/.exec(rm[1] ?? rm[3] ?? '')?.[1];
    const r = rAttr ? Number(rAttr) - 1 : rows.length;
    const cells: ReadCell[] = [];
    for (const cm of (rm[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1], body = cm[2] ?? '';
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      const t = /\bt="([^"]+)"/.exec(attrs)?.[1];
      const ci = ref ? colIndex(ref) : cells.length;
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let val: ReadCell = null;
      if (t === 's') val = v !== undefined ? sst[Number(v)] ?? null : null;
      else if (t === 'inlineStr') val = texts(body);
      else if (t === 'str' || t === 'e') val = v !== undefined ? unescape(v) : null;
      else if (t === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
      else if (v !== undefined && v !== '') val = Number.isFinite(Number(v)) ? Number(v) : unescape(v);
      while (cells.length < ci) cells.push(null);
      cells[ci] = typeof val === 'string' && val.trim() === '' ? null : val;
    }
    while (rows.length < r) rows.push([]);
    rows[r] = cells;
  }
  return { sheetName: s.name, rows };
}

/** Fecha serial de Excel (sistema 1900) a AAAA-MM-DD. */
export function excelDate(serial: number): string {
  return new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000).toISOString().slice(0, 10);
}
