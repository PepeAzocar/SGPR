/**
 * Protección de datos (Ley 21.719): reglas puras. Plazos y requisitos con su artículo; lo que depende
 * de criterio jurídico queda marcado y nunca se resuelve en silencio.
 */
export const DSR_KINDS = ['ACCESO', 'RECTIFICACION', 'SUPRESION', 'OPOSICION', 'BLOQUEO', 'PORTABILIDAD', 'REVISION_DECISION'] as const;
export type DsrKind = (typeof DSR_KINDS)[number];
export const DSR_STATES = ['RECIBIDA', 'EN_ANALISIS', 'PROPUESTA', 'ACOGIDA', 'ACOGIDA_PARCIAL', 'RECHAZADA', 'CERRADA'] as const;
export type DsrState = (typeof DSR_STATES)[number];

const FLOW: Record<DsrState, DsrState[]> = {
  RECIBIDA: ['EN_ANALISIS'], EN_ANALISIS: ['PROPUESTA'], PROPUESTA: ['ACOGIDA', 'ACOGIDA_PARCIAL', 'RECHAZADA', 'EN_ANALISIS'],
  ACOGIDA: ['CERRADA'], ACOGIDA_PARCIAL: ['CERRADA'], RECHAZADA: ['CERRADA'], CERRADA: [],
};
export const canMove = (from: DsrState, to: DsrState) => FLOW[from].includes(to);

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export function addBusinessDays(d: string, n: number, holidays: Set<string> = new Set()) {
  let x = d, k = 0;
  while (k < n) { x = addDays(x, 1); const w = new Date(`${x}T00:00:00Z`).getUTCDay(); if (w !== 0 && w !== 6 && !holidays.has(x)) k++; }
  return x;
}

/** Art. 11: respuesta en 30 días corridos, prórroga única de hasta 30. Bloqueo (art. 8° ter): 2 días hábiles. */
export function dueDate(kind: DsrKind, receivedOn: string, holidays?: Set<string>) {
  return kind === 'BLOQUEO' ? addBusinessDays(receivedOn, 2, holidays) : addDays(receivedOn, 30);
}
export function extend(currentDue: string, alreadyExtended: boolean, days = 30) {
  if (alreadyExtended) return { ok: false as const, issue: 'La prórroga es única' };
  if (days < 1 || days > 30) return { ok: false as const, issue: 'La prórroga es de hasta 30 días' };
  return { ok: true as const, due: addDays(currentDue, days) };
}

/** Una respuesta que no acoge íntegramente debe fundarse e informar el derecho a reclamar ante la Agencia. */
export function responseIssues(decision: DsrState, response: string, grounds: string | null) {
  const out: string[] = [];
  if (response.trim().length < 20) out.push('La respuesta debe ser escrita y completa');
  if ((decision === 'RECHAZADA' || decision === 'ACOGIDA_PARCIAL') && (!grounds || grounds.trim().length < 20)) out.push('Una denegación total o parcial debe fundarse');
  // Art. 11 (verificado en el texto oficial): se informa el derecho a reclamar ante la Agencia y su plazo de 30 días hábiles.
  if ((decision === 'RECHAZADA' || decision === 'ACOGIDA_PARCIAL') && (!/agencia/i.test(response) || !/(30|treinta)\s+d[ií]as\s+h[áa]biles/i.test(response))) out.push('La respuesta debe informar el derecho a reclamar ante la Agencia de Protección de Datos Personales dentro de 30 días hábiles');
  return out;
}

/** La supresión nunca alcanza datos con obligación legal de conservación: se informa y se bloquea su uso. */
export function suppressionScope(categories: Array<{ category: string; legalHold: boolean }>) {
  return { suppressible: categories.filter((c) => !c.legalHold).map((c) => c.category), retained: categories.filter((c) => c.legalHold).map((c) => c.category) };
}

/** Art. 14 sexies: aviso a titulares si la vulneración afecta datos sensibles, de menores de 14 años o financieros. */
export function incidentDuties(i: { riskReasonable: boolean; sensitive: boolean; minors: boolean; financial: boolean }) {
  return { reportAgency: i.riskReasonable, notifyTitulares: i.riskReasonable && (i.sensitive || i.minors || i.financial) };
}
export function incidentCloseIssues(i: { riskReasonable: boolean; sensitive: boolean; minors: boolean; financial: boolean; reportedAgencyAt: Date | null; notifiedTitularesAt: Date | null; measures: string | null }) {
  const d = incidentDuties(i), out: string[] = [];
  if (d.reportAgency && !i.reportedAgencyAt) out.push('Falta el reporte a la Agencia');
  if (d.notifyTitulares && !i.notifiedTitularesAt) out.push('Falta la comunicación a los titulares afectados');
  if (!i.measures || i.measures.trim().length < 10) out.push('Faltan las medidas adoptadas');
  return out;
}

/** Clasificación de accesos administrativos a datos personales (sin guardar valores). */
const CATEGORY: Array<[RegExp, string]> = [
  [/^(employee-bank-accounts|bank-payments\/batches)/, 'BANCARIO'], [/^(family-group|family-allowance)/, 'FAMILIAR'], [/^medical-leaves|^institutional-reimbursements/, 'SALUD'],
  [/^unions/, 'SINDICAL'], [/^judicial-retentions/, 'JUDICIAL'], [/^(payroll-results|payslip|payroll-processes\/[^/]+\/payments)/, 'REMUNERACIONES'],
  [/^(document-management|documents|generated-documents)/, 'DOCUMENTO'], [/^separations/, 'DESVINCULACION'], [/^employees|^contracts|^honorarios\/persons/, 'IDENTIFICACION'],
  [/^people\/search/, 'BUSQUEDA'], [/^payroll-books\/(remuneraciones|lre|emissions)/, 'REMUNERACIONES'], [/^privacy/, 'PRIVACIDAD'], [/^tax-declarations/, 'TRIBUTARIO'],
];
export type AccessKind = 'CONSULTA' | 'DESCARGA' | 'EXPORTACION' | 'MODIFICACION' | 'REVELACION';
/**
 * Clasifica un acceso a datos personales: consultas, descargas y exportaciones (GET) y, desde DP-02,
 * modificaciones (POST/PUT/PATCH/DELETE). Generar o bajar el archivo de un lote bancario es EXPORTACION.
 */
export function classifyAccess(path: string, method: string): { category: string; kind: AccessKind } | null {
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return null;
  const p = path.replace(/^\/?api\//, '').replace(/^\//, '');
  if (p.startsWith('portal') || p.startsWith('public') || p.startsWith('auth')) return null;
  const hit = CATEGORY.find(([re]) => re.test(p));
  if (!hit) return null;
  if (/^bank-payments\/batches\/[^/]+\/(file|download)$/.test(p)) return { category: hit[1], kind: 'EXPORTACION' };
  // LRE-01: libros de remuneraciones (PDF/impresión = descarga; archivo LRE = exportación).
  if (/^payroll-books\/remuneraciones\/(pdf|impresion)$/.test(p)) return { category: hit[1], kind: 'DESCARGA' };
  if (/^payroll-books\/(lre\/export|emissions\/[^/]+\/(file|issues))$/.test(p)) return { category: hit[1], kind: 'EXPORTACION' };
  if (method !== 'GET') return { category: hit[1], kind: 'MODIFICACION' };
  const kind = /(\/pdf|\/download|\/file|official-pdf|\/descarga)(\/|$|\?)/.test(p) ? 'DESCARGA' : /(report|export|xlsx|csv|informe)/.test(p) ? 'EXPORTACION' : 'CONSULTA';
  return { category: hit[1], kind };
}

/** Conservación vencida: solo con plazo determinado; sin plazo, no se presume ninguno. */
export function retentionExpired(lastEnd: string | null, years: number | null, today: string) {
  if (!years || !lastEnd) return false;
  const [y, m, d] = lastEnd.split('-').map(Number);
  return new Date(Date.UTC(y + years, m - 1, d)).toISOString().slice(0, 10) < today;
}

/** Umbrales del Agente Auditor (configurables por variable de entorno). */
export const THRESHOLDS = {
  massPeoplePerDay: Number(process.env.DP_MASS_ACCESS ?? 150),
  downloadsPerDay: Number(process.env.DP_DOWNLOADS_PER_DAY ?? 40),
  exportsPerDay: Number(process.env.DP_EXPORTS_PER_DAY ?? 10),
  revealsPerDay: Number(process.env.DP_REVEALS_PER_DAY ?? 20),
  dueSoonDays: 5,
  incidentOpenDays: 3,
};
