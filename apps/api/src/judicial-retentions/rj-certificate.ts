/** RJ-02: Certificado de Cumplimiento. Informe institucional de evidencia, sin datos de beneficiarios. */
import { Prisma } from '../generated/prisma/client.js';

type P = Prisma.Decimal;
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const clp = (v: P | number | null | undefined) => (v === null || v === undefined ? '—' : `$${Math.round(Number(v)).toLocaleString('es-CL')}`);
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : '—');
const TYPE: Record<string, string> = { PENSION_ALIMENTOS: 'Pensión de alimentos', EMBARGO: 'Embargo', OTRA: 'Otra orden judicial' };
const KIND: Record<string, string> = { INICIAL: 'Inicial', AUMENTO: 'Aumento', REBAJA: 'Rebaja', NUEVA_RESOLUCION: 'Nueva resolución', SUSPENSION: 'Suspensión', CESE: 'Cese' };
const sum = <T>(xs: T[], f: (x: T) => P) => xs.reduce((s, x) => s.plus(f(x)), new Prisma.Decimal(0));

export interface CertificateSection {
  order: { number: number; type: string; court: string; rit: string | null; ruc: string | null; status: string; resolutions: Array<{ version: number; kind: string; resolutionNumber: string; resolutionDate: Date; documentId: string | null; documentSha256: string | null }> };
  apps: Array<{ periodKey: string; resultType: string; version: number | null; payrollResultId: string; ordered: P | null; applied: P; resultStatus: string }>;
  accruals: Array<{ amount: P }>;
  pays: Array<{ id: string; number: number; periodKey: string; amount: P; status: string; bankName: string | null; accountMask: string | null }>;
  moves: Array<{ paymentId: string; kind: string; amount: P; movementDate: Date; operationId: string | null; documentId: string | null; documentSha256: string | null; performedBy: string }>;
}

export function renderCertificate(d: { employerName: string; employee: string; run: string; periodLabel: string; issuedBy: string; issuedAt: string; sections: CertificateSection[]; docNumber: (id: string | null) => string }) {
  const body = d.sections.map((s) => {
    const finals = s.apps.filter((a) => a.resultStatus === 'FINAL');
    const ordered = sum(s.apps.filter((a) => a.resultType === 'REGULAR'), (a) => a.ordered ?? new Prisma.Decimal(0));
    const applied = sum(finals, (a) => a.applied);
    const paid = sum(s.moves.filter((m) => m.kind === 'PAGO'), (m) => m.amount);
    const conciliated = sum(s.moves.filter((m) => m.kind === 'CONCILIACION'), (m) => m.amount);
    const pending = applied.minus(conciliated);
    return `<section><h2>Obligación RJ-${s.order.number} · ${esc(TYPE[s.order.type])}</h2>
<p>${esc(s.order.court)} · Causa ${esc(s.order.rit ?? s.order.ruc)} · Estado: ${esc(s.order.status)}</p>
<table class="totals"><tr><th>Ordenado</th><th>Descontado</th><th>Registrado por pagar</th><th>Transferido</th><th>Conciliado</th><th>Saldo pendiente</th></tr>
<tr><td>${clp(ordered)}</td><td>${clp(applied)}</td><td>${clp(sum(s.accruals, (a) => a.amount))}</td><td>${clp(paid)}</td><td>${clp(conciliated)}</td><td><strong>${clp(pending.lessThan(0) ? 0 : pending)}</strong></td></tr></table>
<h3>Resoluciones</h3><table><tr><th>V</th><th>Tipo</th><th>N.°</th><th>Fecha</th><th>Documento</th><th>SHA-256</th></tr>${s.order.resolutions.map((r) => `<tr><td>${r.version}</td><td>${esc(KIND[r.kind])}</td><td>${esc(r.resolutionNumber)}</td><td>${day(r.resolutionDate)}</td><td>${esc(d.docNumber(r.documentId))}</td><td class="h">${esc(r.documentSha256 ?? '—')}</td></tr>`).join('')}</table>
<h3>Liquidaciones</h3><table><tr><th>Período</th><th>Tipo</th><th>Versión</th><th>Liquidación</th><th>Ordenado</th><th>Descontado</th><th>Estado</th></tr>${s.apps.map((a) => `<tr><td>${esc(a.periodKey)}</td><td>${esc(a.resultType)}</td><td>${a.version ?? '—'}</td><td class="h">${esc(a.payrollResultId)}</td><td>${clp(a.ordered)}</td><td>${clp(a.applied)}</td><td>${esc(a.resultStatus)}</td></tr>`).join('') || '<tr><td colspan="7">Sin liquidaciones</td></tr>'}</table>
<h3>Pagos y comprobantes</h3><table><tr><th>Pago</th><th>Período</th><th>Estado</th><th>Hecho</th><th>Fecha</th><th>Monto</th><th>Banco / cuenta</th><th>Operación</th><th>Comprobante</th></tr>${s.pays.flatMap((p) => { const m = s.moves.filter((x) => x.paymentId === p.id); return m.length ? m.map((x) => `<tr><td>${p.number}</td><td>${esc(p.periodKey)}</td><td>${esc(p.status)}</td><td>${esc(x.kind)}</td><td>${day(x.movementDate)}</td><td>${clp(x.amount)}</td><td>${esc(p.bankName ?? '—')} ${esc(p.accountMask ?? '')}</td><td>${esc(x.operationId ?? '—')}</td><td>${esc(d.docNumber(x.documentId))}<div class="h">${esc(x.documentSha256 ?? '')}</div></td></tr>`) : [`<tr><td>${p.number}</td><td>${esc(p.periodKey)}</td><td>${esc(p.status)}</td><td colspan="6">Sin movimientos · monto ${clp(p.amount)}</td></tr>`]; }).join('') || '<tr><td colspan="9">Sin pagos registrados</td></tr>'}</table></section>`;
  }).join('');
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Certificado de Cumplimiento de Retenciones Judiciales</title><style>
@page{size:A4;margin:14mm}body{font:11px Arial,sans-serif;color:#111}h1{font-size:17px;margin:0 0 4px}h2{font-size:13px;margin:16px 0 2px;border-bottom:1px solid #333}h3{font-size:11px;margin:9px 0 3px}
table{width:100%;border-collapse:collapse;margin-bottom:5px}th,td{border:1px solid #bbb;padding:3px 4px;text-align:left;vertical-align:top}th{background:#eee}.h{font-size:7px;word-break:break-all}.note{border:1px solid #333;padding:6px;margin:8px 0;font-weight:bold}
</style></head><body><h1>Certificado de Cumplimiento de Retenciones Judiciales</h1>
<p>${esc(d.employerName)}<br>Colaborador: ${esc(d.employee)} · RUN ${esc(d.run)}<br>Período: ${esc(d.periodLabel)}<br>Emitido por ${esc(d.issuedBy)} el ${esc(d.issuedAt)} UTC</p>
<div class="note">Informe institucional de evidencia emitido por el empleador. No es una certificación del tribunal. Solo la conciliación bancaria acredita que un importe fue pagado.</div>${body}</body></html>`;
}
