import { jsPDF } from 'jspdf';

/**
 * Ficha de Posición Organizacional (PDF carta). Se construye solo con el detalle de la posición que entrega
 * la API (GET /positions/:id, que aplica permisos y aislamiento por empresa): no incluye contratos ni
 * remuneraciones personales; la banda salarial es la referencia del puesto. Los datos opcionales ausentes
 * se muestran como «No informado» (no se infieren valores).
 */
type Named = { code?: string | null; name?: string | null } | null | undefined;
type Unit = { code?: string | null; name: string; level?: number | null; parent?: Unit | null } | null | undefined;
export type PositionDetail = Record<string, unknown> & {
  id: string; code: string | null; title: string; description?: string | null; status: string; effectiveFrom?: string | null; effectiveTo?: string | null;
  legalEntity?: { code: string; name: string; legalName?: string | null; rut?: string | null; address?: string | null; city?: string | null } | null;
  department?: Unit; parentPosition?: { code?: string | null; title: string } | null; childPositions?: Array<{ code?: string | null; title: string; status: string }>;
  cargo?: (Named & { description?: string | null; educationRequirements?: string | null; competencies?: string | null; occupationalFamily?: Named; classification?: Named; responsibilityLevel?: Named; professionalCategory?: Named; competencyProfile?: Named }) | null;
  positionType?: Named; occupationalFamily?: Named; responsibilityLevel?: Named; grade?: Named; establishment?: Named; workplace?: Named; workdayModality?: Named; adminStatus?: Named; budgetStatus?: Named;
  costCenter?: Named; costCenterAllocations?: Array<{ percentage: string | number; costCenter: Named }>;
  salaryBand?: (Named & { currency?: string; minValue?: string | number; referenceValue?: string | number; maxValue?: string | number; periodicity?: string; referenceWeeklyHours?: string | number | null }) | null;
  occupancyMode?: string; authorizedSlots?: number; authorizedWeeklyHours?: string | number | null; referenceWeeklyHours?: string | number | null; budgetAmount?: string | number | null; staffingDefined?: boolean;
  laborRegimes?: Array<{ laborRegime: Named }>; requirements?: Record<string, unknown> | null; sectorProfile?: (Named & { version?: number }) | null; sectorAttributes?: Record<string, unknown> | null;
  professionalRequirements?: Array<{ mandatory: boolean; notes?: string | null; catalogItem: Named & { catalogType: string; parent?: Named } }>;
  versions?: Array<{ version: number; effectiveDate: string; changeType: string }>;
  capacity?: { authorizedSlots: number; authorizedHours: number | null; referenceHours: number | null; authorizedFte: number | null; occupiedSlots: number; occupiedHours: number; occupiedFte: number | null; availableSlots: number; availableHours: number | null; status: string; overAllocated: boolean } | null;
};

const NI = 'No informado';
const BLUE: [number, number, number] = [31, 95, 191];
const SOFT: [number, number, number] = [232, 240, 251];
const GREY: [number, number, number] = [110, 118, 129];
const PAGE_W = 612, PAGE_H = 792, MX = 48, CONTENT_W = PAGE_W - 2 * MX, BOTTOM = PAGE_H - 56, LINE = 11;

/** Texto compatible con la fuente estándar del PDF (WinAnsi): sin flechas, espacios finos ni comillas tipográficas. */
export const pdfText = (s: string) => s
  .replace(/[→⇒]/g, '>').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...')
  .replace(/[   ]/g, ' ').replace(/[^\u0000-ÿ]/g, '');
const day = (v?: string | null) => (v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : '');
const two = (n: number) => String(n).padStart(2, '0');
/** Fecha y hora de emisión explícitas (dd-mm-aaaa hh:mm), independientes del formato regional del navegador. */
export const issuedText = (d: Date) => `${two(d.getDate())}-${two(d.getMonth() + 1)}-${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}`;
const isNum = (v: unknown) => v !== null && v !== undefined && v !== '' && !Number.isNaN(Number(v));
/** Separadores de miles (es-CL) conservando los decimales registrados (sin redondear). */
const num = (v: unknown, maxDecimals = 4) => (isNum(v) ? Number(v).toLocaleString('es-CL', { maximumFractionDigits: maxDecimals }) : '');
/** Monto de banda: CLP con signo y separadores de miles; otras monedas con su código. */
export const money = (v: unknown, currency = 'CLP') => {
  if (!isNum(v)) return '';
  if (currency !== 'CLP') return `${currency} ${num(v, 4)}`;
  const n = Number(v);
  return `$ ${n.toLocaleString('es-CL', Number.isInteger(n) ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
const named = (n: Named) => (n ? [n.code, n.name].filter(Boolean).join(' · ') : '');
const STATUS: Record<string, string> = { ACTIVE: 'Activa', INACTIVE: 'Inactiva' };
const CHANGE: Record<string, string> = { CREACION: 'Creación', MODIFICACION: 'Modificación', DESACTIVACION: 'Desactivación', REACTIVACION: 'Reactivación' };
const OCCUPANCY: Record<string, string> = { INDIVIDUAL: 'Individual (1 cupo)', MULTIPLE: 'Múltiples cupos', COMPARTIDA: 'Compartida (por horas)' };
const REQ_TYPE: Record<string, string> = { PROFESSION: 'Profesión', PROFESSIONAL_SPECIALTY: 'Especialidad', PROFESSIONAL_REQUIREMENT: 'Requisito / habilitación' };
const TEXT_REQS: Array<[string, string]> = [['formacion', 'Formación requerida'], ['titulo', 'Título profesional'], ['especialidad', 'Especialidad'], ['experienciaMinimaMeses', 'Experiencia mínima (meses)'],
  ['habilitaciones', 'Habilitaciones'], ['certificaciones', 'Certificaciones'], ['otros', 'Otros requisitos']];
const listText = (v: unknown) => (Array.isArray(v) ? v.filter(Boolean).join('; ') : v === null || v === undefined ? '' : String(v));
const capitalize = (s: string) => (s ? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ') : s);

/** Cadena de unidades de la posición (N1 > N2 > N3). */
function unitChain(u: Unit): string[] {
  const out: string[] = [];
  for (let x = u; x; x = x.parent) out.unshift(`${x.level ? `N${x.level} · ` : ''}${[x.code, x.name].filter(Boolean).join(' ')}`);
  return out;
}

export function buildPositionPdf(p: PositionDetail, opts: { logo?: { data: string; width: number; height: number } | null; issuedAt?: Date } = {}): jsPDF {
  const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  const issued = issuedText(opts.issuedAt ?? new Date());
  const version = p.versions?.[0];
  const company = p.legalEntity;
  const wrap = (s: string, w: number) => doc.splitTextToSize(pdfText(s), w) as string[];
  let y = 0;

  // ── Encabezado institucional ─────────────────────────────────────────
  const header = () => {
    doc.setFillColor(...BLUE); doc.rect(0, 0, PAGE_W, 6, 'F');
    let x = MX;
    if (opts.logo) {
      const h = 40, w = Math.min(120, (opts.logo.width / opts.logo.height) * h);
      doc.addImage(opts.logo.data, 'PNG', MX, 22, w, h);
      x = MX + w + 14;
    }
    const titleW = 200, companyW = PAGE_W - MX - titleW - x - 10;
    doc.setTextColor(20); doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
    doc.text(wrap(company ? company.legalName || company.name : 'Empresa no informada', companyW).slice(0, 2), x, 32);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...GREY);
    const sub = [company?.rut ? `RUT ${company.rut}` : '', [company?.address, company?.city].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
    if (sub) doc.text(wrap(sub, companyW).slice(0, 2), x, 56);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(...BLUE);
    doc.text(pdfText('Ficha de Posición Organizacional'), PAGE_W - MX, 34, { align: 'right' });
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...GREY);
    doc.text(pdfText(`${p.code ?? 'Sin código'} · versión ${version ? version.version : 'no registrada'}`), PAGE_W - MX, 46, { align: 'right' });
    doc.setDrawColor(...BLUE); doc.setLineWidth(1); doc.line(MX, 74, PAGE_W - MX, 74);
    doc.setTextColor(20);
    y = 94;
  };
  const ensure = (h: number) => { if (y + h > BOTTOM) { doc.addPage(); header(); } };

  const section = (title: string) => {
    ensure(44);
    y += 6;
    doc.setFillColor(...SOFT); doc.rect(MX, y - 12, CONTENT_W, 18, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(...BLUE);
    doc.text(pdfText(title.toUpperCase()), MX + 6, y);
    doc.setTextColor(20); y += 18;
  };
  // Pares etiqueta/valor en dos columnas: etiqueta y valor se ajustan en varias líneas y la fila
  // toma la altura del contenido más extenso (sin superposiciones).
  const fields = (pairs: Array<[string, string]>) => {
    const colW = CONTENT_W / 2, labelW = 112, valueW = colW - labelW - 12;
    for (let i = 0; i < pairs.length; i += 2) {
      const row = pairs.slice(i, i + 2).map(([l, v]) => {
        doc.setFont('helvetica', 'bold'); doc.setFontSize(8); const labels = wrap(l, labelW - 6);
        doc.setFont('helvetica', v ? 'normal' : 'italic'); doc.setFontSize(9); const values = wrap(v || NI, valueW);
        return { labels, values, empty: !v };
      });
      const h = Math.max(...row.map((r) => Math.max(r.labels.length, r.values.length))) * LINE + 5;
      // Valor más alto que una página completa: se escribe a ancho completo, línea a línea, continuando en la página siguiente.
      if (h > BOTTOM - 94) {
        for (const r of row) {
          ensure(LINE * 2);
          doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(...GREY); doc.text(r.labels.join(' '), MX, y); y += LINE;
          doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(20);
          for (const ln of wrap(r.values.join(' '), CONTENT_W)) { ensure(LINE + 1); doc.text(ln, MX, y); y += LINE; }
          y += 5;
        }
        continue;
      }
      ensure(h);
      row.forEach((r, j) => {
        const x = MX + j * colW;
        doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(...GREY); doc.text(r.labels, x, y, { lineHeightFactor: LINE / 8 });
        doc.setFont('helvetica', r.empty ? 'italic' : 'normal'); doc.setFontSize(9); doc.setTextColor(r.empty ? 150 : 20); doc.text(r.values, x + labelW, y, { lineHeightFactor: LINE / 9 });
      });
      doc.setTextColor(20);
      y += h;
    }
  };
  const paragraph = (text: string, italic = false) => {
    doc.setFont('helvetica', italic ? 'italic' : 'normal'); doc.setFontSize(9); doc.setTextColor(italic ? 150 : 20);
    for (const ln of wrap(text, CONTENT_W)) { ensure(LINE + 1); doc.text(ln, MX, y); y += LINE; }
    doc.setTextColor(20); y += 4;
  };
  // Tabla con encabezado; columnas en fracciones del ancho y filas de altura variable.
  const table = (head: string[], widths: number[], rows: string[][], empty: string) => {
    if (!rows.length) { paragraph(empty, true); return; }
    const xs = widths.reduce<number[]>((a, _w, i) => [...a, i ? a[i - 1] + widths[i - 1] * CONTENT_W : MX], []);
    const drawHead = () => {
      doc.setFillColor(245, 247, 250); doc.rect(MX, y - 10, CONTENT_W, 15, 'F');
      doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(...GREY);
      head.forEach((h, i) => doc.text(pdfText(h), xs[i] + 4, y));
      doc.setTextColor(20); y += 15;
    };
    ensure(32); drawHead();
    for (const r of rows) {
      doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
      const cells = r.map((c, i) => wrap(c || '-', widths[i] * CONTENT_W - 8));
      const h = Math.max(...cells.map((c) => c.length)) * LINE + 4;
      if (y + h > BOTTOM) { doc.addPage(); header(); drawHead(); }
      doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(20);
      cells.forEach((c, i) => doc.text(c, xs[i] + 4, y, { lineHeightFactor: LINE / 8.5 }));
      doc.setDrawColor(230); doc.setLineWidth(0.5); doc.line(MX, y + h - 9, PAGE_W - MX, y + h - 9);
      y += h;
    }
    y += 4;
  };

  header();
  // ── Identificación ───────────────────────────────────────────────────
  doc.setFont('helvetica', 'bold'); doc.setFontSize(15);
  const titleLines = wrap(p.title, CONTENT_W);
  doc.text(titleLines, MX, y, { lineHeightFactor: 1.15 }); y += 17 * (titleLines.length - 1) + 10;
  if (p.description) { y += 4; paragraph(p.description); } else y += 6;
  section('Identificación');
  fields([
    ['Código', p.code ?? ''], ['Estado', STATUS[p.status] ?? p.status],
    ['Empresa', company ? `${company.code} · ${company.legalName || company.name}` : ''], ['Tipo de posición', named(p.positionType)],
    ['Vigencia desde', day(p.effectiveFrom)], ['Vigencia hasta', p.effectiveTo && !p.effectiveTo.startsWith('9999') ? day(p.effectiveTo) : 'Indefinida'],
    ['Estado administrativo', named(p.adminStatus)], ['Estado presupuestario', named(p.budgetStatus)],
  ]);

  // ── Estructura organizacional ────────────────────────────────────────
  section('Estructura organizacional');
  const chain = unitChain(p.department);
  fields([
    ['Unidad organizacional', chain.length ? chain.join(' > ') : ''], ['Posición superior', p.parentPosition ? `${p.parentPosition.code ?? ''} ${p.parentPosition.title}`.trim() : ''],
    ['Establecimiento', named(p.establishment)], ['Lugar de prestación', named(p.workplace)],
  ]);
  const children = (p.childPositions ?? []).map((c) => `${c.code ?? ''} ${c.title}${c.status !== 'ACTIVE' ? ' (inactiva)' : ''}`.trim());
  if (children.length) fields([['Posiciones dependientes', children.join('; ')]]);

  // ── Cargo y clasificación (solo lo configurado; sin valores inferidos) ─
  section('Cargo y clasificación');
  const c = p.cargo;
  fields([
    ['Cargo', named(c)], ['Familia ocupacional', named(p.occupationalFamily) || named(c?.occupationalFamily)],
    ['Clasificación del cargo', named(c?.classification)], ['Nivel de responsabilidad', named(p.responsibilityLevel) || named(c?.responsibilityLevel)],
    ['Categoría profesional', named(c?.professionalCategory)], ['Grado o clasificación', named(p.grade)],
  ]);

  // ── Centros de costo y banda salarial ────────────────────────────────
  section('Centros de costo y banda salarial');
  fields([['Centro de costo principal', named(p.costCenter)], ['Presupuesto asociado', money(p.budgetAmount)]]);
  table(['Centro de costo', 'Distribución'], [0.8, 0.2], (p.costCenterAllocations ?? []).map((a) => [named(a.costCenter), `${num(a.percentage, 2)} %`]), 'Sin distribución adicional de centros de costo.');
  const b = p.salaryBand, cur = b?.currency ?? 'CLP';
  fields([
    ['Banda salarial', named(b)], ['Moneda y periodicidad', b ? `${cur}${b.periodicity ? ` · ${capitalize(b.periodicity)}` : ''}` : ''],
    ['Mínimo', b ? money(b.minValue, cur) : ''], ['Referencial', b ? money(b.referenceValue, cur) : ''],
    ['Máximo', b ? money(b.maxValue, cur) : ''], ['Jornada de referencia de la banda', b?.referenceWeeklyHours ? `${num(b.referenceWeeklyHours, 2)} h semanales` : ''],
  ]);
  paragraph('La banda salarial es una referencia del puesto; no corresponde a la remuneración pactada en ningún contrato.', true);

  // ── Dotación, jornada y FTE ──────────────────────────────────────────
  section('Dotación, jornada y FTE');
  const k = p.capacity;
  const hours = (v: unknown) => (isNum(v) ? `${num(v, 2)} h` : '');
  fields([
    ['Modalidad de ocupación', OCCUPANCY[p.occupancyMode ?? ''] ?? p.occupancyMode ?? ''], ['Modalidad de jornada', named(p.workdayModality)],
    ['Cupos autorizados', k ? num(k.authorizedSlots) : num(p.authorizedSlots)], ['Cupos ocupados', k ? num(k.occupiedSlots) : ''],
    ['Cupos disponibles', k ? num(k.availableSlots) : ''], ['Estado de ocupación', k ? `${capitalize(k.status)}${k.overAllocated ? ' (sobre la dotación)' : ''}` : ''],
    ['Jornada semanal autorizada', hours(k?.authorizedHours ?? p.authorizedWeeklyHours)], ['Jornada completa de referencia', hours(k?.referenceHours ?? p.referenceWeeklyHours)],
    ['Horas ocupadas', k ? hours(k.occupiedHours) : ''], ['Horas disponibles', k ? hours(k.availableHours) : ''],
    ['FTE autorizado', k && isNum(k.authorizedFte) ? num(k.authorizedFte, 3) : ''], ['FTE ocupado', k && isNum(k.occupiedFte) ? num(k.occupiedFte, 3) : ''],
  ]);
  if (p.staffingDefined === false) paragraph('Dotación no definida: la capacidad no se valida al contratar.', true);

  // ── Requisitos profesionales (obligatorios y deseables) ──────────────
  const reqRows = (mandatory: boolean) => (p.professionalRequirements ?? []).filter((r) => r.mandatory === mandatory)
    .map((r) => [REQ_TYPE[r.catalogItem.catalogType] ?? r.catalogItem.catalogType, `${named(r.catalogItem)}${r.catalogItem.parent ? ` (${r.catalogItem.parent.name})` : ''}`, r.notes ?? '']);
  section('Requisitos profesionales obligatorios');
  table(['Tipo', 'Requisito', 'Observación'], [0.22, 0.48, 0.3], reqRows(true), 'Sin requisitos profesionales obligatorios registrados.');
  section('Requisitos profesionales deseables');
  table(['Tipo', 'Requisito', 'Observación'], [0.22, 0.48, 0.3], reqRows(false), 'Sin requisitos profesionales deseables registrados.');
  const rq = p.requirements ?? {};
  const textReqs = TEXT_REQS.map(([key, label]) => [label, listText(rq[key])] as [string, string]).filter(([, v]) => v);
  if (textReqs.length || c?.educationRequirements) {
    section('Otros requisitos del puesto');
    fields([...textReqs, ...(c?.educationRequirements ? [['Formación (según el cargo)', c.educationRequirements] as [string, string]] : [])]);
  }

  // ── Competencias ─────────────────────────────────────────────────────
  section('Competencias');
  fields([['Perfil de competencias', named(c?.competencyProfile)], ['Competencias del puesto', listText(rq.competencias)], ['Competencias del cargo', c?.competencies ?? '']]);

  // ── Regímenes laborales y perfil sectorial ───────────────────────────
  section('Regímenes laborales y perfil sectorial');
  fields([
    ['Regímenes permitidos', (p.laborRegimes ?? []).map((r) => named(r.laborRegime)).join('; ')], ['Perfil sectorial', p.sectorProfile ? `${named(p.sectorProfile)}${p.sectorProfile.version ? ` (v${p.sectorProfile.version})` : ''}` : ''],
    ...Object.entries(p.sectorAttributes ?? {}).map(([kk, v]) => [kk, listText(v)] as [string, string]),
  ]);

  // ── Control de la ficha ──────────────────────────────────────────────
  section('Versión y emisión');
  fields([
    ['Versión de la posición', version ? `${version.version} (${CHANGE[version.changeType] ?? capitalize(version.changeType)})` : ''], ['Vigente desde la versión', version ? day(version.effectiveDate) : ''],
    ['Fecha de emisión', issued], ['Origen', 'GPR - Gestión de Personas > Posiciones'],
  ]);

  // ── Pie con paginación ───────────────────────────────────────────────
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setDrawColor(220); doc.setLineWidth(0.5); doc.line(MX, PAGE_H - 40, PAGE_W - MX, PAGE_H - 40);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(...GREY);
    doc.text(pdfText(`GPR · Ficha de Posición Organizacional · ${p.code ?? ''} · ${version ? `versión ${version.version}` : 'sin versión'} · emitida el ${issued}`), MX, PAGE_H - 28);
    doc.text(pdfText(`Página ${i} de ${pages}`), PAGE_W - MX, PAGE_H - 28, { align: 'right' });
  }
  return doc;
}

/** Logotipo de la empresa (convención /branding/legal-entities/<código>.png); null si no está disponible. */
export async function loadCompanyLogo(code?: string | null): Promise<{ data: string; width: number; height: number } | null> {
  if (!code) return null;
  try {
    const res = await fetch(`/branding/legal-entities/${encodeURIComponent(code)}.png`);
    if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('image/')) return null;
    const blob = await res.blob();
    const data = await new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = reject; r.readAsDataURL(blob); });
    const img = await new Promise<HTMLImageElement>((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = data; });
    return { data, width: img.naturalWidth, height: img.naturalHeight };
  } catch { return null; }
}

export async function downloadPositionPdf(p: PositionDetail) {
  const doc = buildPositionPdf(p, { logo: await loadCompanyLogo(p.legalEntity?.code) });
  doc.save(`ficha-posicion-${(p.code ?? p.id).replace(/[^a-zA-Z0-9-]/g, '')}.pdf`);
}
