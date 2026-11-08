/**
 * LIQ-OFICIAL: plantilla ÚNICA del recibo de liquidación de remuneraciones de GPR (formato carta
 * vertical). Es la misma fuente para:
 *   - la vista del sistema administrativo (componente web PayslipDocument),
 *   - el PDF oficial emitido al expediente (Chrome sin interfaz, PayslipPdfService),
 *   - el Portal Público y el Portal Local del Colaborador (muestran y descargan ese PDF emitido).
 * Módulo puro (sin dependencias de Node ni del navegador): lo compilan la API y la web.
 *
 * Versionado: un documento emitido conserva el formato con que se emitió (su PDF es inmutable en
 * Gestión Documental). Un cambio de formato futuro debe crear PAYSLIP_FORMAT_VERSION nueva y no
 * re-emite documentos ya emitidos.
 */
export const PAYSLIP_FORMAT_VERSION = 'GPR-LIQ-1';

export interface PayslipLine { code: string; name: string; amount: string }
export interface PayslipField { key: string; label: string; value: string }
export interface PayslipData {
  kind: 'REGULAR' | 'CORRECTION';
  title: string;
  period: { month: number; year: number };
  employer: { name: string; rut: string | null; address: string | null; logoUrl?: string } | null;
  employee: { rut: string | null; name: string };
  identification?: PayslipField[];
  sections: { earnings?: PayslipLine[]; deductions?: PayslipLine[] };
  totals: { totalEarnings: string; totalDeductions: string; netAmount: string };
  netAmountInWords?: string;
  correction: { previousNetAmount: string | null; differenceAmount: string | null } | null;
  /** LM-5: licencias médicas del período (solo si la liquidación las incorpora). */
  medicalLeaves?: Array<{ leaveNumber: string | null; from: string | null; to: string | null; daysInPeriod: number | null; subsidizedDays: number | null; carenciaDays: number | null;
    adjustment: string; carenciaContribution: string; capComplement: string; referenceSubsidy: string }>;
}

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const money = (v: string | null | undefined) => Number(v ?? 0).toLocaleString('es-CL');
const esc = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const dash = (v: number | string | null | undefined) => (v === null || v === undefined ? '—' : esc(v));

/** Estilos oficiales del recibo (los mismos en pantalla, impresión y PDF). */
export const PAYSLIP_CSS = `
@page payslip { size: letter portrait; margin: 10mm; }
.payslip { page: payslip; width: 215.9mm; min-height: 279.4mm; box-sizing: border-box; padding: 10mm; margin: 0 auto 1rem; background: #fff; color: #000;
  border: 1px solid #e1e6ee; font-family: Calibri, Carlito, 'Segoe UI', Arial, sans-serif; font-size: 9pt; line-height: 1.2; }
.payslip[data-overflow='true'] { outline: 2px solid #c0392b; }
.payslip * { box-sizing: border-box; }
.payslip-content { display: flex; flex-direction: column; }
.payslip-header { display: grid; grid-template-columns: 34mm 1fr 52mm; align-items: center; gap: 3mm; margin-bottom: 2mm; }
.payslip-logo img { max-width: 34mm; max-height: 21mm; object-fit: contain; display: block; }
.payslip-title { text-align: center; }
.payslip-title h1 { font-size: 16pt; margin: 0; letter-spacing: 0.01em; }
.payslip-title p { margin: 1mm 0 0; font-size: 10.5pt; }
.payslip-employer { display: flex; flex-direction: column; align-items: flex-end; text-align: right; font-size: 8pt; gap: 0.3mm; }
.payslip-section { font-size: 10pt; font-weight: 700; margin: 2.5mm 0 1mm; }
.payslip-fields { display: flex; flex-wrap: wrap; border-top: 0.6pt solid #000; border-left: 0.6pt solid #000; }
.payslip-field { flex: 1 1 auto; min-width: 52mm; display: flex; border-right: 0.6pt solid #000; border-bottom: 0.6pt solid #000; break-inside: avoid; }
.payslip-label, .payslip-value { padding: 0.4mm 1.5mm; overflow-wrap: anywhere; }
.payslip-label { flex: 0 0 auto; border-right: 0.6pt solid #000; white-space: nowrap; }
.payslip-value { flex: 1 1 auto; }
.payslip-lines { width: 100%; border-collapse: collapse; table-layout: fixed; }
.payslip-lines col.amount { width: 24mm; }
.payslip-lines th, .payslip-lines td { border: 0.6pt solid #000; padding: 0.35mm 1.5mm; vertical-align: top; overflow-wrap: anywhere; height: 4mm; }
.payslip-lines tbody td { border-top-color: #bbb; border-bottom-color: #bbb; }
.payslip-lines thead th { font-size: 12pt; text-align: center; padding: 0.8mm; }
.payslip-lines tr { break-inside: avoid; }
.payslip-lines .num { text-align: right; white-space: nowrap; }
.payslip-total th, .payslip-total td { border-color: #000 !important; font-weight: 700; }
.payslip-total th { text-align: center; }
.payslip-net th, .payslip-net td { border-color: #000 !important; font-size: 13pt; font-weight: 700; padding: 1.2mm 1.5mm; }
.payslip-net td:first-child { border-right: 0.6pt solid #000; }
.payslip-words { margin: 2.5mm 0 0; text-align: justify; }
.payslip-note { margin: 1.5mm 0 0; font-size: 8.5pt; }
.payslip-messages { border: 0.6pt solid #000; min-height: 12mm; }
.payslip-signature { display: flex; flex-direction: column; align-items: flex-end; text-align: right; margin-top: 3mm; gap: 0.4mm; break-inside: avoid; }
.payslip-signature-space { height: 14mm; }
.payslip-signature-line { width: 70mm; border-top: 0.6pt solid #000; margin-bottom: 1mm; }
.payslip-legal { margin: 3mm 0 0; font-size: 7.5pt; color: #333; text-align: center; }
`;

/** Contenido del recibo (div .payslip). `logoSrc` permite al PDF incrustar el logo (data URI). */
export function renderPayslipHtml(data: PayslipData, opts: { logoSrc?: string | null } = {}): string {
  const earnings = data.sections.earnings ?? [];
  const deductions = data.sections.deductions ?? [];
  const rows = Math.max(earnings.length, deductions.length, 3);
  const logo = opts.logoSrc === undefined ? data.employer?.logoUrl : opts.logoSrc;
  const ident = data.identification ?? [{ key: 'collaborator', label: 'Colaborador', value: data.employee.name }, ...(data.employee.rut ? [{ key: 'rut', label: 'N° RUT', value: data.employee.rut }] : [])];
  const lines = Array.from({ length: rows }, (_, i) => {
    const e = earnings[i], d = deductions[i];
    return `<tr><td data-concept="${esc(e?.code ?? '')}">${esc(e?.name ?? '')}</td><td class="num">${e ? money(e.amount) : ''}</td>`
      + `<td data-concept="${esc(d?.code ?? '')}">${esc(d?.name ?? '')}</td><td class="num">${d ? money(d.amount) : ''}</td></tr>`;
  }).join('');
  const leaves = data.medicalLeaves?.length
    ? `<h2 class="payslip-section">Licencias médicas:</h2><table class="payslip-lines"><thead><tr><th>Licencia / período</th><th class="num">Días mes</th><th class="num">Subsidiados</th><th class="num">Carencia</th><th class="num">Ajuste remuneración</th><th class="num">Aporte carencia</th><th class="num">Complemento tope</th><th class="num">Subsidio referencial*</th></tr></thead><tbody>`
      + data.medicalLeaves.map((l) => `<tr><td>${l.leaveNumber ? esc(l.leaveNumber) : '—'} (${esc(l.from)} a ${esc(l.to)})</td><td class="num">${dash(l.daysInPeriod)}</td><td class="num">${dash(l.subsidizedDays)}</td><td class="num">${dash(l.carenciaDays)}</td>`
        + `<td class="num">${money(l.adjustment)}</td><td class="num">${money(l.carenciaContribution)}</td><td class="num">${money(l.capComplement)}</td><td class="num">${money(l.referenceSubsidy)}</td></tr>`).join('')
      + `</tbody></table><p class="payslip-note">* Subsidio referencial informativo: lo paga la entidad pagadora (COMPIN, CCAF, Isapre o mutualidad), no el empleador; no integra haberes ni líquido. El ajuste y los aportes del empleador ya están incluidos en los haberes.</p>`
    : '';
  return `<div class="payslip" data-format="${PAYSLIP_FORMAT_VERSION}"><div class="payslip-content">`
    + `<header class="payslip-header"><div class="payslip-logo">${logo && data.employer ? `<img src="${esc(logo)}" alt="${esc(data.employer.name)}" onerror="this.remove()">` : ''}</div>`
    + `<div class="payslip-title"><h1>${esc(data.kind === 'CORRECTION' ? data.title.toUpperCase() : 'LIQUIDACIÓN DE REMUNERACIONES')}</h1><p>Correspondiente a: ${MONTHS[data.period.month - 1]} ${data.period.year}</p></div>`
    + `<div class="payslip-employer">${data.employer ? `<strong>${esc(data.employer.name)}</strong>${data.employer.rut ? `<span>RUT ${esc(data.employer.rut)}</span>` : ''}${data.employer.address ? `<span>${esc(data.employer.address)}</span>` : ''}` : ''}</div></header>`
    + `<h2 class="payslip-section">Identificación del colaborador:</h2><div class="payslip-fields">`
    + ident.map((f) => `<div class="payslip-field"><span class="payslip-label">${esc(f.label)}</span><span class="payslip-value">${esc(f.value)}</span></div>`).join('')
    + `</div><h2 class="payslip-section">Distribución de remuneraciones:</h2>`
    + `<table class="payslip-lines"><colgroup><col /><col class="amount" /><col /><col class="amount" /></colgroup><thead><tr><th colspan="2">Haberes</th><th colspan="2">Descuentos</th></tr></thead><tbody>${lines}`
    + `<tr class="payslip-total"><th>Total de haberes</th><td class="num">${money(data.totals.totalEarnings)}</td><th>Total de descuentos</th><td class="num">${money(data.totals.totalDeductions)}</td></tr>`
    + `<tr class="payslip-net"><td colspan="2"></td><th>Líquido a pagar</th><td class="num">${money(data.totals.netAmount)}</td></tr></tbody></table>`
    + (data.correction ? `<p class="payslip-note">Liquidación de corrección. Líquido anterior: $${money(data.correction.previousNetAmount)} · Diferencia: $${money(data.correction.differenceAmount)}</p>` : '')
    + (data.netAmountInWords ? `<p class="payslip-words">En palabras son: ${esc(data.netAmountInWords)}.</p>` : '')
    + leaves
    + `<h2 class="payslip-section">Comunicaciones:</h2><div class="payslip-messages"></div>`
    + `<footer class="payslip-signature"><div class="payslip-signature-space"></div><div class="payslip-signature-line"></div><strong>Recibí conforme la presente liquidación de remuneraciones</strong><strong>${esc(data.employee.name)}</strong>${data.employee.rut ? `<span>RUT ${esc(data.employee.rut)}</span>` : ''}<strong>Firma del colaborador</strong></footer>`
    + `<p class="payslip-legal">Comprobante de remuneraciones (art. 54 del Código del Trabajo). La emisión de este documento no constituye aceptación ni firma del trabajador: la recepción conforme se acredita únicamente con su firma.</p>`
    + `</div></div>`;
}

/** Documento HTML completo para imprimir a PDF (sin bordes de pantalla, márgenes de la página carta). */
export function renderPayslipDocument(data: PayslipData, opts: { logoSrc?: string | null } = {}): string {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${esc(data.title)}</title><style>${PAYSLIP_CSS}
html, body { margin: 0; padding: 0; background: #fff; }
.payslip { margin: 0; border: none; padding: 0; width: auto; min-height: 0; }
</style></head><body>${renderPayslipHtml(data, opts)}</body></html>`;
}
