/**
 * Motor parametrizable — trazabilidad de un cálculo (liquidación o simulación): secuencia de
 * algoritmos, segmentos del Splitter, elegibilidad y fórmulas de los conceptos configurables,
 * acumuladores y distribución por centro de costo, leídos de engineTrace.
 */
import type { RefOption } from './CriteriaBuilder';
import { withRefLabels } from './useReferenceOptions';

const money = (v: string | number | null | undefined) => (v === null || v === undefined || v === '' ? '—' : Number(v).toLocaleString('es-CL', { maximumFractionDigits: 2 }));

interface Trace {
  engineVersion?: string; regime?: string; dataAsOf?: string; notes?: string[]; blocks?: string[];
  algorithms?: Array<{ code: string; version: number; linesAdded: string[]; durationMs: number }>;
  segments?: Array<{ id: string; from: string; to: string; calendarDays: number; computableDays: number; reasons: Array<{ label: string }>; values: Record<string, { value: unknown; recordId: string }> }>;
  eligibility?: Array<{ conceptCode: string; version: number; outcome: string; reason: string | null; formula: string; variables: Record<string, string>; amount: string | null; segmentation?: string; stage?: string; targetGroup?: { code: string; version: number }; proportionality?: string | null; checks: Array<{ label: string; result: string; detail: string }> }>;
  parametrizedAccumulators?: Array<{ code: string; kind: string; version: number; value: string | null; detail: { reason?: string; source?: string; lines?: Array<{ conceptCode: string; amount: string; member: string }> } }>;
  costDistribution?: { byCostCenter: Array<{ costCenterId: string | null; haberes: string; descuentos: string; aportesEmpleador: string; costoTotal: string }> };
}

export function TraceView({ trace, costCenters = {}, refs = {} }: { trace: Trace | null | undefined; costCenters?: Record<string, string>; refs?: Record<string, RefOption[]> }) {
  if (!trace) return <p className="hint">Sin traza registrada.</p>;
  return (
    <div>
      <p className="hint">Motor {trace.engineVersion} · régimen {trace.regime} · corte de datos {trace.dataAsOf?.slice(0, 19).replace('T', ' ')}</p>
      {!!trace.blocks?.length && <div className="error"><strong>Bloqueos (no admite cierre ni pago):</strong><ul>{trace.blocks.map((b) => <li key={b}>{b}</li>)}</ul></div>}
      <h4>1. Secuencia de algoritmos</h4>
      <table className="table nested"><thead><tr><th>#</th><th>Algoritmo</th><th>Líneas</th></tr></thead>
        <tbody>{(trace.algorithms ?? []).map((a, i) => <tr key={a.code}><td>{i + 1}</td><td>{a.code} v{a.version}</td><td>{a.linesAdded.join(', ') || '—'}</td></tr>)}</tbody></table>
      <h4>2. Segmentos (CORE-SPLITTER)</h4>
      <table className="table nested"><thead><tr><th>Desde</th><th>Hasta</th><th>Días calendario</th><th>Días computables</th><th>Motivo</th><th>Sueldo</th><th>Centro de costo</th></tr></thead>
        <tbody>{(trace.segments ?? []).map((s) => (
          <tr key={s.id}><td>{s.from}</td><td>{s.to}</td><td>{s.calendarDays}</td><td>{s.computableDays}</td><td>{s.reasons.map((r) => r.label).join('; ')}</td>
            <td>{money(s.values['CTR.SUELDO_BASE']?.value as string)}</td><td>{costCenters[String(s.values['CTR.CENTRO_COSTO']?.value ?? '')] ?? String(s.values['CTR.CENTRO_COSTO']?.value ?? '—')}</td></tr>
        ))}</tbody></table>
      <h4>3. Conceptos configurables: elegibilidad y fórmula</h4>
      <table className="table nested"><thead><tr><th>Concepto</th><th>Resultado</th><th>Grupo / Splitter / etapa</th><th>Fórmula y variables</th><th>Monto</th></tr></thead>
        <tbody>{(trace.eligibility ?? []).map((e, i) => (
          <tr key={i}><td>{e.conceptCode} v{e.version}</td><td>{e.outcome}{e.reason && <div className="hint">{e.reason}</div>}</td>
            <td>{e.targetGroup ? `${e.targetGroup.code} v${e.targetGroup.version}` : '—'}<div className="hint">{e.segmentation ?? '—'} · {e.stage ?? 'PRE'}</div></td>
            <td style={{ fontFamily: 'monospace' }}>{e.formula}<div className="hint">{Object.entries(e.variables ?? {}).map(([k, v]) => `${k}=${v}`).join(', ')}{e.proportionality ? ` · ${e.proportionality}` : ''}</div>
              {e.checks.map((c, j) => <div key={j} className="hint">{c.label}: {c.result} — {withRefLabels(c.detail, refs)}</div>)}</td>
            <td>{money(e.amount)}</td></tr>
        ))}{!trace.eligibility?.length && <tr><td colSpan={5} className="empty">Sin conceptos configurables evaluados.</td></tr>}</tbody></table>
      <h4>4. Acumuladores</h4>
      <table className="table nested"><thead><tr><th>Acumulador</th><th>Tipo</th><th>Valor</th><th>Origen</th></tr></thead>
        <tbody>{(trace.parametrizedAccumulators ?? []).map((a) => (
          <tr key={a.code}><td>{a.code} v{a.version}</td><td>{a.kind}</td><td>{money(a.value)}</td>
            <td>{a.detail.source ?? (a.detail.lines ?? []).map((l) => `${l.conceptCode} ${money(l.amount)}`).join(' + ')}{a.detail.reason && <div className="hint">{a.detail.reason}</div>}</td></tr>
        ))}</tbody></table>
      {!!trace.costDistribution?.byCostCenter?.length && (<>
        <h4>5. Distribución por centro de costo</h4>
        <table className="table nested"><thead><tr><th>Centro de costo</th><th>Haberes</th><th>Descuentos</th><th>Aportes empleador</th><th>Costo total</th></tr></thead>
          <tbody>{trace.costDistribution.byCostCenter.map((c) => <tr key={c.costCenterId ?? '—'}><td>{costCenters[c.costCenterId ?? ''] ?? c.costCenterId ?? '—'}</td><td>{money(c.haberes)}</td><td>{money(c.descuentos)}</td><td>{money(c.aportesEmpleador)}</td><td>{money(c.costoTotal)}</td></tr>)}</tbody></table>
      </>)}
      {!!trace.notes?.length && <><h4>Notas del motor</h4><ul className="hint">{trace.notes.map((n, i) => <li key={i}>{n}</li>)}</ul></>}
    </div>
  );
}
