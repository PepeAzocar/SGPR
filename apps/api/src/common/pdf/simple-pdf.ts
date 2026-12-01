/**
 * Generador PDF mínimo, sin dependencias (GPR-GD). Produce documentos de texto tamaño carta
 * (612×792 pt) con Helvetica / Helvetica-Bold y codificación WinAnsi (tildes y ñ del español).
 *
 * Determinista: el mismo contenido produce exactamente los mismos bytes (sin fechas de creación ni
 * identificadores aleatorios), de modo que el SHA-256 de un documento generado es reproducible.
 * Una marca de agua opcional identifica las simulaciones en todas las páginas. LOGO-01: logotipo corporativo opcional
 * en la primera página (proporciones originales; JPEG sin recomprimir, PNG sin pérdida).
 */
import { toPdfImage } from './pdf-image.js';

export interface PdfLine {
  text: string;
  bold?: boolean;
  size?: number;
  /** Espacio adicional antes de la línea (pt). */
  gap?: number;
  align?: 'left' | 'right';
}

export interface PdfInput {
  title: string;
  lines: Array<PdfLine | string>;
  /** Texto al pie de cada página (además de "Página n de N"). */
  footer?: string;
  /** Marca de agua diagonal en todas las páginas (p. ej. simulaciones sin validez). */
  watermark?: string;
  /** Identificación documental en el encabezado de cada página (número, versión, trazabilidad). */
  header?: string;
  /** LOGO-01: logotipo corporativo de la empresa (encabezado de la primera página). */
  logo?: { mimeType: string; data: Buffer } | null;
}
const LOGO_MAX_H = 44, LOGO_MAX_W = 150;
/** Tamaño del logotipo en el documento conservando su proporción. */
export function logoBox(w: number, h: number) { const k = Math.min(LOGO_MAX_H / h, LOGO_MAX_W / w); return { w: w * k, h: h * k }; }

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 56;
const DEFAULT_SIZE = 10;

/** WinAnsi ≈ Latin-1 para los caracteres del español; lo que no se puede representar se reemplaza. */
function toWinAnsi(text: string): string {
  const map: Record<string, string> = { '\u2013': '-', '\u2014': '-', '\u2018': "'", '\u2019': "'", '\u201c': '"', '\u201d': '"', '\u2026': '...', '\u2022': '-', '\u00a0': ' ', '\u2192': '->', '\u2265': '>=', '\u2264': '<=', '\u00d7': 'x' };
  let out = '';
  for (const ch of text.normalize('NFC')) {
    const mapped = map[ch];
    if (mapped !== undefined) { out += mapped; continue; }
    const code = ch.codePointAt(0)!;
    out += code < 256 ? ch : '?';
  }
  return out;
}

function escapePdf(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)').replace(/[\r\n\t]/g, ' ');
}

/** Ancho aproximado de Helvetica (promedio por carácter) para el ajuste de línea. */
function wrap(text: string, size: number, bold: boolean): string[] {
  const usable = PAGE_W - 2 * MARGIN;
  const charW = size * (bold ? 0.56 : 0.5);
  const max = Math.max(10, Math.floor(usable / charW));
  const out: string[] = [];
  for (const paragraph of text.split('\n')) {
    if (paragraph.length <= max) { out.push(paragraph); continue; }
    let line = '';
    for (const word of paragraph.split(/\s+/)) {
      if (!word) continue;
      if (word.length > max) {
        if (line) { out.push(line); line = ''; }
        for (let i = 0; i < word.length; i += max) out.push(word.slice(i, i + max));
        continue;
      }
      if ((line ? line.length + 1 : 0) + word.length > max) { out.push(line); line = word; }
      else line = line ? `${line} ${word}` : word;
    }
    if (line) out.push(line);
  }
  return out;
}

interface Placed { text: string; bold: boolean; size: number; y: number; align: 'left' | 'right' }

function layout(input: PdfInput, reserve = 0): Placed[][] {
  const pages: Placed[][] = [[]];
  let y = PAGE_H - MARGIN - reserve;
  const bottom = MARGIN + 30;
  const push = (text: string, bold: boolean, size: number, gap: number, align: 'left' | 'right') => {
    const lead = size * 1.35;
    if (y - gap - lead < bottom) { pages.push([]); y = PAGE_H - MARGIN; gap = 0; }
    y -= gap + lead;
    pages[pages.length - 1].push({ text, bold, size, y, align });
  };
  push(input.title, true, 14, 0, 'left');
  y -= 6;
  for (const raw of input.lines) {
    const line: PdfLine = typeof raw === 'string' ? { text: raw } : raw;
    const size = line.size ?? DEFAULT_SIZE;
    const bold = !!line.bold;
    const parts = wrap(toWinAnsi(line.text), size, bold);
    parts.forEach((p, i) => push(p, bold, size, i === 0 ? line.gap ?? 0 : 0, line.align ?? 'left'));
    if (!parts.length) push('', bold, size, line.gap ?? 0, 'left');
  }
  return pages;
}

export function buildPdf(input: PdfInput): Buffer {
  const img = input.logo ? toPdfImage(input.logo.mimeType, input.logo.data) : null;
  const box = img ? logoBox(img.width, img.height) : null;
  const pages = layout({ ...input, title: toWinAnsi(input.title) }, box ? box.h + 10 : 0);
  const objects: string[] = [];
  const add = (body: string) => { objects.push(body); return objects.length; };
  // Objetos binarios (imagen) se escriben en latin1 byte a byte.
  const addStream = (dict: string, bytes: Buffer) => add(`<< ${dict} /Length ${bytes.length} >>\nstream\n${bytes.toString('latin1')}\nendstream`);

  const catalogId = add('');
  const pagesId = add('');
  const fontRegular = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const fontBold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const kids: number[] = [];
  const footer = input.footer ? toWinAnsi(input.footer) : '';
  const header = input.header ? toWinAnsi(input.header) : '';
  const watermark = input.watermark ? toWinAnsi(input.watermark) : '';
  let logoRef = 0;
  if (img) {
    const smask = img.alpha ? addStream(`/Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`, img.alpha) : 0;
    logoRef = addStream(`/Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /${img.colorSpace} /BitsPerComponent 8 /Filter /${img.filter}${smask ? ` /SMask ${smask} 0 R` : ''}`, img.data);
  }

  pages.forEach((placed, index) => {
    let stream = '';
    if (watermark) {
      // Diagonal, gris claro, detrás del texto.
      stream += `q 0.82 g BT /F2 34 Tf 0.7071 0.7071 -0.7071 0.7071 110 160 Tm (${escapePdf(watermark)}) Tj ET Q\n`;
    }
    if (logoRef && box && index === 0) stream += `q ${box.w.toFixed(2)} 0 0 ${box.h.toFixed(2)} ${MARGIN} ${(PAGE_H - MARGIN - box.h).toFixed(2)} cm /Im1 Do Q\n`;
    for (const p of placed) {
      const x = p.align === 'right' ? PAGE_W - MARGIN - p.text.length * p.size * 0.5 : MARGIN;
      stream += `BT /${p.bold ? 'F2' : 'F1'} ${p.size} Tf ${x.toFixed(2)} ${p.y.toFixed(2)} Td (${escapePdf(p.text)}) Tj ET\n`;
    }
    const pageLabel = `Pagina ${index + 1} de ${pages.length}`;
    if (header) stream += `BT /F2 8 Tf ${MARGIN} ${PAGE_H - MARGIN + 22} Td (${escapePdf(header)}) Tj ET
0.6 w ${MARGIN} ${PAGE_H - MARGIN + 16} m ${PAGE_W - MARGIN} ${PAGE_H - MARGIN + 16} l S
`;
    if (footer) stream += `BT /F1 8 Tf ${MARGIN} ${MARGIN - 16} Td (${escapePdf(footer)}) Tj ET\n`;
    stream += `BT /F1 8 Tf ${PAGE_W - MARGIN - pageLabel.length * 4} ${MARGIN - 16} Td (${escapePdf(pageLabel)}) Tj ET\n`;
    const content = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}endstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R >>${logoRef && index === 0 ? ` /XObject << /Im1 ${logoRef} 0 R >>` : ''} >> /Contents ${content} 0 R >>`));
  });
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

  let pdf = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) pdf += `${String(o).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info << /Title (${escapePdf(toWinAnsi(input.title))}) /Producer (GPR-GD) >> >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

/** Texto plano a partir del HTML de las plantillas contractuales (párrafos, títulos, listas, tablas). */
export function htmlToText(html: string): string {
  const entities: Record<string, string> = { '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&aacute;': 'á', '&eacute;': 'é', '&iacute;': 'í', '&oacute;': 'ó', '&uacute;': 'ú', '&ntilde;': 'ñ', '&Aacute;': 'Á', '&Eacute;': 'É', '&Iacute;': 'Í', '&Oacute;': 'Ó', '&Uacute;': 'Ú', '&Ntilde;': 'Ñ', '&deg;': '°', '&ordm;': 'º' };
  return html
    .replace(/\r?\n/g, ' ')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '- ')
    .replace(/<\s*(ul|ol)[^>]*>/gi, '\n')
    .replace(/<\s*\/\s*(p|div|h[1-6]|li|tr|table|ul|ol|section)\s*>/gi, '\n')
    .replace(/<\s*\/\s*t[dh]\s*>/gi, '  ')
    .replace(/<[^>]+>/g, '')
    .replace(/&[a-zA-Z#0-9]+;/g, (e) => entities[e] ?? (e.startsWith('&#') ? String.fromCodePoint(Number(e.slice(2, -1))) : e))
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
