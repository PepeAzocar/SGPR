import { Fragment, useState } from 'react';

/** Respuesta de GET /payroll-results/:id/audit (CALC-002). */
export interface CalculationAuditData {
  employee: string;
  period: string;
  kind: string;
  mode: string;
  status: string;
  isCurrent: boolean;
  closed: boolean;
  engineVersion: string | null;
  calculatedAt: string;
  dataAsOf: string | null;
  rounding: string;
  blocked: boolean;
  blocks: string[];
  notes: string[];
  steps: Array<{ sequence: number; code: string; version: number; kind: string; description: string | null }>;
  concepts: Array<{
    sequence: number | null;
    conceptCode: string;
    conceptName: string;
    section: string;
    amount: string;
    contract: string | null;
    origin: string | null;
    algorithm: { code: string; version: number | null; kind: string; description: string | null } | null;
    dataClass: { item: string; itemName: string; classCode: string; className: string | null } | null;
    sources: Array<{ label: string; value: string | null; vigencia: string | null; from: string | null }>;
    values: { base: string | null; rate: string | null; quantity: string | null };
    parameters: Array<{ kind: string; code: string; name: string; version: number; scope: string; value: string; vigencia: string; source: string | null; brackets?: Array<{ from: string; to: string; factor: string; rebateUtm: string }> }>;
    registeredFormula: string | null;
    operation: { text: string; raw: string | null; rounding: string | null; matches: boolean | null; note?: string };
    correction: { should: string; prior: string; difference: string } | null;
    limitations: string[];
  }>;
  reconciliation: Array<{ label: string; operation: string; expected: string; registered: string; ok: boolean | null; components?: Array<{ label: string; amount: string }>; note?: string }>;
  verified: { concepts: number; notVerifiable: number; mismatches: string[]; reconciliationFailures: string[] };
  limitations: string[];
  /** Fase 14: conceptos configurables evaluados (aplicados o no) con su elegibilidad. */
  configurable?: ConfigurableEvaluation[];
}

export interface ConfigurableEvaluation {
  conceptCode: string; conceptName: string; version: number; outcome: string; reason: string | null; formula: string; variables: Record<string, string>;
  montoBase: string | null; raw: string | null; rounding: string; amount: string | null;
  theoretical?: string | null; proportionality?: string | null;
  /** BIE-004: contrato evaluado y consultas de la fórmula (p. ej. factor de bienios). */
  contractId?: string | null;
  calls?: Array<{ function: string; args: unknown[]; result: unknown; reason?: string; records: Array<{ itemCode: string; value: unknown; validFrom: string; validTo: string | null }>; tables?: Array<{ table: string; version: number; key: string; value: string }> }>;
  checks: Array<{ kind: string; code: string; label: string; expression?: string; result: string; detail: string; calls?: Array<{ function: string; args: unknown[]; result: unknown; reason?: string; records: Array<{ itemCode: string; value: unknown; validFrom: string; validTo: string | null }> }> }>;
}

const VERDICT_BADGE: Record<string, string> = { CUMPLE: 'active', 'NO CUMPLE': 'inactive', 'NO VERIFICABLE': 'open', ELEGIBLE: 'active', 'NO ELEGIBLE': 'inactive', BLOQUEADO: 'cancelled' };

/** Elegibilidad y cálculo de un concepto configurable: condiciones, antecedentes y operación. */
export function EligibilityDetail({ ev }: { ev: ConfigurableEvaluation }) {
  return (
    <div className="card">
      <p style={{ marginTop: 0 }}>
        <strong>{ev.conceptName}</strong> ({ev.conceptCode} v{ev.version}) — <span className={`badge ${VERDICT_BADGE[ev.outcome] ?? ''}`}>{ev.outcome}</span>
        {ev.reason ? <span className="hint"> {ev.reason}</span> : null}
        {ev.contractId ? <span className="hint"> · contrato {ev.contractId}</span> : null}
      </p>
      <table className="table nested">
        <thead><tr><th>Condición / cobertura</th><th>Expresión</th><th>Resultado</th><th>Antecedentes consultados (Clases de Datos)</th></tr></thead>
        <tbody>
          {ev.checks.map((c) => (
            <tr key={`${c.kind}-${c.code}`}>
              <td>{c.label}<div className="hint">{c.kind === 'COBERTURA' ? 'Cobertura' : 'Condición'}</div></td>
              <td style={{ fontFamily: 'monospace' }}>{c.expression ?? '—'}</td>
              <td><span className={`badge ${VERDICT_BADGE[c.result] ?? ''}`}>{c.result}</span><div className="hint">{c.detail}</div></td>
              <td>{(c.calls ?? []).map((k, i) => (
                <div key={i} className="hint">{k.function}({k.args.join(', ')}) = {String(k.result)}{k.reason ? ` — ${k.reason}` : ''}
                  {k.records.map((r, j) => <div key={j}>· {r.itemCode} = {String(r.value)} [{r.validFrom} a {r.validTo ?? 'vigente'}]</div>)}
                </div>
              ))}</td>
            </tr>
          ))}
          {ev.checks.length === 0 && <tr><td colSpan={4} className="hint">Sin condiciones de cobertura ni de aplicación (aplica a todos).</td></tr>}
        </tbody>
      </table>
      {ev.outcome === 'ELEGIBLE' && (
        <p className="hint">
          Fórmula v{ev.version}: <code>{ev.formula}</code>{ev.montoBase ? ` · MONTO_BASE = ${ev.montoBase}` : ''}
          {Object.keys(ev.variables).length ? ` · variables: ${Object.entries(ev.variables).map(([k, v]) => `${k} = ${v}`).join(', ')}` : ''}
          {ev.proportionality ? ` · teórico ${ev.theoretical} · proporcional ${ev.proportionality}` : ''}
          {ev.raw ? ` · resultado ${ev.raw} → redondeo ${ev.rounding.toLowerCase()} = ${ev.amount}` : ''}
          {(ev.calls ?? []).map((k, i) => (
            <span key={i} style={{ display: 'block' }}>{k.function}({k.args.join(', ')}) = {String(k.result)}
              {k.records.map((r) => ` · ${r.itemCode} = ${String(r.value)}`).join('')}
              {(k.tables ?? []).map((t) => ` · tabla ${t.table} v${t.version}, posición ${t.key} = ${t.value}`).join('')}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

const SECTION_ORDER = ['Haber imponible', 'Haber no imponible', 'Descuento legal y previsional', 'Otro descuento', 'Aporte del empleador'];

function Verdict({ ok }: { ok: boolean | null }) {
  if (ok === true) return <span className="badge active">Verificado</span>;
  if (ok === false) return <span className="badge cancelled">No coincide</span>;
  return <span className="badge">No verificable</span>;
}

/**
 * Auditoría del cálculo para el operador: cada concepto con su origen, algoritmo,
 * parámetros aplicados (con valor y vigencia) y la operación completa verificada contra
 * el importe registrado; al final, el resumen y la conciliación con sus componentes.
 */
export function CalculationAudit({ audit }: { audit: CalculationAuditData }) {
  const [open, setOpen] = useState<string | null>(null);
  const concepts = [...audit.concepts].sort((a, b) => SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section) || (a.sequence ?? 0) - (b.sequence ?? 0));
  const v = audit.verified;
  return (
    <div>
      <p className="hint">
        {audit.kind} · liquidación {audit.mode === 'Completa' ? 'completa' : 'por diferencias'} · motor {audit.engineVersion ?? 'no registrado'} · calculada el{' '}
        {new Date(audit.calculatedAt).toLocaleString('es-CL')} con antecedentes al {audit.dataAsOf ? new Date(audit.dataAsOf).toLocaleString('es-CL') : '—'}.
        Se muestran los valores y versiones efectivamente aplicados al calcular, no los parámetros actuales. {audit.rounding}.
      </p>
      <p>
        <strong>{v.concepts}</strong> de {audit.concepts.length} conceptos verificados con sus valores registrados
        {v.notVerifiable ? `, ${v.notVerifiable} sin operación verificable` : ''}
        {v.mismatches.length ? <span className="error"> · No coinciden: {v.mismatches.join(', ')}</span> : ''}
        {v.reconciliationFailures.length ? <span className="error"> · Conciliación con diferencias: {v.reconciliationFailures.join(', ')}</span> : ' · conciliación sin diferencias'}
      </p>
      {audit.blocked && (
        <div className="card">
          <p className="error" style={{ margin: 0 }}><strong>Cálculo bloqueado para cierre y pago.</strong> Antecedentes o parámetros que lo impidieron:</p>
          <ul>{audit.blocks.map((b) => <li key={b}>{b}</li>)}</ul>
        </div>
      )}
      {audit.limitations.length > 0 && (
        <div className="card"><strong>Limitaciones de la información histórica</strong><ul>{audit.limitations.map((l) => <li key={l}>{l}</li>)}</ul></div>
      )}

      <h3>Conceptos</h3>
      <table className="table">
        <thead>
          <tr><th>Concepto</th><th>Tipo</th><th>Algoritmo</th><th>Operación</th><th>Importe</th><th>Verificación</th><th></th></tr>
        </thead>
        <tbody>
          {concepts.map((c) => {
            const key = `${c.conceptCode}-${c.sequence}`;
            return (
              <Fragment key={key}>
                <tr>
                  <td>{c.conceptName}{c.contract ? <div className="hint">Contrato {c.contract}</div> : null}</td>
                  <td>{c.section}</td>
                  <td>{c.algorithm ? `${c.algorithm.code} v${c.algorithm.version ?? '?'}` : '—'}</td>
                  <td style={{ maxWidth: 420 }}>{c.operation.text}</td>
                  <td><strong>{c.amount}</strong></td>
                  <td><Verdict ok={c.operation.matches} /></td>
                  <td><button type="button" onClick={() => setOpen(open === key ? null : key)}>{open === key ? 'Cerrar' : 'Ver detalle'}</button></td>
                </tr>
                {open === key && (
                  <tr>
                    <td colSpan={7}>
                      <div className="form-grid">
                        <div>
                          <strong>Algoritmo</strong>
                          <div>{c.algorithm ? `${c.algorithm.code} versión ${c.algorithm.version} — ${c.algorithm.kind}` : 'Sin algoritmo registrado'}</div>
                          {c.algorithm?.description && <div className="hint">{c.algorithm.description}</div>}
                          <strong>Origen</strong>
                          <div>{c.origin ?? '—'}{c.dataClass ? ` · Clase de Datos ${c.dataClass.classCode}${c.dataClass.className ? ` (${c.dataClass.className})` : ''} · ${c.dataClass.itemName}` : ''}</div>
                          {c.sources.map((s, i) => (
                            <div key={i} className="hint">{s.label}{s.value ? `: ${s.value}` : ''}{s.vigencia ? ` · vigencia ${s.vigencia}` : ''}{s.from ? ` · ${s.from}` : ''}</div>
                          ))}
                        </div>
                        <div>
                          <strong>Valores registrados</strong>
                          <div>Base: {c.values.base ?? '—'} · Tasa o factor: {c.values.rate ?? '—'} · Cantidad: {c.values.quantity ?? '—'}</div>
                          <strong>Operación</strong>
                          <div>{c.operation.text}</div>
                          {c.operation.raw && <div className="hint">Resultado antes de redondear: {c.operation.raw}{c.operation.rounding ? ` · ${c.operation.rounding}` : ''}</div>}
                          {c.correction && <div className="hint">Corrección: recalculado {c.correction.should} − ya liquidado {c.correction.prior} = diferencia {c.correction.difference}</div>}
                          {c.operation.note && <div className="hint">{c.operation.note}</div>}
                          {c.registeredFormula && <div className="hint">Fórmula registrada: {c.registeredFormula}</div>}
                          {c.limitations.map((l) => <div key={l} className="error">{l}</div>)}
                        </div>
                      </div>
                      {c.parameters.length > 0 && (
                        <table className="table nested">
                          <thead><tr><th>Parámetro aplicado</th><th>Valor</th><th>Versión</th><th>Vigencia</th><th>Alcance</th><th>Fuente</th></tr></thead>
                          <tbody>
                            {c.parameters.map((p, i) => (
                              <tr key={i}>
                                <td>{p.name}<div className="hint">{p.kind} · {p.code}</div></td>
                                <td>
                                  {p.value}
                                  {p.brackets && p.brackets.map((b) => <div key={b.from} className="hint">{b.from} a {b.to} UTM: factor {b.factor}, rebaja {b.rebateUtm} UTM</div>)}
                                </td>
                                <td>{p.version}</td>
                                <td>{p.vigencia}</td>
                                <td>{p.scope}</td>
                                <td>{p.source ?? '—'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>

      <h3>Resumen y conciliación del cálculo</h3>
      <table className="table">
        <thead><tr><th>Subtotal</th><th>Componentes y operación</th><th>Resultado</th><th>Registrado</th><th>Verificación</th></tr></thead>
        <tbody>
          {audit.reconciliation.map((k) => (
            <tr key={k.label}>
              <td><strong>{k.label}</strong></td>
              <td style={{ maxWidth: 480 }}>
                {k.components && k.components.length > 0 && k.components.map((c, i) => <div key={i} className="hint">{c.label}: {c.amount}</div>)}
                <div>{k.operation}</div>
                {k.note && <div className="hint">{k.note}</div>}
              </td>
              <td>{k.expected}</td>
              <td>{k.registered}</td>
              <td><Verdict ok={k.ok} /></td>
            </tr>
          ))}
        </tbody>
      </table>

      {audit.configurable && audit.configurable.length > 0 && (
        <>
          <h3>Conceptos configurables evaluados (elegibilidad y cálculo)</h3>
          {audit.configurable.map((ev) => <EligibilityDetail key={ev.conceptCode} ev={ev} />)}
        </>
      )}

      {audit.notes.length > 0 && (
        <>
          <h3>Observaciones del motor</h3>
          <ul>{audit.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </>
      )}
      <h3>Secuencia ejecutada</h3>
      <ol>
        {audit.steps.map((s) => <li key={s.code}>{s.code} v{s.version} — {s.kind}{s.description ? `: ${s.description}` : ''}</li>)}
      </ol>
    </div>
  );
}
