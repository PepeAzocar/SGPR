import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { TraceView } from '../components/TraceView';
import { useReferenceOptions } from '../components/useReferenceOptions';

interface Period { id: string; year: number; month: number }
interface ResultRow { id: string; resultSequence: number; resultType: string; isCurrent: boolean; netAmount: string; engineVersion: string | null; employee: { firstName: string; lastName: string } }
interface ResultFull { id: string; engineTrace: unknown; details: Array<{ conceptCode: string; conceptName: string; amount: string; algorithmCode: string | null; formula: string | null; employerCost: boolean; informative: boolean }>; accumulators?: Array<{ accumulatorCode: string; kind: string; value: string }> }
const money = (v: string | number | null | undefined) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('es-CL', { maximumFractionDigits: 2 }));

/** Motor parametrizable — trazabilidad de una liquidación: entradas, segmentos, fórmulas, acumuladores y resultados. */
export function PayrollTracePage() {
  const refs = useReferenceOptions();
  const [periods, setPeriods] = useState<Period[]>([]);
  const [period, setPeriod] = useState('');
  const [results, setResults] = useState<ResultRow[]>([]);
  const [result, setResult] = useState<ResultFull | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.get<Period[]>('/payroll-periods').then(setPeriods).catch((e) => setError(e instanceof ApiError ? e.message : 'No se pudo cargar')); }, []);
  useEffect(() => { if (period) api.get<ResultRow[]>(`/payroll-results?payrollPeriodId=${period}&current=false`).then(setResults).catch(() => setResults([])); }, [period]);
  const ccNames = Object.fromEntries((refs.CostCenter ?? []).map((o) => [o.id, o.label]));
  return (
    <div>
      <h1>Trazabilidad del cálculo</h1>
      {error && <p className="error">{error}</p>}
      <div className="form-grid">
        <label>Período<select value={period} onChange={(e) => { setPeriod(e.target.value); setResult(null); }}><option value="">Seleccionar…</option>{periods.map((p) => <option key={p.id} value={p.id}>{String(p.month).padStart(2, '0')}/{p.year}</option>)}</select></label>
        <label>Liquidación<select value={result?.id ?? ''} onChange={(e) => e.target.value && api.get<ResultFull>(`/payroll-results/${e.target.value}`).then(setResult)}><option value="">Seleccionar…</option>{results.map((r) => <option key={r.id} value={r.id}>{r.employee.firstName} {r.employee.lastName} · #{r.resultSequence} {r.resultType}{r.isCurrent ? ' (vigente)' : ''} · {money(r.netAmount)} · {r.engineVersion ?? ''}</option>)}</select></label>
      </div>
      {result && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Resultado persistido</h3>
          <table className="table nested"><thead><tr><th>Concepto</th><th>Algoritmo</th><th>Monto</th><th>Fórmula</th></tr></thead>
            <tbody>{result.details.filter((d) => !d.informative).map((d, i) => <tr key={i}><td>{d.conceptCode}<div className="hint">{d.conceptName}{d.employerCost ? ' · aporte empleador' : ''}</div></td><td>{d.algorithmCode}</td><td>{money(d.amount)}</td><td className="hint">{d.formula}</td></tr>)}</tbody></table>
          {!!result.accumulators?.length && (<>
            <h3>Acumuladores persistidos</h3>
            <table className="table nested"><thead><tr><th>Acumulador</th><th>Tipo</th><th>Valor</th></tr></thead>
              <tbody>{result.accumulators.map((a) => <tr key={a.accumulatorCode}><td>{a.accumulatorCode}</td><td>{a.kind}</td><td>{money(a.value)}</td></tr>)}</tbody></table>
          </>)}
          <h3>Traza del motor</h3>
          <TraceView trace={result.engineTrace as never} costCenters={ccNames} refs={refs} />
        </div>
      )}
    </div>
  );
}
