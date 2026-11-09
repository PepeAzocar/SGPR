import { Fragment, useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { CostCenter, Department, Employee, StaffCategory } from '../api/types';
import { EligibilityDetail, type ConfigurableEvaluation } from './CalculationAudit';
import { SearchSelect } from './SearchSelect';

interface Process { id: string; type: string; status: string; payrollPeriod: { code: string | null; year: number; month: number }; legalEntity: { name: string }; laborRegime: { name: string } }
interface Group { key: string; beneficiaries: number; total: string }
interface SimulationResult {
  id: string; createdAt: string; concept: { code: string; name: string }; version: number; status: string; period: string; scope: string;
  summary: {
    evaluated: number; eligible: number; notEligible: number; notVerifiable: number; blocked: number; notCalculated: number; beneficiaries: number;
    totalCost: string; annualProjection: string; periodicity: string; budget: string | null; budgetAvailable: string | null; withinBudget: boolean | null;
    byCostCenter: Group[]; byFundingSource: Group[];
  };
  differences: null | {
    previousAt: string; previousVersion: number; totalCostBefore: string; totalCostAfter: string; deltaCost: string; beneficiariesBefore: number; beneficiariesAfter: number;
    changes: Array<{ name: string; outcomeBefore: string; outcomeAfter: string; amountBefore: string | null; amountAfter: string | null }>;
  };
  results: Array<{ employeeId: string; name: string; outcome: string; amount: string | null; reason: string | null; evaluation: ConfigurableEvaluation | null }>;
}

const money = (v: string | number | null | undefined) => (v === null || v === undefined ? '—' : `$${Number(v).toLocaleString('es-CL')}`);
const BADGE: Record<string, string> = { ELEGIBLE: 'active', 'NO ELEGIBLE': 'inactive', 'NO VERIFICABLE': 'open', BLOQUEADO: 'cancelled' };

/**
 * Fase 14 — Simulación de una versión de concepto por colaborador o grupo (mismo motor que la
 * nómina, sin escribir liquidaciones): elegibles, excluidos y no verificables, condiciones,
 * antecedentes, variables, operación, costo, distribución y diferencias con la anterior.
 */
export function ConceptSimulationPanel({ formula, concept, onClose }: { formula: { id: string; version: number; status: string }; concept: { code: string; name: string }; onClose: () => void }) {
  const [processes, setProcesses] = useState<Process[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [costCenters, setCostCenters] = useState<CostCenter[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [categories, setCategories] = useState<StaffCategory[]>([]);
  const [req, setReq] = useState({ processId: '', scope: 'GLOBAL', scopeReferenceId: '', employeeIds: [] as string[] });
  const [result, setResult] = useState<SimulationResult | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all([api.get<Process[]>('/payroll-processes'), api.get<Employee[]>('/employees'), api.get<CostCenter[]>('/cost-centers'), api.get<Department[]>('/departments'), api.get<StaffCategory[]>('/staff-categories')])
      .then(([p, e, c, d, s]) => { setProcesses(p.filter((x) => x.type === 'REGULAR')); setEmployees(e); setCostCenters(c); setDepartments(d); setCategories(s); })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los catálogos'));
  }, []);

  async function run() {
    setBusy(true); setError(null);
    try {
      setResult(await api.post<SimulationResult>(`/payroll-formulas/${formula.id}/simulate`, {
        processId: req.processId, scope: req.scope, scopeReferenceId: req.scope !== 'GLOBAL' ? req.scopeReferenceId : undefined, employeeIds: req.employeeIds.length ? req.employeeIds : undefined,
      }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo simular');
    } finally {
      setBusy(false);
    }
  }

  const refOptions = req.scope === 'EMPLOYEE' ? employees.map((e) => ({ id: e.id, label: `${e.firstName} ${e.lastName}` }))
    : req.scope === 'COST_CENTER' ? costCenters.map((c) => ({ id: c.id, label: `${c.code} — ${c.name}` }))
      : req.scope === 'AREA' ? departments.map((d) => ({ id: d.id, label: d.name }))
        : req.scope === 'STAFF_CATEGORY' ? categories.map((s) => ({ id: s.id, label: s.name })) : [];
  const s = result?.summary;

  return (
    <div className="card">
      <div className="page-header">
        <h3 style={{ margin: 0 }}>Simulación — {concept.name} v{formula.version} ({formula.status})</h3>
        <button type="button" onClick={onClose}>Cerrar</button>
      </div>
      <p className="hint">Ejecuta el motor de nómina con esta versión sin escribir liquidaciones; cada simulación queda registrada para compararla.</p>
      {error && <p className="error">{error}</p>}
      <div className="form-grid">
        <label>Proceso regular
          <select value={req.processId} onChange={(e) => setReq({ ...req, processId: e.target.value })}>
            <option value="">Seleccionar...</option>
            {processes.map((p) => <option key={p.id} value={p.id}>{p.payrollPeriod.code ?? `${p.payrollPeriod.year}-${p.payrollPeriod.month}`} · {p.legalEntity.name} · {p.laborRegime.name} ({p.status})</option>)}
          </select>
        </label>
        <label>Alcance
          <select value={req.scope} onChange={(e) => setReq({ ...req, scope: e.target.value, scopeReferenceId: '' })}>
            <option value="GLOBAL">Todo el proceso</option><option value="EMPLOYEE">Un colaborador</option><option value="COST_CENTER">Centro de costo</option><option value="AREA">Área</option><option value="STAFF_CATEGORY">Estamento</option>
          </select>
        </label>
        {req.scope !== 'GLOBAL' && (
          <label>Selección
            <select value={req.scopeReferenceId} onChange={(e) => setReq({ ...req, scopeReferenceId: e.target.value })}>
              <option value="">Seleccionar...</option>{refOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
          </label>
        )}
        {req.scope === 'GLOBAL' && (
          <label>Colaboradores (opcional)
            <SearchSelect multiple size={4} value={req.employeeIds} onChange={(e) => setReq({ ...req, employeeIds: [...e.target.selectedOptions].map((o) => o.value) })}>
              {employees.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}</option>)}
            </SearchSelect>
          </label>
        )}
        <div className="form-actions"><button type="button" onClick={run} disabled={!req.processId || busy}>{busy ? 'Simulando…' : 'Simular'}</button></div>
      </div>

      {result && s && (
        <>
          <p>
            <strong>{result.scope} · {result.period}</strong>: evaluados {s.evaluated} · elegibles {s.eligible} · no elegibles {s.notEligible} ·
            no verificables {s.notVerifiable} · bloqueados {s.blocked}{s.notCalculated ? ` · no calculados ${s.notCalculated}` : ''}
          </p>
          <p>
            Beneficiarios <strong>{s.beneficiaries}</strong> · costo del período <strong>{money(s.totalCost)}</strong> · proyección anual ({s.periodicity.toLowerCase()}) {money(s.annualProjection)}
            {s.budget !== null && <> · presupuesto {money(s.budget)} · {s.withinBudget ? <span className="badge active">dentro del presupuesto</span> : <span className="badge cancelled">excede el presupuesto</span>} (saldo {money(s.budgetAvailable)})</>}
          </p>
          <div className="form-grid">
            <table className="table nested">
              <thead><tr><th>Centro de costo</th><th>Beneficiarios</th><th>Costo</th></tr></thead>
              <tbody>{s.byCostCenter.map((g) => <tr key={g.key}><td>{g.key}</td><td>{g.beneficiaries}</td><td>{money(g.total)}</td></tr>)}</tbody>
            </table>
            <table className="table nested">
              <thead><tr><th>Fuente de financiamiento</th><th>Beneficiarios</th><th>Costo</th></tr></thead>
              <tbody>{s.byFundingSource.map((g) => <tr key={g.key}><td>{g.key}</td><td>{g.beneficiaries}</td><td>{money(g.total)}</td></tr>)}</tbody>
            </table>
          </div>
          {result.differences && (
            <div className="card">
              <strong>Diferencias con la simulación anterior</strong> ({new Date(result.differences.previousAt).toLocaleString('es-CL')}, v{result.differences.previousVersion}):
              costo {money(result.differences.totalCostBefore)} → {money(result.differences.totalCostAfter)} (Δ {money(result.differences.deltaCost)}) ·
              beneficiarios {result.differences.beneficiariesBefore} → {result.differences.beneficiariesAfter}
              {result.differences.changes.map((c, i) => <div key={i} className="hint">{c.name}: {c.outcomeBefore} {money(c.amountBefore)} → {c.outcomeAfter} {money(c.amountAfter)}</div>)}
              {result.differences.changes.length === 0 && <div className="hint">Sin cambios por colaborador.</div>}
            </div>
          )}
          <table className="table">
            <thead><tr><th>Colaborador</th><th>Resultado</th><th>Monto</th><th>Motivo</th><th></th></tr></thead>
            <tbody>
              {result.results.map((r) => (
                <Fragment key={r.employeeId}>
                  <tr>
                    <td>{r.name}</td>
                    <td><span className={`badge ${BADGE[r.outcome] ?? ''}`}>{r.outcome}</span></td>
                    <td>{money(r.amount)}</td>
                    <td style={{ maxWidth: 380 }}>{r.reason ?? '—'}</td>
                    <td>{r.evaluation && <button type="button" onClick={() => setOpen(open === r.employeeId ? null : r.employeeId)}>{open === r.employeeId ? 'Ocultar' : 'Ver cálculo'}</button>}</td>
                  </tr>
                  {open === r.employeeId && r.evaluation && <tr><td colSpan={5}><EligibilityDetail ev={r.evaluation} /></td></tr>}
                </Fragment>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
