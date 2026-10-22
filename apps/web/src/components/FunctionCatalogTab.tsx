import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { Employee } from '../api/types';

export interface DataFunctionDef {
  code: string; description: string; dataClass: string; params: Array<{ name: string; type: string }>; result: string; temporal: string; validations: string; missing: string;
}
export interface FunctionCatalog { functions: DataFunctionDef[]; temporal: Array<{ code: string; description: string }> }
interface EvalResult {
  outcome: 'VALOR' | 'NO VERIFICABLE'; value?: number; reason?: string;
  calls: Array<{ function: string; args: Array<string | number>; result: string | number; reason?: string; records: Array<{ itemCode: string; value: unknown; validFrom: string; validTo: string | null }> }>;
}

/** Fase 14 — Catálogo de consultas especializadas a Clases de Datos, con prueba por colaborador. */
export function FunctionCatalogTab() {
  const [catalog, setCatalog] = useState<FunctionCatalog | null>(null);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [employeeId, setEmployeeId] = useState('');
  const [period, setPeriod] = useState(new Date().toISOString().slice(0, 7));
  const [expression, setExpression] = useState('CONTRATO_VIGENTE(FIN_PERIODO)');
  const [result, setResult] = useState<EvalResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api.get<FunctionCatalog>('/payroll-engine/functions'), api.get<Employee[]>('/employees')])
      .then(([c, e]) => { setCatalog(c); setEmployees(e); })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'No se pudo cargar el catálogo'));
  }, []);

  async function test() {
    setError(null);
    setResult(null);
    try {
      setResult(await api.post<EvalResult>('/payroll-engine/functions/evaluate', { employeeId, period, expression }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Expresión inválida');
    }
  }

  return (
    <div>
      <p className="hint">
        Funciones reutilizables que consultan exclusivamente Clases de Datos integradas. Responden un valor, un incumplimiento (0) o
        NO VERIFICABLE cuando falta o es inconsistente la información: la ausencia de datos nunca se interpreta como 0 ni falso,
        salvo la regla explícita indicada en cada función.
      </p>
      {error && <p className="error">{error}</p>}
      <table className="table">
        <thead><tr><th>Función</th><th>Clase de Datos</th><th>Resultado</th><th>Regla temporal</th><th>Validaciones</th><th>Información inexistente</th></tr></thead>
        <tbody>
          {catalog?.functions.map((f) => (
            <tr key={f.code}>
              <td><code>{f.code}({f.params.map((p) => p.name).join(', ')})</code><div className="hint">{f.description}</div></td>
              <td>{f.dataClass}</td>
              <td>{f.result}</td>
              <td style={{ maxWidth: 260 }}>{f.temporal}</td>
              <td style={{ maxWidth: 220 }}>{f.validations}</td>
              <td style={{ maxWidth: 260 }}>{f.missing}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">Argumentos temporales: {catalog?.temporal.map((t) => `${t.code} (${t.description})`).join(' · ')}. Los códigos se escriben entre comillas simples, p. ej. 'CC-ATENCION'.</p>

      <div className="card form-grid">
        <h3 style={{ gridColumn: '1 / -1', margin: 0 }}>Probar con un colaborador</h3>
        <label>
          Colaborador
          <select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
            <option value="">Seleccionar...</option>
            {employees.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}</option>)}
          </select>
        </label>
        <label>Período<input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} /></label>
        <label style={{ gridColumn: '1 / -1' }}>Expresión<input value={expression} onChange={(e) => setExpression(e.target.value)} style={{ fontFamily: 'monospace' }} /></label>
        <div className="form-actions"><button type="button" onClick={test} disabled={!employeeId || !expression}>Probar</button></div>
      </div>
      {result && (
        <div className="card">
          <p><strong>{result.outcome === 'VALOR' ? `Resultado: ${result.value}` : 'NO VERIFICABLE'}</strong>{result.reason ? ` — ${result.reason}` : ''}</p>
          <table className="table nested">
            <thead><tr><th>Función</th><th>Argumentos</th><th>Resultado</th><th>Antecedentes consultados</th></tr></thead>
            <tbody>
              {result.calls.map((c, i) => (
                <tr key={i}>
                  <td>{c.function}</td>
                  <td>{c.args.join(', ')}</td>
                  <td>{String(c.result)}{c.reason ? <div className="hint">{c.reason}</div> : null}</td>
                  <td>{c.records.map((r, j) => <div key={j} className="hint">{r.itemCode} = {String(r.value)} [{r.validFrom} a {r.validTo ?? 'vigente'}]</div>)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
