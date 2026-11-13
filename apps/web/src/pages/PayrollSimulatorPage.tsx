import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { TraceView } from '../components/TraceView';
import { useReferenceOptions } from '../components/useReferenceOptions';

interface SimLine { conceptCode: string; conceptName: string; amount: string; algorithm: string; employerCost: boolean; informative: boolean; pensionable: boolean; formula: string | null }
interface SimResult { kind: string; message?: string | null; lines?: SimLine[]; totals?: Record<string, string>; employerCost?: string | null; blocks?: string[]; accumulators?: Array<{ code: string; kind: string; value: string | null }>; trace?: unknown }
const money = (v: string | number | null | undefined) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('es-CL', { maximumFractionDigits: 2 }));
const today = new Date().toISOString().slice(0, 7);

/**
 * Motor parametrizable — Simulador de cálculo con antecedentes ficticios: ejecuta el mismo motor
 * (ruta legal, Splitter, grupos objetivo, conceptos, fórmulas y acumuladores configurados) sin leer
 * ni escribir datos de colaboradores reales y sin generar liquidaciones.
 */
export function PayrollSimulatorPage() {
  const refs = useReferenceOptions();
  const [concepts, setConcepts] = useState<Array<{ id: string; code: string; name: string; type: string }>>([]);
  const [c, setC] = useState({
    period: today, legalEntityId: '', laborRegimeId: '', contractTypeId: '', startDate: '2024-03-01', from: '', to: '', weeklyHours: '42', gratificationMode: '',
    afpId: '', healthInstitutionId: '', planUf: '', positionId: '', departmentId: '', staffCategoryId: '',
  });
  const [salary, setSalary] = useState([{ amount: '1200000', from: '2024-03-01' }]);
  const [centers, setCenters] = useState<Array<{ id: string; from: string }>>([]);
  const [leaves, setLeaves] = useState<Array<{ from: string; to: string }>>([]);
  const [inputs, setInputs] = useState<Array<{ conceptId: string; amount: string; quantity: string; unitAmount: string; date: string }>>([]);
  /** CT-HAB-01: versiones no activas (borrador, prueba o modelos de la biblioteca) que se incluyen solo en esta simulación. */
  const [draftFormulas, setDraftFormulas] = useState<Array<{ id: string; version: number; status: string; formulaExpression: string; concept: { code: string; name: string; isLibraryModel?: boolean } }>>([]);
  const [formulaIds, setFormulaIds] = useState<string[]>(() => (new URLSearchParams(window.location.search).get('formulas') ?? '').split(',').filter(Boolean));
  /** CT-HAB-01: declaración de asistencia ficticia del período (ausencias, atrasos, horas extra). */
  const [attendance, setAttendance] = useState({ absenceDays: '', lateMinutes: '', overtimeHours: '', workedDays: '' });
  const [result, setResult] = useState<SimResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.get<Array<{ id: string; code: string; name: string; type: string }>>('/payroll-concepts').then(setConcepts).catch(() => undefined); }, []);
  useEffect(() => { api.get<typeof draftFormulas>('/payroll-formulas').then((all) => setDraftFormulas(all.filter((x) => ['DRAFT', 'TESTING', 'PENDING_APPROVAL', 'APPROVED'].includes(x.status)))).catch(() => undefined); }, []);
  const sel = (key: string, label: string, field: keyof typeof c, optional = false) => (
    <label>{label}<select value={c[field]} onChange={(e) => setC({ ...c, [field]: e.target.value })}><option value="">{optional ? '—' : 'Seleccionar…'}</option>{(refs[key] ?? []).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
  );

  async function simulate() {
    setError(null); setResult(null); setBusy(true);
    try {
      setResult(await api.post<SimResult>('/payroll-engine/simulate-fictitious', {
        period: c.period, legalEntityId: c.legalEntityId, laborRegimeId: c.laborRegimeId,
        contract: {
          contractTypeId: c.contractTypeId, startDate: c.startDate, from: c.from || null, to: c.to || null, weeklyHours: c.weeklyHours ? Number(c.weeklyHours) : null, gratificationMode: c.gratificationMode || null,
          positionId: c.positionId || null, departmentId: c.departmentId || null, staffCategoryId: c.staffCategoryId || null,
          salary: salary.filter((s) => s.amount && s.from).map((s) => ({ amount: Number(s.amount), from: s.from })),
          costCenter: centers.filter((x) => x.id && x.from),
        },
        employee: { afpId: c.afpId, healthInstitutionId: c.healthInstitutionId, planUf: c.planUf ? Number(c.planUf) : null },
        leaves: leaves.filter((l) => l.from && l.to),
        attendance: Object.values(attendance).some((v) => v !== '') ? { absenceDays: attendance.absenceDays === '' ? null : Number(attendance.absenceDays), lateMinutes: attendance.lateMinutes === '' ? null : Number(attendance.lateMinutes), overtimeHours: attendance.overtimeHours === '' ? null : Number(attendance.overtimeHours), workedDays: attendance.workedDays === '' ? null : Number(attendance.workedDays) } : null,
        formulaIds,
        inputs: inputs.filter((x) => x.conceptId && x.date).map((x) => ({ conceptId: x.conceptId, date: x.date, amount: x.amount === '' ? null : Number(x.amount), quantity: x.quantity === '' ? null : Number(x.quantity), unitAmount: x.unitAmount === '' ? null : Number(x.unitAmount) })),
      }));
    } catch (e) { setError(e instanceof ApiError ? e.message : 'No se pudo simular'); }
    setBusy(false);
  }
  const ccNames = Object.fromEntries((refs.CostCenter ?? []).map((o) => [o.id, o.label]));
  const t = result?.totals;
  return (
    <div>
      <h1>Simulador de cálculo</h1>
      <p className="hint">Antecedentes ficticios: no se leen ni escriben datos de colaboradores y no se crea ninguna liquidación. Se aplican los conceptos, fórmulas, grupos objetivo y acumuladores vigentes en GPR y los parámetros legales aprobados del período.</p>
      {error && <p className="error">{error}</p>}
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Contrato y período</h3>
        <div className="form-grid">
          <label>Período<input type="month" value={c.period} onChange={(e) => setC({ ...c, period: e.target.value })} /></label>
          {sel('LegalEntity', 'Empleador', 'legalEntityId')}{sel('LaborRegime', 'Régimen laboral', 'laborRegimeId')}{sel('ContractType', 'Tipo de contrato', 'contractTypeId')}
          <label>Inicio del contrato<input type="date" value={c.startDate} onChange={(e) => setC({ ...c, startDate: e.target.value })} /></label>
          <label>Ingreso en el período (opcional)<input type="date" value={c.from} onChange={(e) => setC({ ...c, from: e.target.value })} /></label>
          <label>Término en el período (opcional)<input type="date" value={c.to} onChange={(e) => setC({ ...c, to: e.target.value })} /></label>
          <label>Jornada semanal<input type="number" value={c.weeklyHours} onChange={(e) => setC({ ...c, weeklyHours: e.target.value })} /></label>
          <label>Gratificación<select value={c.gratificationMode} onChange={(e) => setC({ ...c, gratificationMode: e.target.value })}><option value="">Sin modalidad</option><option value="ART_50">Art. 50 (mensual)</option><option value="ART_47">Art. 47 (anual)</option></select></label>
          {sel('StaffCategory', 'Estamento', 'staffCategoryId', true)}{sel('Department', 'Unidad (área)', 'departmentId', true)}{sel('Position', 'Posición', 'positionId', true)}
          {sel('AfpEntity', 'AFP', 'afpId')}{sel('HealthInstitution', 'Salud', 'healthInstitutionId')}
          <label>Plan Isapre (UF)<input type="number" step="any" value={c.planUf} onChange={(e) => setC({ ...c, planUf: e.target.value })} /></label>
        </div>
        <h4>Sueldo base (tramos con fecha)</h4>
        {salary.map((s, i) => (
          <div key={i} className="form-grid"><label>Monto<input type="number" value={s.amount} onChange={(e) => setSalary(salary.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} /></label>
            <label>Vigente desde<input type="date" value={s.from} onChange={(e) => setSalary(salary.map((x, j) => (j === i ? { ...x, from: e.target.value } : x)))} /></label>
            <div className="form-actions">{salary.length > 1 && <button type="button" className="secondary" onClick={() => setSalary(salary.filter((_, j) => j !== i))}>Quitar</button>}</div></div>
        ))}
        <button type="button" onClick={() => setSalary([...salary, { amount: '', from: '' }])}>Agregar cambio de sueldo</button>
        <h4>Centro de costo (tramos con fecha)</h4>
        {centers.map((s, i) => (
          <div key={i} className="form-grid"><label>Centro de costo<select value={s.id} onChange={(e) => setCenters(centers.map((x, j) => (j === i ? { ...x, id: e.target.value } : x)))}><option value="">Seleccionar…</option>{(refs.CostCenter ?? []).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
            <label>Vigente desde<input type="date" value={s.from} onChange={(e) => setCenters(centers.map((x, j) => (j === i ? { ...x, from: e.target.value } : x)))} /></label>
            <div className="form-actions"><button type="button" className="secondary" onClick={() => setCenters(centers.filter((_, j) => j !== i))}>Quitar</button></div></div>
        ))}
        <button type="button" onClick={() => setCenters([...centers, { id: '', from: '' }])}>Agregar centro de costo</button>
        <h4>Licencias médicas</h4>
        {leaves.map((s, i) => (
          <div key={i} className="form-grid"><label>Desde<input type="date" value={s.from} onChange={(e) => setLeaves(leaves.map((x, j) => (j === i ? { ...x, from: e.target.value } : x)))} /></label>
            <label>Hasta<input type="date" value={s.to} onChange={(e) => setLeaves(leaves.map((x, j) => (j === i ? { ...x, to: e.target.value } : x)))} /></label>
            <div className="form-actions"><button type="button" className="secondary" onClick={() => setLeaves(leaves.filter((_, j) => j !== i))}>Quitar</button></div></div>
        ))}
        <button type="button" onClick={() => setLeaves([...leaves, { from: '', to: '' }])}>Agregar licencia</button>
        <h4>Asistencia del período (opcional)</h4>
        <p className="hint">Necesaria para conceptos condicionados a la asistencia (p. ej. el modelo F03): sin declaración, la condición no es verificable y la simulación queda bloqueada.</p>
        <div className="form-grid">
          <label>Días de ausencia<input type="number" min={0} value={attendance.absenceDays} onChange={(e) => setAttendance({ ...attendance, absenceDays: e.target.value })} /></label>
          <label>Minutos de atraso<input type="number" min={0} value={attendance.lateMinutes} onChange={(e) => setAttendance({ ...attendance, lateMinutes: e.target.value })} /></label>
          <label title="Art. 32: 50 % de recargo sobre el sueldo convenido (o el ingreso mínimo, si es menor)">Horas extraordinarias<input type="number" min={0} step="any" value={attendance.overtimeHours} onChange={(e) => setAttendance({ ...attendance, overtimeHours: e.target.value })} /></label>
          <label title="Divisor de la semana corrida (art. 45): obligatorio si hay conceptos que integran su base">Días efectivamente trabajados<input type="number" min={0} value={attendance.workedDays} onChange={(e) => setAttendance({ ...attendance, workedDays: e.target.value })} /></label>
        </div>
        <p className="hint">Horas extraordinarias y semana corrida tienen regla legal propia (no se configuran como fórmula): la semana corrida = variable que integra su base ÷ días trabajados × domingos y festivos del mes.</p>
        <h4>Versiones no activas a incluir (borrador, prueba o modelos de la biblioteca)</h4>
        <p className="hint">Se calculan solo en esta simulación, sin activarlas. Para un concepto «por ocurrencia» agregue abajo su novedad (cantidad, monto o valor unitario).</p>
        <div className="form-grid">
          {draftFormulas.map((x) => (
            <label key={x.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <input type="checkbox" checked={formulaIds.includes(x.id)} onChange={(e) => setFormulaIds(e.target.checked ? [...formulaIds, x.id] : formulaIds.filter((id) => id !== x.id))} />
              <span>{x.concept.code} v{x.version}{x.concept.isLibraryModel ? ' (modelo)' : ''}<div className="hint">{x.formulaExpression}</div></span>
            </label>
          ))}
          {!draftFormulas.length && <p className="hint">No hay versiones no activas.</p>}
        </div>
        <h4>Novedades (haberes y descuentos informados)</h4>
        {inputs.map((s, i) => (
          <div key={i} className="form-grid">
            <label>Concepto<select value={s.conceptId} onChange={(e) => setInputs(inputs.map((x, j) => (j === i ? { ...x, conceptId: e.target.value } : x)))}><option value="">Seleccionar…</option>{concepts.map((o) => <option key={o.id} value={o.id}>{o.code} — {o.name}</option>)}</select></label>
            <label>Monto<input type="number" value={s.amount} onChange={(e) => setInputs(inputs.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} /></label>
            <label>Cantidad<input type="number" value={s.quantity} onChange={(e) => setInputs(inputs.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))} /></label>
            <label>Valor unitario<input type="number" value={s.unitAmount} onChange={(e) => setInputs(inputs.map((x, j) => (j === i ? { ...x, unitAmount: e.target.value } : x)))} /></label>
            <label>Fecha<input type="date" value={s.date} onChange={(e) => setInputs(inputs.map((x, j) => (j === i ? { ...x, date: e.target.value } : x)))} /></label>
            <div className="form-actions"><button type="button" className="secondary" onClick={() => setInputs(inputs.filter((_, j) => j !== i))}>Quitar</button></div>
          </div>
        ))}
        <button type="button" onClick={() => setInputs([...inputs, { conceptId: '', amount: '', quantity: '', unitAmount: '', date: '' }])}>Agregar novedad</button>
        <div className="form-actions"><button type="button" onClick={simulate} disabled={busy}>{busy ? 'Calculando…' : 'Ejecutar simulación'}</button></div>
      </div>
      {result && result.kind !== 'CALCULATED' && <p className="error">{result.kind}: {result.message}</p>}
      {result?.kind === 'CALCULATED' && t && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Resultado (simulación, no es una liquidación)</h2>
          <div className="form-grid">
            <div><strong>Total haberes</strong><div>{money(t.totalEarnings)}</div></div>
            <div><strong>Descuentos legales</strong><div>{money(t.totalLegalDeductions)}</div></div>
            <div><strong>Otros descuentos</strong><div>{money(t.totalOtherDeductions)}</div></div>
            <div><strong>Líquido</strong><div style={{ fontSize: 20 }}>{money(t.netAmount)}</div></div>
            <div><strong>Aportes del empleador</strong><div>{money(result.employerCost)}</div></div>
          </div>
          <table className="table nested">
            <thead><tr><th>Concepto</th><th>Tipo</th><th>Algoritmo</th><th>Monto</th><th>Fórmula</th></tr></thead>
            <tbody>{(result.lines ?? []).filter((l) => !l.informative).map((l, i) => (
              <tr key={i}><td>{l.conceptCode}<div className="hint">{l.conceptName}</div></td><td>{l.employerCost ? 'Aporte empleador' : l.pensionable ? 'Haber imponible' : ''}{!l.employerCost && 'incomeTaxable' in l ? <div className="hint">{(l as SimLine & { incomeTaxable?: boolean }).incomeTaxable ? 'tributable' : 'no tributable'}</div> : null}</td><td>{l.algorithm}</td><td>{money(l.amount)}</td><td className="hint">{l.formula}</td></tr>
            ))}</tbody>
          </table>
          <h3>Acumuladores</h3>
          <table className="table nested"><thead><tr><th>Acumulador</th><th>Tipo</th><th>Valor</th></tr></thead>
            <tbody>{(result.accumulators ?? []).map((a) => <tr key={a.code}><td>{a.code}</td><td>{a.kind}</td><td>{money(a.value)}</td></tr>)}</tbody></table>
          <h3>Trazabilidad</h3>
          <TraceView trace={result.trace as never} costCenters={ccNames} refs={refs} />
        </div>
      )}
    </div>
  );
}
