import { jsPDF } from 'jspdf';
import { activeCompanyId, loadCompanyLogo, LOGO_ALIAS, LOGO_COMPRESSION } from './companyLogo';

/**
 * PDF-01 — Generador común de informes de listado (mantenedores y listados de personas). Dos formatos:
 *  - «resumen»: tabla con altura de fila según el contenido, ajuste de texto dentro de cada celda, anchos
 *    proporcionales al contenido, encabezado repetido en cada página y continuación controlada de un
 *    registro que no cabe en una página;
 *  - «detalle»: una ficha por registro con todos los campos (descripciones, competencias, requisitos…).
 * Membrete con empresa activa, mantenedor, fecha y hora de generación, total de registros y filtros;
 * pie con numeración «Página n de m». Paleta corporativa GPR sobre fondo claro (apta para imprimir).
 */
export interface PdfColumn {
  header: string;
  /** Peso relativo opcional del ancho (si se omite se calcula según el contenido). */
  width?: number;
  accessor: (row: unknown) => string;
}

export interface ListPdfOptions {
  /** Nombre de la empresa activa. */
  company?: string | null;
  /** LOGO-01: logotipo corporativo de la empresa (primera página); undefined = el de la empresa activa, null = sin logotipo. */
  logo?: { data: string; width: number; height: number; format?: 'PNG' | 'JPEG' } | null;
  /** Filtros aplicados, ya redactados («Estado: Activos»). */
  filters?: string[];
  /** Formato del informe (por defecto «resumen»). */
  mode?: 'resumen' | 'detalle';
  /** Campos de la ficha (modo detalle); por defecto, las columnas. */
  detailFields?: PdfColumn[];
  /** Título de cada ficha (modo detalle). */
  recordTitle?: (row: unknown, index: number) => string;
  /** Orientación forzada; por defecto se elige según columnas y contenido. */
  orientation?: 'portrait' | 'landscape';
  fileName?: string;
  /** Fecha de emisión (pruebas). */
  now?: Date;
}

type RGB = [number, number, number];
const GRAPHITE: RGB = [16, 21, 20]; // #101514
const MINERAL: RGB = [38, 51, 47]; // #26332F
const SOFT: RGB = [206, 234, 196]; // #CEEAC4
const IVORY: RGB = [220, 213, 197]; // #DCD5C5
const NATURAL: RGB = [241, 246, 241]; // #F1F6F1
const MUTED: RGB = [92, 104, 100];

const M = 36; // margen uniforme (pt)
const HEADER_BOTTOM_GAP = 10;
const FOOTER_H = 24;
const FONT = 8.5;
const LINE = FONT * 1.28;
const PAD_X = 4;
const PAD_Y = 3.5;

/** Texto compatible con la fuente estándar del PDF (WinAnsi): sin flechas, rayas, comillas tipográficas ni emojis. */
export const pdfSafe = (s: string) => s
  .replace(/[→⇒]/g, '>').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...')
  .replace(/[   ]/g, ' ').replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(/[^\n -ÿ]/g, '');

/** Estados y valores técnicos frecuentes, en español (solo si la celda es exactamente el código). */
const TECH: Record<string, string> = {
  ACTIVE: 'Activo', INACTIVE: 'Inactivo', PENDING: 'Pendiente', APPROVED: 'Aprobado', REJECTED: 'Rechazado', DRAFT: 'Borrador',
  CANCELLED: 'Anulado', CANCELED: 'Anulado', TERMINATED: 'Terminado', CLOSED: 'Cerrado', OPEN: 'Abierto', SUSPENDED: 'Suspendido',
  EXPIRED: 'Vencido', ARCHIVED: 'Archivado', VALIDATED: 'Validado', PAID: 'Pagado', POSTED: 'Contabilizado', REVERSED: 'Reversado',
  MENSUAL: 'Mensual', ANUAL: 'Anual', HORA: 'Por hora', INDIVIDUAL: 'Individual', MULTIPLE: 'Múltiple', COMPARTIDA: 'Compartida',
  true: 'Sí', false: 'No',
};
export const translateTech = (v: string) => TECH[v.trim()] ?? v;

const two = (n: number) => String(n).padStart(2, '0');
const issued = (d: Date) => `${two(d.getDate())}-${two(d.getMonth() + 1)}-${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}`;
const clean = (v: unknown) => {
  const t = v == null ? '' : pdfSafe(translateTech(String(v))).trim();
  return t === '' ? '-' : t;
};

function fileNameOf(title: string, mode: string) {
  const base = title.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'informe';
  return `${base}${mode === 'detalle' ? '-detalle' : ''}.pdf`;
}

/** Ancho de columnas: mínimo = palabra más larga (acotada), deseado = texto completo (acotado); el resto se reparte. */
function measure(doc: jsPDF, headers: string[], cells: string[][]) {
  const n = headers.length;
  const minW: number[] = [], wantW: number[] = [], meanW: number[] = [];
  doc.setFontSize(FONT);
  for (let c = 0; c < n; c++) {
    doc.setFont('helvetica', 'bold');
    let longestWord = Math.max(...headers[c].split(/\s+/).map((w) => doc.getTextWidth(w)));
    let want = doc.getTextWidth(headers[c]);
    let total = 0;
    doc.setFont('helvetica', 'normal');
    for (const row of cells) {
      const t = row[c];
      for (const w of t.split(/\s+/)) longestWord = Math.max(longestWord, doc.getTextWidth(w));
      const widths = t.split('\n').map((l) => doc.getTextWidth(l));
      want = Math.max(want, ...widths);
      total += widths.reduce((a, b) => a + b, 0);
    }
    minW.push(Math.min(longestWord, 110) + 2 * PAD_X + 2);
    wantW.push(Math.max(want, longestWord) + 2 * PAD_X + 2);
    meanW.push(cells.length ? total / cells.length : want);
  }
  return { minW, wantW, meanW };
}

/**
 * Anchos de columna: cada columna parte de su mínimo (la palabra más larga, acotada) y el espacio restante se
 * reparte según el volumen medio de texto de la columna, sin superar el ancho que necesita su texto más largo.
 */
function columnWidths(doc: jsPDF, headers: string[], cells: string[][], usable: number, weights: (number | undefined)[]) {
  if (weights.every((w) => typeof w === 'number' && w > 0)) {
    const total = weights.reduce<number>((a, w) => a + (w ?? 0), 0);
    return weights.map((w) => ((w ?? 0) / total) * usable);
  }
  const { minW, wantW, meanW } = measure(doc, headers, cells);
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  if (sum(wantW) <= usable) return wantW.map((w) => (w / sum(wantW)) * usable);
  if (sum(minW) >= usable) return minW.map((w) => (w / sum(minW)) * usable);
  const out = [...minW];
  const demand = meanW.map((m, i) => Math.sqrt(Math.max(1, m - minW[i] + 1)));
  for (let pass = 0; pass < headers.length; pass++) {
    const left = usable - sum(out);
    const open = out.map((w, i) => (w < wantW[i] - 0.5 ? i : -1)).filter((i) => i >= 0);
    if (left < 0.5 || !open.length) break;
    const dsum = open.reduce((a, i) => a + demand[i], 0);
    for (const i of open) out[i] = Math.min(wantW[i], out[i] + (demand[i] / dsum) * left);
  }
  const rest = usable - sum(out);
  return rest > 0.5 ? out.map((w) => w + (w / sum(out)) * rest) : out;
}

/** Construye el documento (sin descargarlo). Exportado para las pruebas. */
export function buildListPdf(title: string, columns: PdfColumn[], rows: unknown[], options: ListPdfOptions = {}): jsPDF {
  const mode = options.mode ?? 'resumen';
  const now = options.now ?? new Date();
  const headers = columns.map((c) => pdfSafe(c.header));
  const cells = rows.map((r) => columns.map((c) => clean(c.accessor(r))));

  // Orientación: horizontal con más de 5 columnas o si el contenido deseado no cabe en vertical.
  let orientation = options.orientation;
  if (!orientation) {
    if (mode === 'detalle') orientation = 'portrait';
    else if (columns.length > 5) orientation = 'landscape';
    else {
      // Con un ancho «infinito» las columnas toman su ancho deseado escalado: se compara el mínimo razonable
      // (palabra más larga) y el deseado acotado con el ancho útil vertical.
      const probe = new jsPDF({ unit: 'pt', format: 'letter' });
      const portrait = 612 - 2 * M;
      const { minW, wantW } = measure(probe, headers, cells);
      const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
      orientation = sum(minW) > portrait || sum(wantW) > portrait * 1.6 ? 'landscape' : 'portrait';
    }
  }
  const doc = new jsPDF({ unit: 'pt', format: 'letter', orientation });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const usable = W - 2 * M;
  const bottom = H - M - FOOTER_H;
  const filters = (options.filters ?? []).map(pdfSafe).filter(Boolean);
  const company = pdfSafe(options.company?.trim() || 'Empresa no seleccionada');
  const safeTitle = pdfSafe(title);
  doc.setProperties({ title: safeTitle, subject: `${safeTitle} - ${mode === 'detalle' ? 'listado detallado' : 'listado resumido'}`, creator: 'GPR' });

  let y = M;
  const setText = (c: RGB) => doc.setTextColor(c[0], c[1], c[2]);
  const setFill = (c: RGB) => doc.setFillColor(c[0], c[1], c[2]);
  const setDraw = (c: RGB) => doc.setDrawColor(c[0], c[1], c[2]);

  /** Membrete: completo en la primera página, abreviado en las siguientes. */
  function letterhead(first: boolean) {
    y = M;
    setFill(MINERAL);
    doc.rect(M, y, usable, 3, 'F');
    y += 14;
    // LOGO-01: logotipo de la empresa en la primera página, proporcional (sin deformar).
    if (first && options.logo) {
      const k = Math.min(110 / options.logo.width, 34 / options.logo.height), lw = options.logo.width * k, lh = options.logo.height * k;
      doc.addImage(options.logo.data, options.logo.format ?? 'PNG', M, y - 6, lw, lh, LOGO_ALIAS, LOGO_COMPRESSION);
      y += lh + 4;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(first ? 14 : 10.5);
    setText(GRAPHITE);
    doc.text(safeTitle, M, y);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    setText(MINERAL);
    doc.text(company, W - M, y, { align: 'right' });
    if (!first) { y += 6 + HEADER_BOTTOM_GAP; return; }
    y += 13;
    doc.setFontSize(8);
    setText(MUTED);
    const meta = `${mode === 'detalle' ? 'Listado detallado' : 'Listado resumido'}  |  Generado el ${issued(now)}  |  Total: ${rows.length} registro(s)`;
    doc.text(meta, M, y);
    if (filters.length) {
      const lines = doc.splitTextToSize(`Filtros aplicados: ${filters.join('; ')}`, usable) as string[];
      for (const l of lines) { y += 10; doc.text(l, M, y); }
    } else { y += 10; doc.text('Filtros aplicados: ninguno (todos los registros visibles).', M, y); }
    y += 6;
    setDraw(IVORY);
    doc.setLineWidth(0.6);
    doc.line(M, y, W - M, y);
    y += HEADER_BOTTOM_GAP;
  }

  function newPage() {
    doc.addPage();
    letterhead(false);
  }

  if (mode === 'detalle') renderDetail();
  else renderTable();

  // Pie con numeración en todas las páginas.
  const total = doc.getNumberOfPages();
  for (let p = 1; p <= total; p++) {
    doc.setPage(p);
    setDraw(IVORY);
    doc.setLineWidth(0.6);
    doc.line(M, H - M - 10, W - M, H - M - 10);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    setText(MUTED);
    doc.text(`GPR - ${safeTitle} - ${issued(now)}`, M, H - M);
    doc.text(`Página ${p} de ${total}`, W - M, H - M, { align: 'right' });
  }
  return doc;

  function emptyNote() {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9);
    setText(MUTED);
    doc.text('Sin registros para los filtros aplicados.', M, y + 12);
  }

  function renderTable() {
    letterhead(true);
    const widths = columnWidths(doc, headers, cells, usable, columns.map((c) => c.width));
    const xs = widths.reduce<number[]>((acc, _w, i) => { acc.push(i === 0 ? M : acc[i - 1] + widths[i - 1]); return acc; }, []);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(FONT);
    const headLines = headers.map((h, i) => doc.splitTextToSize(h, widths[i] - 2 * PAD_X) as string[]);
    const headH = Math.max(...headLines.map((l) => l.length)) * LINE + 2 * PAD_Y;

    function tableHeader(cont: string | null) {
      setFill(SOFT);
      setDraw(IVORY);
      doc.setLineWidth(0.5);
      doc.rect(M, y, usable, headH, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(FONT);
      setText(GRAPHITE);
      headLines.forEach((l, i) => {
        doc.text(l, xs[i] + PAD_X, y + PAD_Y + FONT * 0.9, { lineHeightFactor: LINE / FONT });
        if (i > 0) doc.line(xs[i], y, xs[i], y + headH);
      });
      y += headH;
      if (cont) {
        doc.setFont('helvetica', 'italic');
        doc.setFontSize(7);
        setText(MUTED);
        doc.text(doc.splitTextToSize(`(continuación del registro: ${cont})`, usable - 2 * PAD_X)[0] as string, M + PAD_X, y + 8);
        y += 11;
      }
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(FONT);
    }

    tableHeader(null);
    if (!rows.length) { emptyNote(); return; }
    cells.forEach((row, r) => {
      const lines = row.map((t, i) => doc.splitTextToSize(t, widths[i] - 2 * PAD_X) as string[]);
      const nLines = Math.max(...lines.map((l) => l.length));
      let from = 0;
      const ident = row.slice(0, 2).filter((t) => t !== '-').join(' - ');
      // Si el registro completo no cabe en lo que queda pero sí en una página nueva, pasa entero a la siguiente.
      const fullH = nLines * LINE + 2 * PAD_Y;
      if (y + fullH > bottom && fullH <= bottom - (M + 30 + headH)) { newPage(); tableHeader(null); }
      while (from < nLines) {
        let fit = Math.floor((bottom - y - 2 * PAD_Y) / LINE);
        if (fit < 1) { newPage(); tableHeader(from > 0 ? ident : null); continue; }
        fit = Math.min(fit, nLines - from);
        const h = fit * LINE + 2 * PAD_Y;
        if (r % 2 === 1) { setFill(NATURAL); doc.rect(M, y, usable, h, 'F'); }
        setDraw(IVORY);
        doc.setLineWidth(0.4);
        doc.line(M, y + h, W - M, y + h);
        setText(GRAPHITE);
        lines.forEach((l, i) => {
          const part = l.slice(from, from + fit);
          if (part.length) doc.text(part, xs[i] + PAD_X, y + PAD_Y + FONT * 0.9, { lineHeightFactor: LINE / FONT });
        });
        y += h;
        from += fit;
        if (from < nLines) {
          doc.setFont('helvetica', 'italic');
          doc.setFontSize(7);
          setText(MUTED);
          doc.text('(continúa en la página siguiente)', W - M - PAD_X, Math.min(y + 8, bottom + 8), { align: 'right' });
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(FONT);
          newPage();
          tableHeader(ident);
        }
      }
    });
  }

  function renderDetail() {
    letterhead(true);
    if (!rows.length) { emptyNote(); return; }
    const fields = options.detailFields ?? columns;
    const labelW = Math.min(150, usable * 0.3);
    const valueW = usable - labelW;
    const recTitle = options.recordTitle ?? ((_r: unknown, i: number) => cells[i].slice(0, 2).filter((t) => t !== '-').join(' - '));
    const TITLE_H = 18;

    rows.forEach((row, r) => {
      const name = pdfSafe(recTitle(row, r) || `Registro ${r + 1}`);
      const items = fields.map((f) => {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(FONT);
        const lab = doc.splitTextToSize(pdfSafe(f.header), labelW - 2 * PAD_X) as string[];
        doc.setFont('helvetica', 'normal');
        const val = doc.splitTextToSize(clean(f.accessor(row)), valueW - 2 * PAD_X) as string[];
        return { lab, val };
      });
      const recH = TITLE_H + items.reduce((a, it) => a + Math.max(it.lab.length, it.val.length) * LINE + 2 * PAD_Y, 0);
      // La ficha entera pasa a la página siguiente si allí cabe completa; si no, se continúa de forma controlada.
      if (y + Math.min(recH, TITLE_H + 3 * LINE) > bottom || (y + recH > bottom && recH <= bottom - (M + 30))) newPage();

      const titleBar = (cont: boolean) => {
        setFill(SOFT);
        doc.rect(M, y, usable, TITLE_H, 'F');
        setFill(MINERAL);
        doc.rect(M, y, 3, TITLE_H, 'F');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9.5);
        setText(GRAPHITE);
        const t = doc.splitTextToSize(`${r + 1}. ${name}${cont ? ' (continuación)' : ''}`, usable - 12)[0] as string;
        doc.text(t, M + 8, y + 12.5);
        y += TITLE_H;
        doc.setFontSize(FONT);
      };
      titleBar(false);
      for (const it of items) {
        const n = Math.max(it.lab.length, it.val.length);
        let from = 0;
        while (from < n) {
          let fit = Math.floor((bottom - y - 2 * PAD_Y) / LINE);
          if (fit < 1 || (from === 0 && fit < Math.min(n, 2))) { newPage(); titleBar(true); continue; }
          fit = Math.min(fit, n - from);
          const h = fit * LINE + 2 * PAD_Y;
          setFill(NATURAL);
          doc.rect(M, y, labelW, h, 'F');
          setDraw(IVORY);
          doc.setLineWidth(0.4);
          doc.line(M, y + h, W - M, y + h);
          doc.setFont('helvetica', 'bold');
          setText(MINERAL);
          const lp = it.lab.slice(from, from + fit);
          if (lp.length) doc.text(lp, M + PAD_X, y + PAD_Y + FONT * 0.9, { lineHeightFactor: LINE / FONT });
          doc.setFont('helvetica', 'normal');
          setText(GRAPHITE);
          const vp = it.val.slice(from, from + fit);
          if (vp.length) doc.text(vp, M + labelW + PAD_X, y + PAD_Y + FONT * 0.9, { lineHeightFactor: LINE / FONT });
          y += h;
          from += fit;
          if (from < n) { newPage(); titleBar(true); }
        }
      }
      y += 12;
    });
  }
}

export async function downloadListPdf(title: string, columns: PdfColumn[], rows: unknown[], options: ListPdfOptions = {}) {
  const logo = options.logo !== undefined ? options.logo : await loadCompanyLogo(activeCompanyId());
  const doc = buildListPdf(title, columns.filter((c) => !c.header.startsWith('__')), rows, { ...options, logo });
  doc.save(options.fileName ?? fileNameOf(title, options.mode ?? 'resumen'));
}
