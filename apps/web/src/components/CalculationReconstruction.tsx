/** PROC-003 — Reconstrucción de una liquidación con sus definiciones y parámetros originales (lo registrado al calcular). */
interface Param { id: string; code?: string; version?: number; value?: string | null; scope?: string; from?: string | null; to?: string | null; status?: string; source?: string | null; missing?: boolean }
export interface ReconstructionData {
  resultId: string; period: string; engineVersion: string | null; dataAsOf: string | null; calculatedAt: string;
  algorithms: Array<{
    code: string; version: number; manifestVersion: number | null; parameters: Param[];
    applicability: { versionId: string; version: number; contracts: Array<{ contractId: string; applicable: boolean; reason: string | null }> } | null;
    definition: { versionId: string; mode: string; equivalent: boolean } | null;
    rules: Array<Record<string, unknown>>;
    lines: Array<{ conceptCode: string; contractId: string | null; amount: string; base: string | null; rate: string | null; formula: string | null; records: number }>;
  }>;
  configurable: Array<{ conceptCode: string; version: number; outcome: string; reason: string | null; amount: string | null; definition: { formulaExpression: string } | null }>;
  notes: string[]; blocks: string[];
}

const money = (v: string | null) => (v == null ? '—' : Number(v).toLocaleString('es-CL'));

export function CalculationReconstruction({ data }: { data: ReconstructionData }) {
  return (
    <div className="card">
      <h2 style={{ marginTop: 0 }}>Definiciones aplicadas (reconstrucción)</h2>
      <p className="hint">Motor {data.engineVersion ?? '—'} · período {data.period} · antecedentes al {data.dataAsOf ? new Date(data.dataAsOf).toLocaleString('es-CL') : '—'}. Se muestran las versiones de algoritmos, parámetros y definiciones registradas al calcular (no se recalcula).</p>
      <table className="table">
        <thead><tr><th>Procedimiento</th><th>Parámetros legales usados</th><th>Versiones de procedimiento</th><th>Regla aplicada</th><th>Líneas</th></tr></thead>
        <tbody>
          {data.algorithms.map((a) => (
            <tr key={a.code}>
              <td><strong>{a.code}</strong> v{a.version}{a.manifestVersion !== null && a.manifestVersion !== a.version && <div className="error">Ficha v{a.manifestVersion}</div>}</td>
              <td>{a.parameters.map((p) => <div key={p.id} className="hint">{p.missing ? `${p.id} (no encontrado)` : `${p.code} v${p.version} = ${p.value ?? '—'}${p.scope && p.scope !== 'GLOBAL' ? ` (${p.scope})` : ''}`}</div>)}{!a.parameters.length && '—'}</td>
              <td>
                {a.applicability && <div className="hint">Aplicabilidad v{a.applicability.version}: {a.applicability.contracts.map((c) => (c.applicable ? 'aplica' : `no aplica (${c.reason})`)).join('; ')}</div>}
                {a.definition && <div className="hint">Definición en {a.definition.mode.toLowerCase()}: {a.definition.equivalent ? 'equivalente' : 'con diferencias'}</div>}
                {!a.applicability && !a.definition && '—'}
              </td>
              <td>{a.rules.map((r, i) => <div key={i} className="hint">{String(r.branch ?? '')}{r.relationshipStart ? ` · relación desde ${String(r.relationshipStart)} (${String(r.yearsInRelationship)} años)` : ''}</div>)}{!a.rules.length && '—'}</td>
              <td>{a.lines.map((l, i) => <div key={i}>{l.conceptCode} {money(l.amount)}{l.formula && <div className="hint">{l.formula}</div>}</div>)}{!a.lines.length && '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {data.configurable.length > 0 && (
        <>
          <h3>Procedimientos configurables evaluados</h3>
          <table className="table">
            <thead><tr><th>Concepto</th><th>Versión</th><th>Resultado</th><th>Fórmula</th><th>Monto</th></tr></thead>
            <tbody>{data.configurable.map((c, i) => <tr key={i}><td>{c.conceptCode}</td><td>v{c.version}</td><td>{c.outcome}{c.reason && <div className="hint">{c.reason}</div>}</td><td style={{ fontFamily: 'monospace' }}>{c.definition?.formulaExpression ?? '—'}</td><td>{money(c.amount)}</td></tr>)}</tbody>
          </table>
        </>
      )}
      {data.blocks.length > 0 && <p className="error">Bloqueos: {data.blocks.join(' · ')}</p>}
    </div>
  );
}
