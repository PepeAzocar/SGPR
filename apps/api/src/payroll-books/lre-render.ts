import { GROUP_LABEL, SUBGROUP_LABEL, type LreGroup } from './lre-rules.js';

/**
 * Documento imprimible del Libro de Remuneraciones (pantalla → impresión → PDF con el MISMO contenido).
 * Para no cortar columnas, los montos se presentan en bloques por grupo oficial (Haberes, Aportes,
 * Descuentos, Totales), cada uno con las columnas identificatorias repetidas y encabezados que se
 * repiten en cada página (thead). Horizontal, numerado y con el pie de emisión.
 */
export const LRE_RENDER_VERSION = 'GPR-LRE-LIBRO-1';
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const clp = (n: number | undefined) => (n ? n.toLocaleString('es-CL') : '');
const MAX_COLS = 12;

interface Col { code: number; name: string; group: string; subgroup: string | null }
interface Row { name: string; rut: string | null; period: string; area: string; establishment: string; costCenter: string; values: Record<number, number> }
interface Grp { key: string; label: string; count: number; values: Record<number, number> }
export interface RenderInput {
  meta: { legalEntity: { name: string; rut: string | null }; from: string; to: string; scope: string; dataStatus: string; catalog: { label: string }; mapping: { version: number; status: string }; generatedAt: string; filters: object };
  columns: Col[]; rows: Row[]; total: Grp; subtotals: { area: Grp[]; establishment: Grp[]; costCenter: Grp[] };
  filterLabels: string[]; mode: 'DETALLE' | 'RESUMEN'; emissionNumber?: number | null; issuedBy: string;
}

function bands(cols: Col[]) {
  const out: Array<{ title: string; cols: Col[] }> = [];
  for (const g of ['HABERES', 'APORTES', 'DESCUENTOS', 'TOTALES'] as LreGroup[]) {
    const c = cols.filter((x) => x.group === g);
    for (let i = 0; i < c.length; i += MAX_COLS) out.push({ title: GROUP_LABEL[g] + (c.length > MAX_COLS ? ` (${i / MAX_COLS + 1})` : ''), cols: c.slice(i, i + MAX_COLS) });
  }
  return out;
}
const head = (cols: Col[]) => {
  const subs: Array<{ label: string; span: number }> = [];
  for (const c of cols) { const l = c.subgroup ? SUBGROUP_LABEL[c.subgroup] ?? c.subgroup : ''; const last = subs[subs.length - 1]; if (last && last.label === l) last.span++; else subs.push({ label: l, span: 1 }); }
  return `<tr>${subs.map((s) => `<th colspan="${s.span}" class="sub">${esc(s.label)}</th>`).join('')}</tr><tr>${cols.map((c) => `<th class="num"><span class="code">${c.code}</span><br>${esc(c.name)}</th>`).join('')}</tr>`;
};

export function renderBook(d: RenderInput): string {
  const m = d.meta;
  const partial = m.scope === 'PARCIAL';
  const title = partial ? 'Informe parcial de remuneraciones' : 'Libro de Remuneraciones';
  const banner = partial ? '<div class="banner">INFORME PARCIAL — no constituye el Libro de Remuneraciones completo del empleador</div>' : m.dataStatus !== 'DEFINITIVA' ? '<div class="banner">Incluye nóminas calculadas no definitivas: documento interno</div>' : '';
  const groupsTable = (title: string, gs: Grp[], b: { cols: Col[] }) => `<tr class="gh"><td colspan="${b.cols.length + 2}">${esc(title)}</td></tr>` + gs.map((g) => `<tr class="sub-total"><td>${esc(g.label)}</td><td class="num">${g.count}</td>${b.cols.map((c) => `<td class="num">${clp(g.values[c.code])}</td>`).join('')}</tr>`).join('');
  const sections = bands(d.columns).map((b) => {
    const idHead = d.mode === 'DETALLE' ? '<th rowspan="2">Colaborador</th><th rowspan="2">RUT</th><th rowspan="2">Período</th><th rowspan="2">Área / Establecimiento / C. costo</th>' : '<th rowspan="2">Agrupación</th><th rowspan="2" class="num">N°</th>';
    const firstHead = head(b.cols).replace('<tr>', `<tr>${idHead}`);
    const detail = d.mode === 'DETALLE' ? d.rows.map((r) => `<tr><td>${esc(r.name)}</td><td class="nw">${esc(r.rut)}</td><td class="nw">${esc(r.period)}</td><td class="small">${esc(r.area)} · ${esc(r.establishment)} · ${esc(r.costCenter)}</td>${b.cols.map((c) => `<td class="num">${clp(r.values[c.code])}</td>`).join('')}</tr>`).join('') : '';
    const span = d.mode === 'DETALLE' ? 4 : 2;
    const totals = d.mode === 'DETALLE'
      ? [['Subtotales por área', d.subtotals.area], ['Subtotales por establecimiento', d.subtotals.establishment], ['Subtotales por centro de costo', d.subtotals.costCenter]].map(([t, gs]) => `<tr class="gh"><td colspan="${b.cols.length + span}">${esc(t as string)}</td></tr>` + (gs as Grp[]).map((g) => `<tr class="sub-total"><td colspan="${span - 1}">${esc(g.label)}</td><td class="num">${g.count}</td>${b.cols.map((c) => `<td class="num">${clp(g.values[c.code])}</td>`).join('')}</tr>`).join('')).join('')
      : groupsTable('Por área', d.subtotals.area, b) + groupsTable('Por establecimiento', d.subtotals.establishment, b) + groupsTable('Por centro de costo', d.subtotals.costCenter, b);
    const grand = `<tr class="grand"><td colspan="${span - 1}">TOTAL GENERAL</td><td class="num">${d.total.count}</td>${b.cols.map((c) => `<td class="num">${clp(d.total.values[c.code])}</td>`).join('')}</tr>`;
    return `<section><h2>${esc(b.title)}</h2><table><thead>${firstHead}</thead><tbody>${detail}${totals}${grand}</tbody></table></section>`;
  }).join('');
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${esc(title)} ${esc(m.from)}</title><style>
@page { size: A4 landscape; margin: 12mm 10mm 14mm; @bottom-right { content: "Página " counter(page) " de " counter(pages); font: 8px Arial, sans-serif; color: #444; } @bottom-left { content: "${esc(LRE_RENDER_VERSION)} · emisión ${esc(d.emissionNumber ?? 'vista previa')}"; font: 8px Arial, sans-serif; color: #444; } }
body { font: 8px/1.25 Arial, Helvetica, sans-serif; color: #111; margin: 0; }
header { border-bottom: 2px solid #1f3a5f; padding-bottom: 4px; margin-bottom: 6px; }
h1 { font-size: 14px; margin: 0; color: #1f3a5f; } h2 { font-size: 10px; margin: 10px 0 3px; color: #1f3a5f; break-after: avoid; }
.meta { display: flex; flex-wrap: wrap; gap: 4px 18px; margin-top: 3px; } .meta b { color: #333; }
.banner { border: 1.5px solid #b45309; background: #fff7ed; color: #92400e; font-weight: bold; padding: 4px 6px; margin: 4px 0; text-align: center; }
table { width: 100%; border-collapse: collapse; table-layout: auto; } thead { display: table-header-group; } tr { break-inside: avoid; }
th, td { border: 0.5px solid #9aa5b1; padding: 2px 3px; vertical-align: top; } th { background: #e8eef5; font-weight: bold; text-align: left; }
th.sub { background: #d5e0ec; text-align: center; } .code { color: #555; font-weight: normal; }
.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; } .nw { white-space: nowrap; } .small { font-size: 7px; color: #333; }
tr.gh td { background: #f1f5f9; font-weight: bold; } tr.sub-total td { background: #fafafa; } tr.grand td { background: #1f3a5f; color: #fff; font-weight: bold; }
footer { margin-top: 8px; font-size: 7px; color: #444; border-top: 0.5px solid #9aa5b1; padding-top: 3px; }
</style></head><body>
<header><h1>${esc(title)}</h1>${banner}
<div class="meta"><span><b>Empleador:</b> ${esc(m.legalEntity.name)}</span><span><b>RUT:</b> ${esc(m.legalEntity.rut)}</span><span><b>Período:</b> ${esc(m.from === m.to ? m.from : `${m.from} a ${m.to}`)}</span><span><b>Datos:</b> ${m.dataStatus === 'DEFINITIVA' ? 'nóminas definitivas' : 'incluye nóminas calculadas'}</span><span><b>Presentación:</b> ${d.mode === 'DETALLE' ? 'detallada' : 'resumida'}</span></div>
<div class="meta"><span><b>Selección:</b> ${esc(d.filterLabels.join(' · ') || 'Global del empleador')}</span><span><b>Catálogo:</b> ${esc(m.catalog.label)}</span><span><b>Mapeo:</b> v${m.mapping.version} (${esc(m.mapping.status)})</span></div></header>
${sections}
<footer>Emitido el ${esc(new Date(m.generatedAt).toLocaleString('es-CL', { timeZone: 'America/Santiago' }))} por ${esc(d.issuedBy)} · ${esc(LRE_RENDER_VERSION)}${d.emissionNumber ? ` · emisión N°${d.emissionNumber}` : ''}. Montos en pesos, obtenidos de las liquidaciones registradas en GPR sin recálculo. ${partial ? 'Informe parcial: no reemplaza el libro completo del empleador ni la declaración en Mi DT.' : 'Este documento no acredita la presentación del LRE en Mi DT.'}</footer>
</body></html>`;
}
