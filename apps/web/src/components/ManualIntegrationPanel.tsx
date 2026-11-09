import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { CostCenter, Department, Employee, LaborRegime, LegalEntity, StaffCategory } from '../api/types';
import { SearchSelect } from './SearchSelect';

interface ManualReport {
  batch: string;
  aggregates: number;
  totals: { processed: number; integrated: number; heldInconsistent: number; heldWindow: number; failed: number; observed: number; pending: number };
  detail: Array<{ type: string; id: string; name: string; events: Array<{ sequence: number; sourceType: string; result: string; reason: string | null }> }>;
}

const SOURCE: Record<string, string> = { MANUAL_RECONCILE: 'Integración manual', SUPPLEMENTAL: 'Antecedente complementario', LEAVE: 'Licencia médica', CONTRACT: 'Contrato', EMPLOYEE: 'Ficha del colaborador', BANK_ACCOUNT: 'Cuenta bancaria', EMPLOYEE_EVENT: 'Evento del colaborador', EXCEPTION_RECHECK: 'Reevaluación de incidencia' };

const RESULT_LABEL: Record<string, { label: string; badge: string }> = {
  INTEGRADO: { label: 'Integrado', badge: 'active' },
  RETENIDO_INCONSISTENCIA: { label: 'Retenido por inconsistencia', badge: 'inactive' },
  EN_ESPERA_VENTANA: { label: 'En espera por ventana', badge: 'open' },
  FALLIDO: { label: 'Error técnico', badge: 'inactive' },
  OBSERVADO: { label: 'Observado', badge: 'inactive' },
  PENDIENTE: { label: 'Pendiente', badge: 'open' },
};

/**
 * INT-003 — Integración manual: selección de colaboradores o de un grupo y ejecución con el
 * mismo motor que la integración automática, con informe de lo procesado.
 */
export function ManualIntegrationPanel({ onDone }: { onDone: () => void }) {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [entities, setEntities] = useState<LegalEntity[]>([]);
  const [regimes, setRegimes] = useState<LaborRegime[]>([]);
  const [categories, setCategories] = useState<StaffCategory[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [costCenters, setCostCenters] = useState<CostCenter[]>([]);
  const [sel, setSel] = useState({ employeeIds: [] as string[], legalEntityId: '', laborRegimeId: '', staffCategoryId: '', departmentId: '', costCenterId: '', includeCollective: false, reevaluatePending: true });
  const [preview, setPreview] = useState<string | null>(null);
  const [report, setReport] = useState<ManualReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all([
      api.get<Employee[]>('/employees'), api.get<LegalEntity[]>('/legal-entities'), api.get<LaborRegime[]>('/labor-regimes'),
      api.get<StaffCategory[]>('/staff-categories'), api.get<Department[]>('/departments'), api.get<CostCenter[]>('/cost-centers'),
    ]).then(([e, l, r, s, d, c]) => { setEmployees(e); setEntities(l); setRegimes(r); setCategories(s); setDepartments(d); setCostCenters(c); })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los catálogos'));
  }, []);

  const body = () => Object.fromEntries(Object.entries(sel).filter(([, v]) => (Array.isArray(v) ? v.length : v !== '')));

  async function doPreview() {
    setError(null);
    try {
      const p = await api.post<{ employees: number; legalEntities: number }>('/integration/manual/preview', body());
      setPreview(`La selección alcanza ${p.employees} colaborador(es)${p.legalEntities ? ` y ${p.legalEntities} empleador(es) (antecedentes colectivos)` : ''}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Selección inválida');
    }
  }

  async function run() {
    setBusy(true);
    setError(null);
    try {
      setReport(await api.post<ManualReport>('/integration/manual', body()));
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo ejecutar la integración manual');
    } finally {
      setBusy(false);
    }
  }

  const select = (label: string, key: keyof typeof sel, options: Array<{ id: string; label: string }>) => (
    <label>
      {label}
      <select value={sel[key] as string} onChange={(e) => setSel({ ...sel, [key]: e.target.value })}>
        <option value="">Todos</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
    </label>
  );

  return (
    <div className="card">
      <h2 style={{ marginTop: 0 }}>Integración manual</h2>
      <p className="hint">
        Integra ahora a uno o varios colaboradores, o a un grupo, con el mismo motor y el mismo test de consistencia que la integración
        automática. Lo inconsistente queda retenido con su motivo; lo demás se integra respetando las ventanas del calendario.
      </p>
      {error && <p className="error">{error}</p>}
      <div className="form-grid">
        <label>
          Colaboradores (selección múltiple)
          <SearchSelect multiple size={5} value={sel.employeeIds} onChange={(e) => setSel({ ...sel, employeeIds: [...e.target.selectedOptions].map((o) => o.value) })}>
            {employees.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}</option>)}
          </SearchSelect>
        </label>
        {select('Empleador', 'legalEntityId', entities.map((l) => ({ id: l.id, label: l.name })))}
        {select('Régimen jurídico', 'laborRegimeId', regimes.map((r) => ({ id: r.id, label: r.name })))}
        {select('Estamento', 'staffCategoryId', categories.map((s) => ({ id: s.id, label: s.name })))}
        {select('Área', 'departmentId', departments.map((d) => ({ id: d.id, label: d.name })))}
        {select('Centro de costo', 'costCenterId', costCenters.map((c) => ({ id: c.id, label: `${c.code} — ${c.name}` })))}
        <label><span><input type="checkbox" checked={sel.includeCollective} onChange={(e) => setSel({ ...sel, includeCollective: e.target.checked })} /> Incluir antecedentes colectivos del empleador</span></label>
        <label><span><input type="checkbox" checked={sel.reevaluatePending} onChange={(e) => setSel({ ...sel, reevaluatePending: e.target.checked })} /> Reevaluar antecedentes pendientes y retenidos</span></label>
      </div>
      <div className="row-actions">
        <button type="button" onClick={doPreview}>Ver alcance</button>
        <button type="button" onClick={run} disabled={busy}>{busy ? 'Integrando…' : 'Integrar ahora'}</button>
      </div>
      {preview && <p className="hint">{preview}</p>}
      {report && (
        <>
          <p>
            <strong>Informe {report.batch}</strong>: {report.aggregates} agregado(s) · procesados {report.totals.processed} · integrados {report.totals.integrated} ·
            retenidos por inconsistencia {report.totals.heldInconsistent} · en espera por ventana {report.totals.heldWindow} · fallidos {report.totals.failed}
          </p>
          <table className="table nested">
            <thead><tr><th>Colaborador / empleador</th><th>Origen</th><th>Resultado</th><th>Motivo</th></tr></thead>
            <tbody>
              {report.detail.flatMap((d) => d.events.map((e) => (
                <tr key={`${d.id}-${e.sequence}`}>
                  <td>{d.name}</td>
                  <td>{SOURCE[e.sourceType] ?? e.sourceType}</td>
                  <td><span className={`badge ${RESULT_LABEL[e.result]?.badge ?? ''}`}>{RESULT_LABEL[e.result]?.label ?? e.result}</span></td>
                  <td style={{ maxWidth: 420 }}>{e.reason ?? '—'}</td>
                </tr>
              )))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
