/** FIN-01: plantillas de cartas, declaración y finiquito. Son borradores para firma; no sustituyen actuaciones oficiales. */
import type { CalcResult } from './fin-rules.js';

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const clp = (v: string | number) => `$${Math.round(Number(v)).toLocaleString('es-CL')}`;
const shell = (title: string, body: string) => `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${esc(title)}</title><style>@page{size:A4;margin:18mm}body{font:12px Arial,sans-serif;color:#111;line-height:1.45}h1{font-size:16px;text-align:center}h2{font-size:12.5px;margin:13px 0 4px}table{width:100%;border-collapse:collapse;margin:4px 0}td,th{border:1px solid #bbb;padding:3px 5px;text-align:left}td.n{text-align:right}.note{border:1px solid #333;padding:6px;margin:10px 0}.sign{margin-top:50px;display:flex;justify-content:space-between}.sign div{width:42%;border-top:1px solid #000;text-align:center;padding-top:4px}</style></head><body>${body}</body></html>`;
interface Parties { employee: string; run: string; employer: string; contract: string; number: number }

export const noticeHtml = (d: Parties & { causeTitle: string; article: string; grounds: string; endDate: string; settlementMode: string }) => shell('Carta de término', `<h1>COMUNICACIÓN DE TÉRMINO DE CONTRATO</h1><p>${esc(d.employer)} comunica a ${esc(d.employee)}, RUN ${esc(d.run)}, el término del contrato ${esc(d.contract)}.</p>
<h2>Causal legal</h2><p>${esc(d.causeTitle)} (${esc(d.article)}).</p><h2>Hechos y fundamentos</h2><p>${esc(d.grounds)}</p><h2>Fecha efectiva de término</h2><p>${esc(d.endDate)}</p>
<h2>Indemnizaciones e información previsional</h2><p>Las prestaciones procedentes y el estado de pago de las cotizaciones previsionales se informan con su respaldo adjunto a esta comunicación.</p>
<h2>Finiquito</h2><p>Modalidad ofrecida: ${esc(d.settlementMode)}. Usted tiene derecho a ratificar presencialmente o por vía electrónica, cuando corresponda, y a formular reserva de derechos.</p>
<div class="note">Expediente ${d.number}. Generar este documento no acredita su envío ni su recepción.</div><div class="sign"><div>Empleador</div><div>Recibí conforme</div></div>`);

export const declarationHtml = (d: Parties & { orders: Array<{ number: number; court: string; cause: string }> }) => shell('Declaración de retenciones', `<h1>DECLARACIÓN SOBRE RETENCIONES JUDICIALES ALIMENTICIAS</h1><p>${esc(d.employer)}, respecto de ${esc(d.employee)}, RUN ${esc(d.run)}, declara que según sus registros ${d.orders.length ? 'existen las siguientes retenciones alimenticias vigentes:' : '<strong>no existen</strong> retenciones alimenticias judiciales vigentes.'}</p>
${d.orders.length ? `<table><tr><th>Obligación</th><th>Tribunal</th><th>Causa</th></tr>${d.orders.map((o) => `<tr><td>RJ-${o.number}</td><td>${esc(o.court)}</td><td>${esc(o.cause)}</td></tr>`).join('')}</table>` : ''}
<div class="note">Expediente ${d.number}. Texto sujeto a validación jurídica de su forma exigida.</div><div class="sign"><div>Representante del empleador</div><div>Ministro de fe</div></div>`);

const GROUPS: Array<[string, string]> = [['REMUNERACION', 'Remuneraciones'], ['INDEMNIZACION', 'Indemnizaciones'], ['FERIADO', 'Feriados'], ['DESCUENTO', 'Descuentos'], ['RETENCION', 'Retenciones judiciales']];

export const settlementHtml = (d: Parties & { causeTitle: string; article: string; hiredOn: string; endDate: string; result: CalcResult; sha256: string }) => shell('Finiquito', `<h1>FINIQUITO DE CONTRATO DE TRABAJO</h1><p>Empleador: ${esc(d.employer)}.<br>Trabajador: ${esc(d.employee)}, RUN ${esc(d.run)}.<br>Contrato: ${esc(d.contract)}. Ingreso: ${esc(d.hiredOn)}. Término: ${esc(d.endDate)}.<br>Causal: ${esc(d.causeTitle)} (${esc(d.article)}).</p>
${GROUPS.map(([g, label]) => { const rows = d.result.lines.filter((l) => l.group === g); return rows.length ? `<h2>${label}</h2><table>${rows.map((l) => `<tr><td>${esc(l.name)}</td><td class="n">${clp(l.amount)}</td></tr>`).join('')}</table>` : ''; }).join('')}
<h2>Liquidación final</h2><table><tr><td><strong>Líquido a pagar al trabajador</strong></td><td class="n"><strong>${clp(d.result.totals.liquido)}</strong></td></tr></table>
<h2>Reserva de derechos</h2><p>El trabajador podrá dejar constancia de su reserva de derechos ante el ministro de fe.</p>
<div class="note">Expediente ${d.number}. Cálculo ${esc(d.sha256.slice(0, 16))}. Este documento requiere ratificación legal; la firma interna de GPR no la reemplaza.</div><div class="sign"><div>Empleador</div><div>Trabajador</div></div><div class="sign"><div>Ministro de fe</div><div>Fecha y referencia</div></div>`);
