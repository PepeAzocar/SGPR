import { jsPDF } from 'jspdf';
import { parentPositionLabel } from './positionRules';
import { loadCompanyLogo, LOGO_ALIAS, LOGO_COMPRESSION } from './companyLogo';
import { api } from '../api/client';
import { downloadFile, postForm } from './documentFiles';
import { formatInstant, zoneLabel } from './datetime';
import { qrMatrix } from './qr';

/** DOC-01: identidad histórica de quien actuó (registrada por GPR; nunca inventada). */
export type ActorIdentity = { kind: 'PERSONA' | 'CUENTA_TECNICA'; account: string | null; fullName: string | null; functionalRole: string; historical?: boolean } | null;
type Actor = { by: string; at: string | null; identity: ActorIdentity } | null;
/** DOC-01: antecedentes documentales de la versión (GET /positions/:id/document): verificación, aprobación y firma. */
export type FichaDocument = {
  position: { id: string; code: string | null; title: string };
  version: { id: string; number: number; changeType: string; effectiveDate: string; performedAt: string; performedBy: string | null; registrant: ActorIdentity };
  approval: { status: string; label: string; approved: boolean; submitted: Actor; reviewed: Actor; approvedBy: Actor; rejected: (Actor & { reason?: string | null }) | null };
  versionStatus: string; versionStatusLabel: string; latestVersion: number; officialVersion: number | null; renderable: boolean;
  signature: { status: string; label: string; simulated: boolean; legend: string | null; signers: Array<{ role: string; fullName: string; status: string; actedAt: string | null }>; completedAt: string | null };
  officialDocument: { id: string; number: string; status: string } | null;
  verification: { code: string; path: string; contentSha256: string };
  company: { code: string; legalName: string; rut: string | null; address: string | null; city: string | null; timeZone: string };
  /** DOC-02: documento de origen y autorización vinculado a la versión. */
  origin?: { numero: string; tipo: string; tipoLabel: string; numeroDocumento: string; fechaEmision: string; fechaAutorizacion: string; autoridad: string; fechaEfectiva: string; firmaOrigen: string; verificacionFirma: string; sha256: string; estado: string; vinculo: string; complementarios: number } | null;
  pendingRegularization?: boolean;
  /** DOC-02: presente solo al componer la ficha OFICIAL que se firma (intención de firma de un solo uso). */
  finalIssue?: { intentId: string; signedAt: string } | null;
};
export const FES_SHORT = 'Firma electrónica simple interna GPR con autenticación reforzada (TOTP); no es firma electrónica avanzada';
export const NOT_APPROVED_MARK = 'BORRADOR - NO APROBADO';
const ROLE_LABEL: Record<string, string> = { REPRESENTANTE_LEGAL: 'Representante legal', RRHH: 'Recursos Humanos', COLABORADOR: 'Colaborador', OTRO: 'Firmante' };
/** Identidad de un responsable: persona con su cargo o calidad, o cuenta técnica identificada como tal. */
export function identityText(i: ActorIdentity, by?: string | null): string {
  if (!i) return by ? `Cuenta ${by}` : '';
  if (i.kind === 'PERSONA') return `${i.fullName} - ${i.functionalRole} (cuenta ${i.account ?? by ?? 's/i'})${i.historical === false ? '; identidad resuelta al emitir' : ''}`;
  return `Cuenta técnica o administrativa ${i.account ?? by ?? ''}, sin persona vinculada${i.historical === false ? ' (versión anterior al registro histórico de identidades)' : ''}`;
}

/**
 * Ficha de Posición Organizacional (PDF carta). Se construye solo con el detalle de la posición que entrega
 * la API (GET /positions/:id, que aplica permisos y aislamiento por empresa): no incluye contratos ni
 * remuneraciones personales; la banda salarial es la referencia del puesto. Los datos opcionales ausentes
 * se muestran como «No informado» (no se infieren valores). Emitir la ficha no modifica la posición ni crea versiones.
 */
type Named = { code?: string | null; name?: string | null } | null | undefined;
type Unit = { code?: string | null; name: string; level?: number | null; parent?: Unit | null } | null | undefined;
export type PositionDetail = Record<string, unknown> & {
  id: string; code: string | null; title: string; description?: string | null; status: string; effectiveFrom?: string | null; effectiveTo?: string | null;
  legalEntity?: { code: string; name: string; legalName?: string | null; rut?: string | null; address?: string | null; city?: string | null } | null;
  department?: Unit; parentPosition?: { code?: string | null; title: string } | null; childPositions?: Array<{ code?: string | null; title: string; status: string }>;
  cargo?: (Named & { description?: string | null; educationRequirements?: string | null; competencies?: string | null; occupationalFamily?: Named; classification?: Named; responsibilityLevel?: Named; professionalCategory?: Named; competencyProfile?: Named }) | null;
  positionType?: Named; occupationalFamily?: Named; responsibilityLevel?: Named; grade?: Named; establishment?: Named; workplace?: Named; physicalLocation?: (Named & { attributes?: Record<string, unknown> | null }) | null; classificationOverrideReason?: string | null; workdayModality?: Named; adminStatus?: Named; budgetStatus?: Named;
  costCenter?: Named; costCenterAllocations?: Array<{ percentage: string | number; costCenter: Named }>;
  salaryBand?: (Named & { currency?: string; minValue?: string | number; referenceValue?: string | number; maxValue?: string | number; periodicity?: string; referenceWeeklyHours?: string | number | null }) | null;
  occupancyMode?: string; authorizedSlots?: number; authorizedWeeklyHours?: string | number | null; referenceWeeklyHours?: string | number | null; budgetAmount?: string | number | null; budgetPeriodicity?: string | null; staffingDefined?: boolean;
  laborRegimes?: Array<{ laborRegime: Named }>; requirements?: Record<string, unknown> | null; sectorProfile?: (Named & { version?: number }) | null; sectorAttributes?: Record<string, unknown> | null;
  professionalRequirements?: Array<{ mandatory: boolean; notes?: string | null; catalogItem: Named & { catalogType: string; parent?: Named } }>;
  versions?: Array<{ version: number; effectiveDate: string; changeType: string; performedBy?: string | null; performedAt?: string | null; snapshot?: unknown }>;
  capacity?: { authorizedSlots: number; authorizedHours: number | null; referenceHours: number | null; authorizedFte: number | null; occupiedSlots: number; occupiedHours: number; occupiedFte: number | null; availableSlots: number; availableHours: number | null; status: string; overAllocated: boolean } | null;
};

const NI = 'No informado';
const BLUE: [number, number, number] = [31, 95, 191];
const SOFT: [number, number, number] = [232, 240, 251];
const GREY: [number, number, number] = [110, 118, 129];
const PAGE_W = 612, PAGE_H = 792, MX = 48, CONTENT_W = PAGE_W - 2 * MX, BOTTOM = PAGE_H - 50, LINE = 11;

/** Texto compatible con la fuente estándar del PDF (WinAnsi): sin flechas, espacios finos ni comillas tipográficas. */
export const pdfText = (s: string) => s
  .replace(/[→⇒]/g, '>').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...')
  .replace(/[   ]/g, ' ').replace(/[^\u0000-ÿ]/g, '');
const day = (v?: string | null) => (v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : '');
const two = (n: number) => String(n).padStart(2, '0');
/** Fecha y hora tal como están registradas (la base guarda la hora de Chile sin zona horaria): sin convertir zonas. */
export const wallClock = (v?: string | null) => (v && v.length >= 16 ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)} ${v.slice(11, 16)}` : '');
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
const BUDGET_PERIOD: Record<string, string> = { ANUAL: 'anual', MENSUAL: 'mensual' };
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

/** Formato numérico chileno con decimales fijos (FTE: 1,000). */
export const fixed = (v: unknown, decimals = 3) => (isNum(v) ? Number(v).toLocaleString('es-CL', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) : '');
const norm = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[.;:,\s]+$/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Competencias del cargo: el texto del mantenedor de Cargos puede venir agrupado («Competencias técnicas: A; B.
 * Competencias transversales: C; D. Observaciones: …»). Se separa en grupos con elementos individuales; un texto sin
 * grupos se divide por «;», saltos de línea o viñetas. No se agregan ni infieren competencias.
 */
export function cargoCompetencyGroups(text?: string | null): Array<{ title: string; items: string[] }> {
  const t = String(text ?? '').trim();
  if (!t) return [];
  const split = (s: string) => s.split(/\s*(?:;|\n|•|·)\s*/).map((x) => x.replace(/^[-–\s]+/, '').trim().replace(/\.+$/, '').trim()).filter(Boolean);
  const re = /(^|[.;]\s+|\n)([A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñü ]{2,60}):\s*/g;
  const marks: Array<{ title: string; at: number; end: number }> = [];
  for (let m = re.exec(t); m; m = re.exec(t)) marks.push({ title: m[2].trim(), at: m.index, end: re.lastIndex });
  if (!marks.length) return [{ title: '', items: split(t) }];
  const out: Array<{ title: string; items: string[] }> = [];
  if (marks[0].at > 0) out.push({ title: '', items: split(t.slice(0, marks[0].at)) });
  marks.forEach((mk, i) => out.push({ title: mk.title, items: split(t.slice(mk.end, i + 1 < marks.length ? marks[i + 1].at : t.length)) }));
  return out.filter((g) => g.items.length);
}

/** Atributo de clasificación: heredado del cargo, definido en la posición (excepción) o solo de la posición. */
function classified(pos: Named, cargo: Named): string {
  const pv = named(pos), cv = named(cargo);
  if (pv && cv) return pv === cv ? `${pv} (heredado del cargo)` : `${pv} (excepción de la posición; el cargo indica ${cv})`;
  if (pv) return `${pv} (definido en la posición)`;
  return cv ? `${cv} (heredado del cargo)` : '';
}

const TOP = 94;
/** Recuadro base del logotipo (pt); el encabezado de cada página lo usa al doble. */
export const LOGO_W = 130, LOGO_H = 44;
type Block = { measure: () => number; first: () => number; draw: () => void };

export function buildPositionPdf(p: PositionDetail, opts: { logo?: { data: string; width: number; height: number; format?: 'PNG' | 'JPEG' } | null; issuedAt?: Date; doc?: FichaDocument | null; verifyBaseUrl?: string } = {}): jsPDF {
  const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  const D = opts.doc ?? null;
  const tz = D?.company.timeZone ?? 'America/Santiago';
  const issuedAt = opts.issuedAt ?? new Date();
  // Hora de emisión en la zona de la empresa (horario de verano/invierno según IANA).
  const issued = `${formatInstant(issuedAt, tz)} (${zoneLabel(issuedAt, tz).replace('GMT', 'UTC')})`;
  const draft = !!D && !D.approval.approved;
  const verifyUrl = D ? `${opts.verifyBaseUrl ?? ''}${D.verification.path}` : '';
  const version = p.versions?.[0];
  const company = p.legalEntity;
  const wrap = (s: string, w: number) => doc.splitTextToSize(pdfText(s), w) as string[];
  let y = 0;

  // ── Encabezado institucional (en cada página): logotipo registrado, empresa, código y versión ─
  // Encabezado de cada página: logotipo al doble del recuadro base (hasta 260 × 88 pt), con su proporción original.
  // `top` = inicio del contenido bajo el encabezado (la paginación calcula el espacio útil con él).
  let top = TOP;
  const header = () => {
    doc.setFillColor(...BLUE); doc.rect(0, 0, PAGE_W, 6, 'F');
    if (draft) {
      // Marca de agua de documento no aprobado (bajo el contenido de cada página).
      doc.setFont('helvetica', 'bold'); doc.setFontSize(46); doc.setTextColor(236, 226, 226);
      doc.text(NOT_APPROVED_MARK, PAGE_W / 2 - 205, PAGE_H / 2 + 150, { angle: 35 });
      doc.setTextColor(20);
    }
    const boxW = LOGO_W * 2, boxH = LOGO_H * 2;
    let x = MX, logoH = 0;
    if (opts.logo) {
      const k = Math.min(boxW / opts.logo.width, boxH / opts.logo.height), w = opts.logo.width * k, h = opts.logo.height * k;
      doc.addImage(opts.logo.data, opts.logo.format ?? 'PNG', MX, 18, w, h, LOGO_ALIAS, LOGO_COMPRESSION);
      x = MX + w + 14; logoH = h;
    }
    const titleW = 200;
    // Si el logotipo deja poco ancho a su derecha, la identificación de la empresa va bajo el logotipo.
    const below = PAGE_W - MX - titleW - x - 10 < 140;
    const tx = below ? MX : x, companyW = below ? PAGE_W - 2 * MX - titleW - 10 : PAGE_W - MX - titleW - x - 10;
    const ty = below ? 18 + logoH + 16 : 32;
    doc.setTextColor(20); doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
    doc.text(wrap(company ? company.legalName || company.name : 'Empresa no informada', companyW).slice(0, 2), tx, ty);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...GREY);
    const sub = [company?.rut ? `RUT ${company.rut}` : '', [company?.address, company?.city].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
    if (sub) doc.text(wrap(sub, companyW).slice(0, 2), tx, ty + 24);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(...BLUE);
    doc.text(pdfText('Ficha de Posición Organizacional'), PAGE_W - MX, 34, { align: 'right' });
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...GREY);
    doc.text(pdfText(`${p.code ?? 'Sin código'} · versión ${version ? version.version : 'no registrada'}`), PAGE_W - MX, 46, { align: 'right' });
    const lineY = Math.max(70, 18 + logoH + 8, below ? ty + (sub ? 34 : 12) : 0);
    doc.setDrawColor(...BLUE); doc.setLineWidth(1); doc.line(MX, lineY, PAGE_W - MX, lineY);
    doc.setTextColor(20);
    y = top = lineY + 24;
  };
  const newPage = () => { doc.addPage(); header(); };

  // ── Bloques medibles: cada sección se pagina sin dejar su título solo al pie de una página ─
  const TITLE_H = 24;
  let current = '';
  const drawTitle = (title: string, cont = false) => {
    y += 6;
    doc.setFillColor(...SOFT); doc.rect(MX, y - 12, CONTENT_W, 18, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(...BLUE);
    doc.text(pdfText(`${title.toUpperCase()}${cont ? ' (continuación)' : ''}`), MX + 6, y);
    doc.setTextColor(20); y += 18;
  };
  // Salto de página dentro de una sección: repite su título como «continuación».
  const breakInSection = () => { newPage(); if (current) drawTitle(current, true); };
  const fit = (h: number) => { if (y + h > BOTTOM) breakInSection(); };
  const section = (title: string, blocks: Block[]) => {
    const list = blocks.filter(Boolean);
    if (!list.length) return;
    const total = TITLE_H + list.reduce((a, b) => a + b.measure(), 0), first = TITLE_H + list[0].first();
    const avail = BOTTOM - y, page = BOTTOM - top;
    // El título nunca queda solo: exige espacio para su primer bloque. Una sección que cabe completa en una página no
    // se divide si en la actual le falta espacio y quedan pocas líneas útiles (evita cortes innecesarios).
    if (first > avail || (total > avail && total <= page * 0.55)) newPage();
    current = title; drawTitle(title);
    for (const b of list) b.draw();
    current = '';
  };

  // Pares etiqueta/valor en dos columnas (o a ancho completo): etiqueta y valor se ajustan en varias líneas.
  const fields = (pairs: Array<[string, string]>, full = false): Block => {
    const colW = full ? CONTENT_W : CONTENT_W / 2, labelW = full ? 150 : 112, valueW = colW - labelW - 12, per = full ? 1 : 2;
    const rows = () => {
      const out: Array<{ cells: Array<{ labels: string[]; values: string[]; empty: boolean }>; h: number }> = [];
      for (let i = 0; i < pairs.length; i += per) {
        const cells = pairs.slice(i, i + per).map(([l, v]) => {
          doc.setFont('helvetica', 'bold'); doc.setFontSize(8); const labels = wrap(l, labelW - 6);
          doc.setFont('helvetica', v ? 'normal' : 'italic'); doc.setFontSize(9); const values = wrap(v || NI, valueW);
          return { labels, values, empty: !v };
        });
        out.push({ cells, h: Math.max(...cells.map((r) => Math.max(r.labels.length, r.values.length))) * LINE + 5 });
      }
      return out;
    };
    return {
      measure: () => rows().reduce((a, r) => a + r.h, 0), first: () => Math.min(rows()[0]?.h ?? 0, LINE * 4),
      draw: () => {
        for (const r of rows()) {
          if (r.h > BOTTOM - top - TITLE_H) {
            // Valor más alto que una página: línea a línea a ancho completo.
            for (const c of r.cells) {
              fit(LINE * 2);
              doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(...GREY); doc.text(c.labels.join(' '), MX, y); y += LINE;
              doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(20);
              for (const ln of wrap(c.values.join(' '), CONTENT_W)) { fit(LINE + 1); doc.text(ln, MX, y); y += LINE; }
              y += 5;
            }
            continue;
          }
          fit(r.h);
          r.cells.forEach((c, j) => {
            const x = MX + j * colW;
            doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(...GREY); doc.text(c.labels, x, y, { lineHeightFactor: LINE / 8 });
            doc.setFont('helvetica', c.empty ? 'italic' : 'normal'); doc.setFontSize(9); doc.setTextColor(c.empty ? 150 : 20); doc.text(c.values, x + labelW, y, { lineHeightFactor: LINE / 9 });
          });
          doc.setTextColor(20); y += r.h;
        }
      },
    };
  };
  const paragraph = (text: string, italic = false): Block => {
    const lines = () => { doc.setFont('helvetica', italic ? 'italic' : 'normal'); doc.setFontSize(9); return wrap(text, CONTENT_W); };
    return {
      measure: () => lines().length * LINE + 4, first: () => Math.min(lines().length, 3) * LINE,
      draw: () => { const ls = lines(); doc.setTextColor(italic ? 150 : 20); for (const ln of ls) { fit(LINE + 1); doc.setFont('helvetica', italic ? 'italic' : 'normal'); doc.setFontSize(9); doc.text(ln, MX, y); y += LINE; } doc.setTextColor(20); y += 4; },
    };
  };
  const SUB_H = 14;
  const subtitle = (t: string) => { doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(...BLUE); doc.text(pdfText(t), MX, y); doc.setTextColor(20); y += SUB_H; };
  // Lista de elementos individuales (viñetas) en una o dos columnas, con subtítulo opcional que no queda separado.
  const bullets = (label: string, items: string[], empty: string, cols = 2): Block => {
    const colW = CONTENT_W / cols, bw = colW - 18;
    const rows = () => {
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
      const cells = items.map((t) => wrap(t, bw));
      const out: Array<{ cells: string[][]; h: number }> = [];
      for (let i = 0; i < cells.length; i += cols) { const row = cells.slice(i, i + cols); out.push({ cells: row, h: Math.max(...row.map((c) => c.length)) * LINE + 2 }); }
      return out;
    };
    return {
      measure: () => (label ? SUB_H : 0) + (items.length ? rows().reduce((a, r) => a + r.h, 0) : LINE + 2) + 6,
      first: () => (label ? SUB_H : 0) + (items.length ? rows()[0].h : LINE + 2),
      draw: () => {
        const rs = rows();
        fit((label ? SUB_H : 0) + (rs[0]?.h ?? LINE + 2));
        if (label) subtitle(label);
        if (!items.length) { doc.setFont('helvetica', 'italic'); doc.setFontSize(9); doc.setTextColor(150); doc.text(pdfText(empty), MX + 8, y); doc.setTextColor(20); y += LINE + 2 + 6; return; }
        for (const r of rs) {
          if (y + r.h > BOTTOM) { breakInSection(); if (label) subtitle(`${label} (continuación)`); }
          doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(20);
          r.cells.forEach((c, j) => { const x = MX + j * colW; doc.setFillColor(...BLUE); doc.circle(x + 6, y - 3, 1.4, 'F'); doc.text(c, x + 14, y, { lineHeightFactor: LINE / 9 }); });
          y += r.h;
        }
        y += 6;
      },
    };
  };
  // Tabla con encabezado repetido al continuar en otra página; columnas en fracciones del ancho.
  const table = (label: string, head: string[], widths: number[], rows: string[][], empty: string): Block => {
    const HEAD_H = 15;
    const cellRows = () => { doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); return rows.map((r) => { const cells = r.map((c, i) => wrap(c || '—', widths[i] * CONTENT_W - 8)); return { cells, h: Math.max(...cells.map((c) => c.length)) * LINE + 4 }; }); };
    const xs = widths.reduce<number[]>((a, _w, i) => [...a, i ? a[i - 1] + widths[i - 1] * CONTENT_W : MX], []);
    const drawHead = () => {
      doc.setFillColor(245, 247, 250); doc.rect(MX, y - 10, CONTENT_W, HEAD_H, 'F');
      doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(...GREY);
      head.forEach((h, i) => doc.text(pdfText(h), xs[i] + 4, y));
      doc.setTextColor(20); y += HEAD_H;
    };
    return {
      measure: () => (label ? SUB_H : 0) + (rows.length ? HEAD_H + cellRows().reduce((a, r) => a + r.h, 0) : LINE + 2) + 6,
      first: () => (label ? SUB_H : 0) + (rows.length ? HEAD_H + cellRows()[0].h : LINE + 2),
      draw: () => {
        const rs = cellRows();
        fit((label ? SUB_H : 0) + (rs.length ? HEAD_H + rs[0].h : LINE + 2));
        if (label) subtitle(label);
        if (!rs.length) { doc.setFont('helvetica', 'italic'); doc.setFontSize(9); doc.setTextColor(150); doc.text(pdfText(empty), MX + 8, y); doc.setTextColor(20); y += LINE + 2 + 6; return; }
        drawHead();
        for (const r of rs) {
          if (y + r.h > BOTTOM) { breakInSection(); if (label) subtitle(`${label} (continuación)`); drawHead(); }
          doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(20);
          r.cells.forEach((c, i) => doc.text(c, xs[i] + 4, y, { lineHeightFactor: LINE / 8.5 }));
          doc.setDrawColor(230); doc.setLineWidth(0.5); doc.line(MX, y + r.h - 9, PAGE_W - MX, y + r.h - 9);
          y += r.h;
        }
        y += 6;
      },
    };
  };

  header();
  // ── Título y descripción ─────────────────────────────────────────────
  doc.setFont('helvetica', 'bold'); doc.setFontSize(15);
  const titleLines = wrap(p.title, CONTENT_W);
  doc.text(titleLines, MX, y, { lineHeightFactor: 1.15 }); y += 17 * (titleLines.length - 1) + 10;
  if (p.description) { y += 4; paragraph(p.description).draw(); } else y += 6;
  if (draft && D) {
    const msg = wrap(`DOCUMENTO NO APROBADO - Estado de aprobación: ${D.approval.label}. No constituye la versión oficial de la posición${D.officialVersion ? `; la versión oficial vigente es la ${D.officialVersion}` : ''}.`, CONTENT_W - 16);
    const h = msg.length * LINE + 10;
    doc.setFillColor(253, 236, 234); doc.setDrawColor(200, 60, 50); doc.setLineWidth(0.8); doc.rect(MX, y - 4, CONTENT_W, h, 'FD');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(160, 30, 20); doc.text(msg, MX + 8, y + 7, { lineHeightFactor: LINE / 9 });
    doc.setTextColor(20); y += h + 8;
  }

  section('Identificación', [fields([
    ['Código', p.code ?? ''], ['Estado', STATUS[p.status] ?? p.status],
    ['Empresa', company ? `${company.code} · ${company.legalName || company.name}` : ''], ['Tipo de posición', named(p.positionType)],
    ['Vigencia desde', day(p.effectiveFrom)], ['Vigencia hasta', p.effectiveTo && !p.effectiveTo.startsWith('9999') ? day(p.effectiveTo) : 'Indefinida'],
    ['Estado administrativo', named(p.adminStatus)], ['Versión de la posición', D ? String(D.version.number) : version ? String(version.version) : ''],
    ['RUT de la empresa', (D?.company.rut ?? company?.rut) || 'No registrado en el mantenedor de Empresas'],
    ['Dirección de la empresa', [D?.company.address ?? company?.address, D?.company.city ?? company?.city].filter(Boolean).join(', ') || 'No registrada en el mantenedor de Empresas'],
  ])]);

  // ── Estructura organizacional: dependencia jerárquica, establecimiento, lugar y ubicación física ─
  const chain = unitChain(p.department);
  const place = (n: (Named & { attributes?: Record<string, unknown> | null }) | null | undefined) => {
    if (!n) return '';
    const a = n.attributes ?? {}, addr = [a.direccion, a.comuna, a.region].filter(Boolean).join(', ');
    return `${named(n)}${addr ? ` (${addr})` : ''}`;
  };
  // Establecimiento, lugar de prestación y ubicación física: si coinciden, se muestran una sola vez (con la dirección).
  const locGroups: Array<{ key: string; labels: string[]; value: string }> = [];
  ([['Establecimiento', p.establishment], ['Lugar de prestación de servicios', p.workplace], ['Ubicación física', p.physicalLocation]] as Array<[string, Named & { attributes?: Record<string, unknown> | null }]>)
    .forEach(([label, n]) => {
      const key = named(n); if (!key) return;
      const g = locGroups.find((x) => x.key === key), v = place(n);
      if (g) { g.labels.push(label); if (v.length > g.value.length) g.value = v; } else locGroups.push({ key, labels: [label], value: v });
    });
  const joinLabels = (l: string[]) => [l[0], ...l.slice(1).map((x) => x.charAt(0).toLowerCase() + x.slice(1))].join(', ').replace(/, ([^,]*)$/, ' y $1');
  const locations = locGroups.map((g) => [joinLabels(g.labels), g.value] as [string, string]);
  const children = (p.childPositions ?? []).map((ch) => `${ch.code ?? ''} ${ch.title}${ch.status !== 'ACTIVE' ? ' (inactiva)' : ''}`.trim());
  section('Estructura organizacional', [
    fields([
      ['Unidad organizacional', chain.length ? chain.join(' > ') : ''], ['Posición superior', parentPositionLabel(p)],
    ]),
    ...(locations.length ? [fields(locations, true)] : []),
    ...(children.length ? [bullets('Posiciones dependientes', children, '', 2)] : []),
  ]);

  // ── Cargo y clasificación: heredado del cargo vs. excepción de la posición, con su justificación ─
  const c = p.cargo;
  const exception = !!(p.occupationalFamily && c?.occupationalFamily && named(p.occupationalFamily) !== named(c.occupationalFamily))
    || !!(p.responsibilityLevel && c?.responsibilityLevel && named(p.responsibilityLevel) !== named(c.responsibilityLevel));
  const reason = String(p.classificationOverrideReason ?? '').trim();
  section('Cargo y clasificación', [
    fields([
      ['Cargo', named(c)], ['Clasificación del cargo', named(c?.classification)],
      ['Familia ocupacional', classified(p.occupationalFamily, c?.occupationalFamily)], ['Nivel de responsabilidad', classified(p.responsibilityLevel, c?.responsibilityLevel)],
      ['Categoría profesional', named(c?.professionalCategory) ? `${named(c?.professionalCategory)} (del cargo)` : ''], ['Grado o clasificación', named(p.grade)],
    ]),
    ...(exception || reason ? [fields([['Justificación de la excepción', reason || (exception ? 'No registrada' : '')]], true)] : []),
  ]);

  // ── Dotación y presupuesto: dotación, jornada, FTE (3 decimales) y presupuesto en una sola sección ─
  const k = p.capacity;
  const hours = (v: unknown) => (isNum(v) ? `${num(v, 2)} h` : '');
  section('Dotación y presupuesto', [
    fields([
      ['Modalidad de ocupación', OCCUPANCY[p.occupancyMode ?? ''] ?? p.occupancyMode ?? ''], ['Modalidad de jornada', named(p.workdayModality)],
      ['Cupos autorizados', k ? num(k.authorizedSlots) : num(p.authorizedSlots)], ['Cupos ocupados', k ? num(k.occupiedSlots) : ''],
      ['Cupos disponibles', k ? num(k.availableSlots) : ''], ['Estado de ocupación', k ? `${capitalize(k.status)}${k.overAllocated ? ' (sobre la dotación)' : ''}` : ''],
      ['Jornada semanal autorizada', hours(k?.authorizedHours ?? p.authorizedWeeklyHours)], ['Jornada completa de referencia', hours(k?.referenceHours ?? p.referenceWeeklyHours)],
      ['Horas ocupadas', k ? hours(k.occupiedHours) : ''], ['Horas disponibles', k ? hours(k.availableHours) : ''],
      ['FTE autorizado', k ? fixed(k.authorizedFte) : ''], ['FTE ocupado', k ? fixed(k.occupiedFte) : ''],
      ['Presupuesto asociado', isNum(p.budgetAmount) ? `${money(p.budgetAmount)} ${BUDGET_PERIOD[p.budgetPeriodicity ?? ''] ?? '(período no informado)'}` : ''], ['Estado presupuestario', named(p.budgetStatus)],
    ]),
    ...(p.staffingDefined === false ? [paragraph('Dotación no definida: la capacidad no se valida al contratar.', true)] : []),
  ]);

  // ── Centros de costo y banda salarial ────────────────────────────────
  const b = p.salaryBand, cur = b?.currency ?? 'CLP';
  section('Centros de costo y banda salarial', [
    fields([['Centro de costo principal', named(p.costCenter)], ['Banda salarial', named(b)]]),
    table('', ['Centro de costo', 'Distribución'], [0.8, 0.2], (p.costCenterAllocations ?? []).map((a) => [named(a.costCenter), `${num(a.percentage, 2)} %`]), 'Sin distribución adicional de centros de costo.'),
    fields([
      ['Moneda y periodicidad de la banda', b ? `${cur}${b.periodicity ? ` · ${capitalize(b.periodicity)}` : ''}` : ''], ['Jornada de referencia de la banda', b?.referenceWeeklyHours ? `${num(b.referenceWeeklyHours, 2)} h semanales` : ''],
      ['Mínimo', b ? money(b.minValue, cur) : ''], ['Referencial', b ? money(b.referenceValue, cur) : ''], ['Máximo', b ? money(b.maxValue, cur) : ''],
    ]),
    paragraph('La banda salarial es una referencia del puesto; no corresponde a la remuneración pactada en ningún contrato.', true),
  ]);

  // ── Requisitos profesionales: obligatorios y deseables, con observaciones; sin repetir información idéntica ─
  const reqs = p.professionalRequirements ?? [];
  const reqRow = (r: (typeof reqs)[number]) => [REQ_TYPE[r.catalogItem.catalogType] ?? r.catalogItem.catalogType,
    // Profesiones y especialidades: solo el nombre (sus códigos son identificadores internos del importador).
    `${r.catalogItem.catalogType === 'PROFESSIONAL_REQUIREMENT' ? named(r.catalogItem) : r.catalogItem.name || named(r.catalogItem)}${r.catalogItem.parent && r.catalogItem.catalogType === 'PROFESSIONAL_SPECIALTY' ? ` (profesión: ${r.catalogItem.parent.name})` : ''}`, r.notes ?? ''];
  const reqTable = (mandatory: boolean, label: string) => {
    const rows = reqs.filter((r) => r.mandatory === mandatory).sort((a, b2) => (Object.keys(REQ_TYPE).indexOf(a.catalogItem.catalogType) - Object.keys(REQ_TYPE).indexOf(b2.catalogItem.catalogType))).map(reqRow);
    const withNotes = rows.some((r) => r[2]);
    return withNotes ? table(label, ['Tipo', 'Requisito', 'Observación'], [0.2, 0.45, 0.35], rows, `Sin requisitos ${mandatory ? 'obligatorios' : 'deseables'} registrados.`)
      : table(label, ['Tipo', 'Requisito'], [0.22, 0.78], rows.map((r) => r.slice(0, 2)), `Sin requisitos ${mandatory ? 'obligatorios' : 'deseables'} registrados.`);
  };
  const rq = p.requirements ?? {};
  const known = new Set(reqs.map((r) => norm(r.catalogItem.name)));
  const textReqs = TEXT_REQS.map(([key, label]) => [label, key === 'experienciaMinimaMeses' && isNum(rq[key]) ? `${num(rq[key])} meses` : listText(rq[key])] as [string, string])
    .filter(([, v]) => v && !known.has(norm(v)));
  const cargoEdu = String(c?.educationRequirements ?? '').trim();
  const eduDup = !cargoEdu || textReqs.some(([, v]) => norm(v) === norm(cargoEdu));
  const otherReqs = [...textReqs, ...(eduDup ? [] : [['Formación (según el cargo)', cargoEdu] as [string, string]])];
  section('Requisitos profesionales', [
    reqTable(true, 'Obligatorios'), reqTable(false, 'Deseables'),
    ...(otherReqs.length ? [fields(otherReqs, true)] : []),
  ]);

  // ── Competencias: perfil, heredadas del cargo y específicas de la posición, como listas individuales ─
  // Los grupos «Observaciones…» del texto del cargo son notas, no competencias: se muestran como observación.
  const allGroups = cargoCompetencyGroups(c?.competencies);
  const groups = allGroups.filter((g) => !/^observaci/i.test(g.title));
  const noteGroups = allGroups.filter((g) => /^observaci/i.test(g.title));
  // Las observaciones del cargo sobre el régimen van en «Regímenes laborales»; las demás, en Competencias.
  const isRegimeNote = (g: { title: string }) => /r[eé]gimen/i.test(g.title);
  const notes = noteGroups.filter((g) => !isRegimeNote(g)).map((g) => `${g.title}: ${g.items.join('; ')}.`);
  const regimeNotes = noteGroups.filter(isRegimeNote).map((g) => `${g.items.join('; ')}.`);
  const cargoItems = new Set(groups.flatMap((g) => g.items.map(norm)));
  const posComp = (Array.isArray(rq.competencias) ? rq.competencias : listText(rq.competencias).split(/\s*;\s*/)).map((x) => String(x).trim()).filter(Boolean);
  const specific = posComp.filter((x) => !cargoItems.has(norm(x)));
  const shared = posComp.length - specific.length;
  section('Competencias', [
    fields([['Perfil de competencias', named(c?.competencyProfile) ? `${named(c?.competencyProfile)} (del cargo)` : '']], true),
    ...(groups.length ? groups.map((g) => bullets(`Heredadas del cargo${g.title ? ` · ${g.title}` : ''}`, g.items, '', 2)) : [bullets('Heredadas del cargo', [], 'El cargo no registra competencias.', 2)]),
    bullets('Específicas de la posición', specific, posComp.length ? 'Todas las competencias de la posición coinciden con las del cargo.' : 'La posición no registra competencias propias.', 2),
    ...notes.map((n) => paragraph(`Observación del cargo · ${n}`, true)),
    ...(shared > 0 && specific.length ? [paragraph(shared === 1 ? '1 competencia de la posición coincide con las del cargo y se muestra una sola vez.' : `${shared} competencias de la posición coinciden con las del cargo y se muestran una sola vez.`, true)] : []),
  ]);

  // ── Regímenes laborales y perfil sectorial ───────────────────────────
  section('Regímenes laborales y perfil sectorial', [fields([
    // Solo la denominación del régimen (el código es técnico).
    ['Regímenes permitidos', (p.laborRegimes ?? []).map((r) => r.laborRegime?.name || r.laborRegime?.code || '').filter(Boolean).join('; ') || 'Sin restricción (cualquier régimen)'],
    ['Perfil sectorial', p.sectorProfile ? `${named(p.sectorProfile)}${p.sectorProfile.version ? ` (v${p.sectorProfile.version})` : ''}` : ''],
    ...Object.entries(p.sectorAttributes ?? {}).map(([kk, v]) => [kk, listText(v)] as [string, string]),
  ]), ...regimeNotes.map((n) => paragraph(`Observación del cargo: ${n}`, true))]);

  // ── Aprobación, firma y verificación (emitir el PDF no crea versiones) ─────────────────────────
  const at = (v?: string | null) => (v ? `${formatInstant(v, tz)} (${zoneLabel(v, tz).replace('GMT', 'UTC')})` : '');
  // La fecha va en su propia línea: así no se corta en un guion al ajustar el texto.
  const actor = (a: Actor) => (a ? `${identityText(a.identity, a.by)}${a.at ? `
${at(a.at)}` : ''}` : '');
  const qrBlock = (): Block => {
    const SIZE = 92, H = SIZE + 16;
    return {
      measure: () => H, first: () => H,
      draw: () => {
        fit(H);
        const m = qrMatrix(verifyUrl), n = m.length, cell = SIZE / n, x0 = PAGE_W - MX - SIZE, y0 = y - 6;
        doc.setFillColor(255, 255, 255); doc.rect(x0 - 4, y0 - 4, SIZE + 8, SIZE + 8, 'F');
        doc.setFillColor(0, 0, 0);
        for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (m[r][c]) doc.rect(x0 + c * cell, y0 + r * cell, cell + 0.05, cell + 0.05, 'F');
        const tw = CONTENT_W - SIZE - 24;
        doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(...GREY); doc.text(pdfText('CÓDIGO DE VERIFICACIÓN'), MX, y);
        doc.setFont('courier', 'bold'); doc.setFontSize(15); doc.setTextColor(20); doc.text(D!.verification.code, MX, y + 18);
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
        const info = wrap(`Verifique esta versión, su estado de aprobación, firma y vigencia, y la integridad del archivo en: ${verifyUrl}`, tw);
        doc.text(info, MX, y + 34, { lineHeightFactor: LINE / 8.5 });
        doc.setFont('helvetica', 'italic'); doc.setFontSize(7.5); doc.setTextColor(...GREY);
        doc.text(wrap('El código y el QR identifican la versión registrada en GPR; no constituyen por sí mismos una firma electrónica ni garantizan que cualquier PDF que los contenga sea auténtico.', tw), MX, y + 38 + info.length * LINE, { lineHeightFactor: 1.2 });
        doc.setTextColor(20); y += H;
      },
    };
  };
  const sig = D?.signature;
  section(D ? 'Aprobación, firma y verificación' : 'Versión y emisión', [fields([
    ['Versión de la posición', D ? `${D.version.number} (${CHANGE[D.version.changeType] ?? capitalize(D.version.changeType)})` : version ? `${version.version} (${CHANGE[version.changeType] ?? capitalize(version.changeType)})` : ''],
    ['Vigente desde la versión', D ? day(D.version.effectiveDate) : version ? day(version.effectiveDate) : ''],
    ...(D ? [
      ['Estado de la versión', D.versionStatusLabel] as [string, string],
      ['Estado de aprobación', D.approval.label] as [string, string],
      ['Registrada por', identityText(D.version.registrant, D.version.performedBy)] as [string, string],
      ['Fecha y hora de registro', at(D.version.performedAt)] as [string, string],
      ...(D.approval.submitted ? [['Enviada a revisión por', actor(D.approval.submitted)] as [string, string]] : []),
      ...(D.approval.reviewed ? [['Revisada por', actor(D.approval.reviewed)] as [string, string]] : []),
      ['Aprobada por', D.approval.approvedBy ? actor(D.approval.approvedBy) : 'Sin aprobación registrada'] as [string, string],
      ...(D.approval.rejected ? [['Rechazada por', `${actor(D.approval.rejected)} · Observación: ${D.approval.rejected.reason ?? ''}`] as [string, string]] : []),
      ['Documento de origen y autorización', D.origin ? `${D.origin.tipoLabel} N° ${D.origin.numeroDocumento} (registro ${D.origin.numero}${D.origin.vinculo === 'REGULARIZACION' ? ', regularización documental' : D.origin.vinculo === 'CORRECCION' ? ', corrección de registro' : ''})${D.origin.complementarios ? ` + ${D.origin.complementarios} documento(s) complementario(s)` : ''}` : D.pendingRegularization ? 'PENDIENTE DE REGULARIZACIÓN: la versión no tiene documento de origen vinculado' : 'No registrado'] as [string, string],
      ...(D.origin ? [
        ['Emisión y autorización del documento', `Emitido el ${day(D.origin.fechaEmision)} · autorizado el ${day(D.origin.fechaAutorizacion)}`] as [string, string],
        ['Autoridad competente', D.origin.autoridad] as [string, string],
        ['Fecha efectiva autorizada', day(D.origin.fechaEfectiva)] as [string, string],
        ['Firma de origen', `${D.origin.firmaOrigen}. ${D.origin.verificacionFirma}`] as [string, string],
      ] : []),
      ['Firma electrónica', sig ? `${sig.label}${sig.signers.length ? ` · ${sig.signers.map((x) => `${ROLE_LABEL[x.role] ?? x.role}: ${x.fullName} (${x.status === 'FIRMADO' ? `firmó ${at(x.actedAt)}` : x.status.toLowerCase()})`).join('; ')}` : ''}` : ''] as [string, string],
      ['Modalidad de firma de aprobación GPR', D.approval.approved || D.finalIssue ? FES_SHORT : 'Se firma al aprobarse (firma electrónica simple con TOTP)'] as [string, string],
      ...(D.finalIssue ? [['Identificador de la firma', `${D.finalIssue.intentId} · firmada el ${at(D.finalIssue.signedAt)}`] as [string, string]] : []),
      ['Tipo de ficha', draft ? 'PRELIMINAR: no constituye la ficha oficial de la posición' : D.finalIssue || D.officialDocument ? 'OFICIAL: versión aprobada y firmada' : 'Copia de una versión aprobada'] as [string, string],
      ['Documento oficial', D.finalIssue ? 'Este archivo es la ficha oficial: se conserva como original inmutable en Gestión Documental y las descargas posteriores lo recuperan sin regenerarlo' : D.officialDocument ? `${D.officialDocument.number} en Gestión Documental (${D.officialDocument.status})` : D.approval.approved ? 'Aún no registrado en Gestión Documental' : 'No corresponde (versión no aprobada)'] as [string, string],
    ] : []),
    ['Fecha y hora de emisión', issued], ['Origen', 'GPR · Posiciones'],
  ], true),
  ...(sig?.simulated && sig.legend ? [paragraph(`${sig.legend}.`, false)] : []),
  ...(D ? [qrBlock(), paragraph(D.approval.approved || D.finalIssue
    ? 'La firma de aprobación GPR certifica que el registro corresponde al documento de origen autorizado y que se cumplió el procedimiento de control; no sustituye ni subsana la firma de origen de la autoridad competente. Es una firma electrónica simple con autenticación reforzada (TOTP), no una firma electrónica avanzada.'
    : 'Ficha preliminar: la versión no está aprobada ni firmada. La emisión de este PDF no crea una nueva versión de la posición ni reemplaza documentos previamente firmados.', true)] : [])]);

  // ── Pie con paginación ───────────────────────────────────────────────
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setDrawColor(220); doc.setLineWidth(0.5); doc.line(MX, PAGE_H - 40, PAGE_W - MX, PAGE_H - 40);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(...GREY);
    doc.text(pdfText(`GPR · Ficha de Posición Organizacional · ${p.code ?? ''} · ${D ? `versión ${D.version.number}` : version ? `versión ${version.version}` : 'sin versión'}${D ? ` · ${draft ? 'NO APROBADA' : 'aprobada'}` : ''}`), MX, PAGE_H - 28);
    doc.text(pdfText(`${D ? `Verificación ${D.verification.code} · ` : ''}emitida el ${issued}`), MX, PAGE_H - 19);
    doc.text(pdfText(`Página ${i} de ${pages}`), PAGE_W - MX, PAGE_H - 28, { align: 'right' });
  }
  return doc;
}

/** LOGO-01: la ficha usa el logotipo corporativo registrado de la empresa de la posición (sin logotipo, solo su identificación). */
/**
 * DOC-01: dirección pública base del QR y del enlace de verificación. Se configura por ambiente con
 * VITE_PUBLIC_BASE_URL (p. ej. https://gpr.miempresa.cl); sin configurar, usa el origen desde el que se emite.
 */
export function publicVerifyBaseUrl(env: Record<string, string | undefined> = import.meta.env as Record<string, string | undefined>, origin = typeof window !== 'undefined' ? window.location.origin : ''): string {
  return (env.VITE_PUBLIC_BASE_URL?.trim() || origin).replace(/\/+$/, '');
}

const sha256Hex = async (buf: ArrayBuffer) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');

/**
 * DOC-01: emite la ficha con sus antecedentes documentales (código estable, QR, aprobación y firma), registra la huella
 * del archivo emitido para su verificación y la descarga. No crea versiones de la posición.
 */
export async function emitPositionPdf(p: PositionDetail, opts: { register?: boolean } = {}) {
  const d = await api.get<FichaDocument>(`/positions/${encodeURIComponent(p.id)}/document`);
  const logo = await loadCompanyLogo((p.legalEntityId as string | undefined) ?? (p.legalEntity as { id?: string } | null | undefined)?.id);
  const doc = buildPositionPdf(p, { logo, doc: d, verifyBaseUrl: publicVerifyBaseUrl() });
  const bytes = doc.output('arraybuffer');
  const fileSha256 = await sha256Hex(bytes);
  await api.post(`/document-verification/${encodeURIComponent(d.verification.code)}/issuances`, { fileSha256, sizeBytes: bytes.byteLength, watermark: d.approval.approved ? undefined : NOT_APPROVED_MARK });
  return { doc, bytes, fileSha256, data: d, fileName: `ficha-posicion-${(p.code ?? p.id).replace(/[^a-zA-Z0-9-]/g, '')}-v${d.version.number}${d.approval.approved ? '' : '-borrador'}.pdf`, register: opts.register };
}

export async function downloadPositionPdf(p: PositionDetail) {
  // DOC-02: la ficha oficial aprobada y firmada se recupera tal como se conservó (original inmutable), sin regenerarla.
  const d = await api.get<FichaDocument>(`/positions/${encodeURIComponent(p.id)}/document`);
  if (d.approval.approved && d.officialDocument) { await downloadFile(`/positions/${encodeURIComponent(p.id)}/versions/${d.version.number}/official-pdf`, `ficha-posicion-${p.code ?? p.id}-v${d.version.number}-oficial.pdf`); return d; }
  const r = await emitPositionPdf(p);
  r.doc.save(r.fileName);
  return r.data;
}

/**
 * DOC-02: aprobar y firmar. (1) El servidor fija la intención de firma (hora e identidad); (2) el navegador compone la
 * ficha OFICIAL con esos antecedentes; (3) el servidor verifica TOTP, declaración y PDF, y en una sola transacción
 * conserva la ficha en Gestión Documental, registra la firma y aprueba. Si algo falla, la versión sigue pendiente.
 */
export async function approveAndSignPosition(p: PositionDetail, version: number, totp: string) {
  const it = await api.post<{ intentId: string; final: boolean; prospective: FichaDocument | null }>(`/positions/${encodeURIComponent(p.id)}/versions/${version}/signature-intent`, {});
  const fd = new FormData();
  let bytes: ArrayBuffer;
  if (it.prospective) {
    const logo = await loadCompanyLogo((p.legalEntityId as string | undefined) ?? (p.legalEntity as { id?: string } | null | undefined)?.id);
    bytes = buildPositionPdf(p, { logo, doc: it.prospective, verifyBaseUrl: publicVerifyBaseUrl(), issuedAt: new Date(it.prospective.finalIssue!.signedAt) }).output('arraybuffer');
  } else {
    // Firma intermedia (política con varias firmas): se firma el contenido; la ficha oficial la emite la última firma.
    const d = await api.get<FichaDocument>(`/positions/${encodeURIComponent(p.id)}/document?version=${version}`);
    const logo = await loadCompanyLogo((p.legalEntityId as string | undefined) ?? (p.legalEntity as { id?: string } | null | undefined)?.id);
    bytes = buildPositionPdf(p, { logo, doc: { ...d, finalIssue: { intentId: it.intentId, signedAt: new Date().toISOString() } }, verifyBaseUrl: publicVerifyBaseUrl() }).output('arraybuffer');
  }
  fd.append('file', new Blob([bytes], { type: 'application/pdf' }), `ficha-${p.code ?? p.id}-v${version}.pdf`);
  fd.append('intentId', it.intentId); fd.append('totp', totp.trim()); fd.append('declaration', 'true');
  return postForm<{ final: boolean; documentSha256: string }>(`/positions/${encodeURIComponent(p.id)}/versions/${version}/approve-sign`, fd);
}

/** Registra la ficha OFICIAL (versión aprobada) en Gestión Documental; una versión tiene un único documento oficial. */
export async function registerOfficialPositionPdf(p: PositionDetail) {
  const r = await emitPositionPdf(p);
  const fd = new FormData(); fd.append('file', new Blob([r.bytes], { type: 'application/pdf' }), r.fileName);
  return postForm(`/positions/${encodeURIComponent(p.id)}/versions/${r.data.version.number}/official-document`, fd);
}
