import { jsPDF, AcroFormTextField, AcroFormCheckBox } from 'jspdf';
import { pdfText, type PositionDetail } from './positionPdf';
import { ROOT_POSITION_LABEL } from './positionRules';
import { LOGO_ALIAS, LOGO_COMPRESSION } from './companyLogo';

/**
 * DOC-02 — Formulario de Definición y Solicitud de Posición Organizacional (FDSPO).
 * Es el DOCUMENTO DE ORIGEN que completan y firman las autoridades competentes ANTES del registro en GPR; no es la
 * ficha oficial de posición GPR. Sus campos corresponden exactamente a los del mantenedor de posiciones
 * (CreatePositionDto); no incluye antecedentes técnicos que GPR genera (versión, código de verificación, ocupación).
 * Generarlo no crea posiciones, no modifica registros y no crea versiones.
 */
export const FDSPO_VERSION = 'FDSPO v1.0 (diciembre 2026)';
export type FdspoMovement = 'CREACION' | 'MODIFICACION' | 'SUPRESION';
export type FdspoField = { key: string; label: string; dtoKey: string | null; required?: boolean; lines?: number; catalog?: boolean; hint?: string };
export type FdspoSection = { title: string; fields: FdspoField[]; movements?: FdspoMovement[] };

/** Campos de la solicitud (no son datos de la posición): identifican el acto y su autorización. */
const META = (key: string, label: string, extra: Partial<FdspoField> = {}): FdspoField => ({ key, label, dtoKey: null, ...extra });
export const FDSPO_SECTIONS: FdspoSection[] = [
  { title: '1. Identificación de la empresa y de la solicitud', fields: [
    META('empresa', 'Empresa (razón social y RUT)', { required: true }), META('solicitudNumero', 'N° de la solicitud', { required: true }), META('fechaSolicitud', 'Fecha de la solicitud (AAAA-MM-DD)', { required: true }),
    META('unidadSolicitante', 'Unidad o autoridad solicitante', { required: true }),
  ] },
  { title: '3. Identificación de la posición', fields: [
    { key: 'code', label: 'Código de la posición', dtoKey: 'code', required: true },
    { key: 'title', label: 'Denominación de la posición', dtoKey: 'title', required: true },
    { key: 'cargoId', label: 'Cargo (código y denominación)', dtoKey: 'cargoId', required: true, catalog: true },
    { key: 'positionTypeId', label: 'Tipo de posición', dtoKey: 'positionTypeId', catalog: true },
    { key: 'occupationalFamilyId', label: 'Familia ocupacional', dtoKey: 'occupationalFamilyId', catalog: true, hint: 'por defecto, la del cargo' },
    { key: 'responsibilityLevelId', label: 'Nivel de responsabilidad', dtoKey: 'responsibilityLevelId', catalog: true, hint: 'por defecto, el del cargo' },
    { key: 'gradeId', label: 'Grado o clasificación', dtoKey: 'gradeId', catalog: true },
    { key: 'classificationOverrideReason', label: 'Justificación si la familia o el nivel se apartan del cargo', dtoKey: 'classificationOverrideReason', lines: 2 },
    { key: 'description', label: 'Descripción, propósito, funciones y responsabilidades de la posición', dtoKey: 'description', required: true, lines: 8 },
  ] },
  { title: '4. Dependencia, organización y localización', fields: [
    { key: 'departmentId', label: 'Unidad organizacional (código y nombre)', dtoKey: 'departmentId', required: true, catalog: true, hint: 'el área corresponde a las unidades superiores de esta unidad' },
    { key: 'parentPositionId', label: `Posición superior (código y denominación) o «${ROOT_POSITION_LABEL}»`, dtoKey: 'parentPositionId', catalog: true, hint: 'la máxima autoridad puede carecer de posición superior' },
    { key: 'establishmentId', label: 'Establecimiento', dtoKey: 'establishmentId', catalog: true },
    { key: 'workplaceId', label: 'Lugar de prestación de servicios', dtoKey: 'workplaceId', catalog: true },
    { key: 'physicalLocationId', label: 'Ubicación física (dirección o recinto; distinta de la unidad y del centro de costo)', dtoKey: 'physicalLocationId', catalog: true },
    { key: 'costCenterId', label: 'Centro de costo principal', dtoKey: 'costCenterId', catalog: true },
    { key: 'costCenterAllocations', label: 'Distribución entre centros de costo (código y porcentaje; suma 100 %)', dtoKey: 'costCenterAllocations', lines: 2 },
  ] },
  { title: '5. Formación académica, experiencia y conocimientos', fields: [
    { key: 'formacion', label: 'Formación académica requerida', dtoKey: 'requirements.formacion', lines: 2 },
    { key: 'professionalRequirements', label: 'Profesiones, especialidades y habilitaciones (código, denominación, obligatoria o deseable)', dtoKey: 'professionalRequirements', catalog: true, lines: 3 },
    { key: 'experienciaMinimaMeses', label: 'Experiencia mínima (meses)', dtoKey: 'requirements.experienciaMinimaMeses' },
    { key: 'habilitaciones', label: 'Habilitaciones (separadas por ;)', dtoKey: 'requirements.habilitaciones' },
    { key: 'certificaciones', label: 'Certificaciones y conocimientos (separados por ;)', dtoKey: 'requirements.certificaciones', lines: 2 },
    { key: 'otros', label: 'Otros requisitos', dtoKey: 'requirements.otros', lines: 2 },
  ] },
  { title: '6. Perfil de competencias técnicas y conductuales', fields: [
    { key: 'competencias', label: 'Competencias específicas de la posición (separadas por ;; las del cargo se heredan)', dtoKey: 'requirements.competencias', lines: 3 },
    { key: 'sectorProfileId', label: 'Perfil sectorial y sus atributos (si corresponde)', dtoKey: 'sectorProfileId', catalog: true, lines: 2 },
  ] },
  { title: '7. Dotación, jornada y antecedentes presupuestarios', fields: [
    { key: 'occupancyMode', label: 'Modalidad de ocupación (individual, compartida o múltiple)', dtoKey: 'occupancyMode' },
    { key: 'authorizedSlots', label: 'Cupos autorizados', dtoKey: 'authorizedSlots' },
    { key: 'authorizedWeeklyHours', label: 'Horas semanales autorizadas (total)', dtoKey: 'authorizedWeeklyHours' },
    { key: 'referenceWeeklyHours', label: 'Jornada de referencia (horas por cupo)', dtoKey: 'referenceWeeklyHours' },
    { key: 'workdayModalityId', label: 'Modalidad de jornada', dtoKey: 'workdayModalityId', catalog: true },
    { key: 'laborRegimeIds', label: 'Regímenes laborales admitidos', dtoKey: 'laborRegimeIds', catalog: true },
    { key: 'salaryBandId', label: 'Banda salarial de referencia', dtoKey: 'salaryBandId', catalog: true },
    { key: 'budgetAmount', label: 'Monto del presupuesto asociado', dtoKey: 'budgetAmount' },
    { key: 'budgetPeriodicity', label: 'Período del presupuesto (anual o mensual)', dtoKey: 'budgetPeriodicity' },
    { key: 'budgetStatusId', label: 'Estado presupuestario', dtoKey: 'budgetStatusId', catalog: true },
    { key: 'adminStatusId', label: 'Estado administrativo', dtoKey: 'adminStatusId', catalog: true },
  ] },
  { title: '8. Vigencia y justificación', fields: [
    { key: 'effectiveFrom', label: 'Fecha efectiva (vigencia desde, AAAA-MM-DD)', dtoKey: 'effectiveFrom', required: true },
    { key: 'effectiveTo', label: 'Vigencia hasta (si es transitoria)', dtoKey: 'effectiveTo' },
    { key: 'reason', label: 'Justificación de la solicitud', dtoKey: 'reason', required: true, lines: 4 },
  ] },
];
/** Campos del DTO que el formulario no solicita por ser técnicos o derivados (no los define la autoridad). */
export const FDSPO_EXCLUDED: Record<string, string> = {
  status: 'Lo determina el tipo de movimiento (creación activa; supresión inactiva)',
  effectiveDate: 'Lo fija GPR desde la fecha efectiva autorizada del documento de origen',
  staffingDefined: 'Indicador técnico de GPR',
  sectorAttributes: 'Se registran junto con el perfil sectorial (campo 6)',
  originDocumentId: 'Vínculo técnico con el documento de origen, que asigna GPR',
  'requirements.titulo': 'Los títulos se indican en la tabla de profesiones (catálogo), no como texto libre',
  'requirements.especialidad': 'Las especialidades se indican en la tabla de requisitos profesionales (catálogo)',
};
export const fdspoDtoKeys = () => FDSPO_SECTIONS.flatMap((s) => s.fields).map((f) => f.dtoKey).filter((k): k is string => !!k);

type Named = { code?: string | null; name?: string | null; title?: string | null } | null | undefined;
const nm = (x: Named) => (x ? [x.code, x.name ?? x.title].filter(Boolean).join(' - ') : '');
const list = (v: unknown) => (Array.isArray(v) ? v.join('; ') : v === null || v === undefined ? '' : String(v));
/** Valor actualmente registrado (versión de referencia) para el formulario de modificación o supresión. */
export function currentValue(p: PositionDetail, key: string): string {
  const r = (p.requirements ?? {}) as Record<string, unknown>;
  const d = p as Record<string, unknown>;
  switch (key) {
    case 'cargoId': return nm(p.cargo as Named);
    case 'departmentId': return nm(p.department as Named);
    case 'parentPositionId': return p.parentPosition ? nm(p.parentPosition as Named) : ROOT_POSITION_LABEL;
    case 'costCenterId': return nm(p.costCenter);
    case 'costCenterAllocations': return (p.costCenterAllocations ?? []).map((a) => `${nm(a.costCenter)} ${Number(a.percentage)} %`).join('; ');
    case 'professionalRequirements': return (p.professionalRequirements ?? []).map((x) => `${nm(x.catalogItem)} (${x.mandatory ? 'obligatoria' : 'deseable'})`).join('; ');
    case 'laborRegimeIds': return (p.laborRegimes ?? []).map((x) => nm(x.laborRegime)).join('; ');
    case 'salaryBandId': return nm(p.salaryBand as Named);
    case 'sectorProfileId': return p.sectorProfile ? `${nm(p.sectorProfile)}${p.sectorAttributes ? ` · ${JSON.stringify(p.sectorAttributes)}` : ''}` : '';
    case 'formacion': case 'experienciaMinimaMeses': case 'habilitaciones': case 'certificaciones': case 'otros': case 'competencias': return list(r[key]);
    case 'effectiveFrom': case 'effectiveTo': return typeof d[key] === 'string' ? (d[key] as string).slice(0, 10) : '';
    case 'budgetPeriodicity': return p.budgetPeriodicity === 'ANUAL' ? 'Anual' : p.budgetPeriodicity === 'MENSUAL' ? 'Mensual' : '';
    case 'reason': return '';
    case 'budgetAmount': return p.budgetAmount === null || p.budgetAmount === undefined || p.budgetAmount === '' ? '' : `$ ${Number(p.budgetAmount).toLocaleString('es-CL')}`;
    default: {
      const rel = key.endsWith('Id') ? d[key.slice(0, -2)] : undefined;
      if (rel && typeof rel === 'object') return nm(rel as Named);
      return list(d[key]);
    }
  }
}

export interface FdspoOptions {
  movement: FdspoMovement; fillable: boolean; company?: { legalName?: string | null; name?: string | null; rut?: string | null; code?: string | null } | null;
  position?: PositionDetail | null; referenceVersion?: number | null; dependencies?: string[]; catalogs?: Record<string, Array<{ code?: string | null; name?: string | null; title?: string | null }>>;
  logo?: { data: string; width: number; height: number; format?: 'PNG' | 'JPEG' } | null; generatedAt?: Date; example?: Record<string, string>;
}

const PAGE_W = 612, PAGE_H = 792, MX = 40, W = PAGE_W - 2 * MX, BOTTOM = PAGE_H - 46;
const BLUE: [number, number, number] = [31, 95, 191], SOFT: [number, number, number] = [236, 242, 251], GREY: [number, number, number] = [105, 112, 122];
const MOV_LABEL: Record<FdspoMovement, string> = { CREACION: 'Creación', MODIFICACION: 'Modificación', SUPRESION: 'Supresión' };

export function buildFdspoPdf(o: FdspoOptions): jsPDF {
  const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  const at = o.generatedAt ?? new Date();
  const p = o.position ?? null;
  const ex = o.example ?? {};
  let y = 0, fieldNo = 0;
  const txt = (s: string, w: number) => doc.splitTextToSize(pdfText(s), w) as string[];
  const header = () => {
    doc.setFillColor(...BLUE); doc.rect(0, 0, PAGE_W, 6, 'F');
    let x = MX;
    if (o.logo) { const s = Math.min(150 / o.logo.width, 44 / o.logo.height); doc.addImage(o.logo.data, o.logo.format ?? 'PNG', MX, 16, o.logo.width * s, o.logo.height * s, LOGO_ALIAS, LOGO_COMPRESSION); x = MX + o.logo.width * s + 12; }
    doc.setFont('helvetica', 'bold'); doc.setFontSize(12.5); doc.setTextColor(20);
    doc.text(txt('Formulario de Definición y Solicitud de Posición Organizacional (FDSPO)', PAGE_W - MX - x), x, 30);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...GREY);
    doc.text(pdfText(`${o.company?.legalName || o.company?.name || 'Empresa: ________________________'}${o.company?.rut ? ` · RUT ${o.company.rut}` : ''} · ${FDSPO_VERSION} · Movimiento: ${MOV_LABEL[o.movement]}`), x, 52);
    doc.setTextColor(20); y = 72;
  };
  const footer = () => {
    const n = doc.getNumberOfPages();
    for (let i = 1; i <= n; i++) {
      doc.setPage(i); doc.setDrawColor(215); doc.line(MX, PAGE_H - 36, PAGE_W - MX, PAGE_H - 36);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(7.2); doc.setTextColor(...GREY);
      doc.text(pdfText(`${FDSPO_VERSION} · Documento de ORIGEN para la autoridad competente; no es la ficha oficial de posición GPR · ${o.fillable ? 'versión rellenable' : 'versión imprimible'}`), MX, PAGE_H - 25);
      doc.text(pdfText(`${o.example ? 'EJEMPLO FICTICIO · ' : ''}Página ${i} de ${n}`), PAGE_W - MX, PAGE_H - 15, { align: 'right' });
    }
  };
  const need = (h: number) => { if (y + h > BOTTOM) { doc.addPage(); header(); } };
  const title = (t: string) => { need(40); doc.setFillColor(...SOFT); doc.rect(MX, y, W, 17, 'F'); doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5); doc.setTextColor(...BLUE); doc.text(pdfText(t), MX + 6, y + 12); doc.setTextColor(20); y += 23; };
  const para = (s: string, size = 8, italic = false) => { doc.setFont('helvetica', italic ? 'italic' : 'normal'); doc.setFontSize(size); const l = txt(s, W); need(l.length * size * 1.25 + 4); doc.text(l, MX, y + size, { lineHeightFactor: 1.25 }); y += l.length * size * 1.25 + 6; };
  /** Recuadro de captura: texto fijo (precarga o ejemplo), campo rellenable o espacio para escribir a mano. */
  const box = (x: number, w: number, h: number, name: string, value = '') => {
    doc.setDrawColor(150); doc.setLineWidth(0.6); doc.rect(x, y, w, h);
    if (value) { doc.setFont('helvetica', 'normal'); doc.setFontSize(8.3); doc.text(txt(value, w - 8).slice(0, Math.max(1, Math.floor((h - 4) / 10))), x + 4, y + 11, { lineHeightFactor: 1.2 }); }
    else if (o.fillable) {
      const f = new AcroFormTextField();
      f.fieldName = `${name}_${++fieldNo}`; f.x = x + 1; f.y = y + 1; f.width = w - 2; f.height = h - 2; f.fontSize = 8.5; f.multiline = h > 24; f.value = '';
      doc.addField(f);
    } else if (h > 24) { doc.setDrawColor(225); for (let ly = y + 14; ly < y + h - 3; ly += 13) doc.line(x + 4, ly, x + w - 4, ly); }
  };
  const field = (f: FdspoField) => {
    const lines = f.lines ?? 1, h = lines === 1 ? 20 : 12 + lines * 13;
    const lab = `${f.label}${f.required ? ' *' : ''}${f.hint ? ` (${f.hint})` : ''}`;
    doc.setFont('helvetica', 'bold'); doc.setFontSize(7.8); const l = txt(lab, W);
    const mod = o.movement === 'MODIFICACION' && !!p && !!f.dtoKey && f.key !== 'reason';
    need(l.length * 10 + h + (mod ? 40 : 6));
    doc.setFont('helvetica', 'bold'); doc.setFontSize(7.8);
    doc.setTextColor(60); doc.text(l, MX, y + 8, { lineHeightFactor: 1.2 }); doc.setTextColor(20); y += l.length * 10 + 1;
    if (mod && p) {
      const cur = currentValue(p, f.key) || 'No informado';
      doc.setFont('helvetica', 'italic'); doc.setFontSize(7.6); doc.setTextColor(...GREY);
      const c = txt(`Información actualmente autorizada (versión ${o.referenceVersion ?? '—'}): ${cur}`, W); doc.text(c.slice(0, 4), MX, y + 8, { lineHeightFactor: 1.2 }); y += Math.min(4, c.length) * 9.5 + 2; doc.setTextColor(20);
      doc.setFont('helvetica', 'bold'); doc.setFontSize(7.4); doc.text(pdfText('Modificación solicitada (dejar en blanco si se mantiene):'), MX, y + 7); y += 10;
    }
    const company = f.key === 'empresa' && o.company ? `${o.company.legalName || o.company.name || ''}${o.company.rut ? ` · RUT ${o.company.rut}` : ''}` : '';
    box(MX, W, h, f.key, ex[f.key] ?? company); y += h + 7;
  };
  const check = (x: number, label: string, on: boolean, name: string) => {
    doc.setDrawColor(90); doc.rect(x, y, 10, 10);
    if (on) { doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.text('X', x + 2, y + 8.5); }
    else if (o.fillable) { const c = new AcroFormCheckBox(); c.fieldName = `${name}_${++fieldNo}`; c.x = x; c.y = y; c.width = 10; c.height = 10; c.appearanceState = 'Off'; doc.addField(c); }
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.text(pdfText(label), x + 15, y + 8.5);
  };

  header();
  // Instrucciones breves.
  doc.setFillColor(250, 246, 232); const ins = [
    'Instrucciones. Este formulario lo completan y firman las autoridades competentes ANTES de registrar la posición en GPR. El operador de GPR solo transcribe fielmente lo autorizado: no define posiciones, funciones, requisitos, dependencias ni presupuestos.',
    'Los campos con * son obligatorios. En los campos asociados a catálogos escriba el CÓDIGO y la denominación exactos (véase el anexo de códigos válidos). Distinga la ubicación física, la unidad organizacional y el centro de costo. Si el documento habilitante (resolución, decreto, acuerdo o acta) ya contiene todos los antecedentes, este formulario no es necesario; si los contiene en parte, se adjunta como complemento autorizado.',
    'Generar este formulario no crea ni modifica posiciones ni versiones en GPR.',
  ];
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7.9); const insL = ins.flatMap((s) => [...txt(s, W - 14), '']);
  doc.rect(MX, y, W, insL.length * 9.6 + 6, 'F'); doc.text(insL, MX + 7, y + 11, { lineHeightFactor: 1.2 }); y += insL.length * 9.6 + 14;

  title(FDSPO_SECTIONS[0].title);
  for (const f of FDSPO_SECTIONS[0].fields) field(f);
  title('2. Tipo de movimiento'); need(30);
  (['CREACION', 'MODIFICACION', 'SUPRESION'] as FdspoMovement[]).forEach((m, i) => check(MX + i * 170, MOV_LABEL[m], o.movement === m, `movimiento_${m}`)); y += 20;
  if (p) {
    para(`Posición de referencia: ${p.code ?? ''} - ${p.title}${o.referenceVersion ? ` · versión de referencia ${o.referenceVersion}` : ''} · estado actual: ${p.status === 'ACTIVE' ? 'activa' : 'inactiva'}.`, 8.5);
  }
  if (o.movement === 'SUPRESION') {
    title('3. Supresión de la posición');
    para('La supresión no elimina registros históricos: la posición queda inactiva desde la fecha efectiva autorizada. No procede mientras existan colaboradores con contratos vigentes o posiciones subordinadas activas.', 8);
    title('Dependencias relevantes detectadas por GPR al generar el formulario');
    if (o.dependencies?.length) for (const d of o.dependencies) para(`• ${d}`, 8.3); else para('No se detectaron contratos vigentes ni posiciones subordinadas activas a la fecha de generación.', 8.3);
    field({ key: 'effectiveFrom', label: 'Fecha efectiva de la supresión (AAAA-MM-DD)', dtoKey: 'effectiveTo', required: true });
    field({ key: 'dependencias', label: 'Tratamiento de colaboradores, posiciones subordinadas y otros vínculos', dtoKey: null, lines: 4 });
    field({ key: 'reason', label: 'Justificación de la supresión', dtoKey: 'reason', required: true, lines: 4 });
  } else {
    for (const s of FDSPO_SECTIONS.slice(1)) { title(s.title); for (const f of s.fields) field(f); }
  }

  // Autorizaciones y firmas (firma de ORIGEN: autoriza la decisión organizacional).
  title(`${o.movement === 'SUPRESION' ? '4' : '9'}. Validaciones, autorización y firmas de la autoridad competente`);
  para('Firma de origen: autoriza la decisión organizacional. Es distinta de la firma de aprobación GPR, que solo certifica que el registro coincide con este documento y no la sustituye. Puede firmarse a mano (y digitalizarse) o con firma electrónica, según la naturaleza del acto y la normativa aplicable.', 7.8, true);
  const roles: Array<[string, string]> = [['Solicitante', 'solicitante'], ['Validación organizacional y técnica', 'valTecnica'], ['Validación presupuestaria', 'valPresupuesto'], ['Autoridad competente que autoriza *', 'autoridad']];
  for (const [label, k] of roles) {
    need(92); doc.setFont('helvetica', 'bold'); doc.setFontSize(8.3); doc.text(pdfText(label), MX, y + 8); y += 12;
    const cw = (W - 12) / 3;
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.2); doc.setTextColor(...GREY);
    ['Nombre', 'Cargo', 'RUN'].forEach((t, i) => doc.text(t, MX + i * (cw + 6), y + 7)); doc.setTextColor(20); y += 10;
    ['nombre', 'cargo', 'run'].forEach((t, i) => box(MX + i * (cw + 6), cw, 18, `${k}_${t}`, ex[`${k}_${t}`] ?? '')); y += 24;
    doc.setFontSize(7.2); doc.setTextColor(...GREY); doc.text('Fecha', MX, y + 7); doc.text(k === 'autoridad' ? 'Firma y timbre (acto N° / fecha de autorización)' : 'Firma', MX + cw + 6, y + 7); doc.setTextColor(20); y += 10;
    box(MX, cw, 26, `${k}_fecha`, ex[`${k}_fecha`] ?? ''); doc.setDrawColor(150); doc.rect(MX + cw + 6, y, 2 * cw + 6, 26);
    if (ex[`${k}_firma`]) { doc.setFont('helvetica', 'italic'); doc.setFontSize(9); doc.text(pdfText(ex[`${k}_firma`]), MX + cw + 12, y + 16); }
    y += 34;
  }

  // Anexo: códigos válidos de los catálogos (para identificar inequívocamente códigos y denominaciones).
  const cats = Object.entries(o.catalogs ?? {}).filter(([, v]) => v.length);
  if (cats.length) {
    doc.addPage(); header(); title('Anexo. Códigos y denominaciones válidos al generar el formulario');
    para(`Catálogos vigentes de la empresa al ${at.toISOString().slice(0, 10)}. Use estos códigos en los campos marcados como catálogo.`, 7.8, true);
    for (const [label, items] of cats) {
      need(30); doc.setFont('helvetica', 'bold'); doc.setFontSize(8.3); doc.text(pdfText(label), MX, y + 8); y += 12;
      doc.setFont('helvetica', 'normal'); doc.setFontSize(7.4);
      for (const it of items.slice(0, 250)) { const l = txt(nm(it), W - 10); need(l.length * 9 + 1); doc.text(l, MX + 8, y + 7); y += l.length * 9 + 1; }
      if (items.length > 250) para(`(${items.length - 250} elementos adicionales: consúltelos en GPR)`, 7.2, true);
      y += 4;
    }
  }
  footer();
  return doc;
}

export function fdspoFileName(o: Pick<FdspoOptions, 'movement' | 'fillable' | 'position' | 'example'>) {
  const code = (o.position?.code ?? 'nueva').replace(/[^a-zA-Z0-9-]/g, '');
  return `FDSPO-${o.movement.toLowerCase()}-${code}-${o.fillable ? 'rellenable' : 'imprimible'}${o.example ? '-EJEMPLO' : ''}.pdf`;
}
