import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import { SearchSelect } from '../components/SearchSelect';

const msg = (e: unknown) => (e instanceof ApiError ? e.message : 'No se pudo completar la operación');
const clp = (n: string | number | null | undefined) => (n === null || n === undefined ? '—' : `$${Math.round(Number(n)).toLocaleString('es-CL')}`);
const toB64 = (file: File) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = no; r.readAsDataURL(file); });
interface Named { id: string; name: string }
interface Period { id: string; code: string }
interface Concept { id: string; code: string; name: string; type: string; treatmentValidatedAt: string | null }
const useCatalogs = () => {
  const [c, setC] = useState({ entities: [] as Named[], periods: [] as Period[], concepts: [] as Concept[], regimes: [] as Named[], centers: [] as Array<Named & { code: string }>, staff: [] as Named[], departments: [] as Named[], cargos: [] as Named[], groups: [] as Array<Named & { versions?: Array<{ id: string; status: string }> }>, establishments: [] as Named[], employees: [] as Array<{ id: string; firstName: string; lastName: string }> });
  useEffect(() => { const g = <T,>(p: string) => api.get<T[]>(p).catch(() => [] as T[]); void Promise.all([g<Named>('/legal-entities'), g<Period>('/payroll-periods'), g<Concept>('/payroll-concepts'), g<Named>('/labor-regimes'), g<Named & { code: string }>('/cost-centers'), g<Named>('/staff-categories'), g<Named>('/departments'), g<Named>('/cargos'), g<Named>('/target-groups'), g<Named>('/position-catalogs/WORKPLACE'), g<{ id: string; firstName: string; lastName: string }>('/employees')]).then(([entities, periods, concepts, regimes, centers, staff, departments, cargos, groups, establishments, employees]) => setC({ entities, periods, concepts, regimes, centers, staff, departments, cargos, groups, establishments, employees })); }, []);
  return c;
};

interface Line { id: string; employeeId: string; name: string; rut: string | null; amount: string | null; included: boolean; exclusionReason: string | null }
interface Sim { tratamiento: Record<string, boolean>; filas: Array<Record<string, string>>; totales: Record<string, string | number> }
interface Mass { id: string; number: number; status: string; mode: string; value: string | null; reason: string; concept: { code: string; name: string } | null; simulation: Sim | null; simulatedAt: string | null; processes: Array<{ id: string; status: string; correctionNumber: number | null }>; lines: Line[] }

export function PayrollMassPage() { const { id } = useParams<{ id: string }>(); return id ? <MassDetail id={id} /> : <MassList />; }

function MassList() {
  const cat = useCatalogs();
  const [rows, setRows] = useState<Array<{ id: string; number: number; status: string; mode: string; reason: string; included: number; excluded: number }>>([]);
  const [f, setF] = useState({ legalEntityId: '', payrollPeriodId: '', conceptId: '', mode: 'FIJO', value: '', baseConceptCode: 'SUELDO_BASE', reason: '' });
  const [crit, setCrit] = useState({ laborRegimeIds: '', establishmentIds: '', costCenterIds: '', staffCategoryIds: '', departmentIds: '', cargoIds: '', targetGroupVersionId: '' });
  const [selected, setSelected] = useState<string[]>([]);
  const [imp, setImp] = useState<{ rows: Array<{ row: number; rut: string | null; amount: string | null; error: string | null }>; valid: number; invalid: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.get<typeof rows>('/payroll-mass').then(setRows).catch((e) => setError(msg(e))); }, []);
  const upload = async (file: File) => { setError(null); try { setImp(await api.post('/payroll-mass/prevalidate', { base64: await toB64(file), fileName: file.name })); } catch (e) { setError(msg(e)); } };
  const create = async () => {
    setError(null);
    const criteria = { ...Object.fromEntries(Object.entries(crit).filter(([, v]) => v).map(([k, v]) => [k, k === 'targetGroupVersionId' ? v : [v]])), ...(selected.length ? { employeeIds: selected } : {}) };
    try { const m = await api.post<Mass>('/payroll-mass', { ...f, value: f.mode === 'DIFERENCIADO' ? undefined : f.value, baseConceptCode: f.mode === 'PORCENTAJE' ? f.baseConceptCode : undefined, criteria, rows: f.mode === 'DIFERENCIADO' ? imp?.rows.filter((r) => !r.error).map((r) => ({ rut: r.rut, amount: r.amount, row: r.row })) : undefined }); window.location.assign(`/payroll-mass/${m.id}`); } catch (e) { setError(msg(e)); }
  };
  const pick = (k: keyof typeof crit, label: string, items: Named[]) => <label>{label}<SearchSelect value={crit[k]} onChange={(e) => setCrit({ ...crit, [k]: e.target.value })}><option value="">Todos</option>{items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</SearchSelect></label>;
  return (
    <div>
      <div className="page-header"><h1>Correcciones masivas</h1></div>
      <p className="hint">Incorpora un concepto a una nómina ya cerrada. Solo admite conceptos con tratamiento previsional y tributario validado. Primero se simula; al confirmar se crea una nómina de corrección por régimen, con sus aprobaciones habituales.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="card form-grid">
        <label>Empresa<select value={f.legalEntityId} onChange={(e) => setF({ ...f, legalEntityId: e.target.value })}><option value="">Seleccione</option>{cat.entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label>Período<select value={f.payrollPeriodId} onChange={(e) => setF({ ...f, payrollPeriodId: e.target.value })}><option value="">Seleccione</option>{cat.periods.map((x) => <option key={x.id} value={x.id}>{x.code}</option>)}</select></label>
        <label>Concepto<select value={f.conceptId} onChange={(e) => setF({ ...f, conceptId: e.target.value })}><option value="">Seleccione</option>{cat.concepts.filter((c) => c.treatmentValidatedAt).map((x) => <option key={x.id} value={x.id}>{x.code} · {x.name}</option>)}</select></label>
        <label>Cálculo<select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}><option value="FIJO">Monto fijo</option><option value="PORCENTAJE">Porcentaje</option><option value="DIFERENCIADO">Diferenciado (Excel)</option></select></label>
        {f.mode !== 'DIFERENCIADO' && <label>{f.mode === 'FIJO' ? 'Monto' : 'Porcentaje'}<input value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} /></label>}
        {f.mode === 'PORCENTAJE' && <label>Concepto base<input value={f.baseConceptCode} onChange={(e) => setF({ ...f, baseConceptCode: e.target.value })} /></label>}
        {f.mode === 'DIFERENCIADO' && <label>Planilla (.xlsx o .csv, columnas RUT y MONTO)<input type="file" accept=".xlsx,.csv" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} /></label>}
        {pick('laborRegimeIds', 'Régimen', cat.regimes)}{pick('establishmentIds', 'Establecimiento', cat.establishments)}{pick('departmentIds', 'Área', cat.departments)}{pick('costCenterIds', 'Centro de costo', cat.centers)}{pick('cargoIds', 'Cargo', cat.cargos)}{pick('staffCategoryIds', 'Estamento', cat.staff)}
        <label>Grupo definido<select value={crit.targetGroupVersionId} onChange={(e) => setCrit({ ...crit, targetGroupVersionId: e.target.value })}><option value="">Todos</option>{cat.groups.flatMap((g) => (g.versions ?? []).filter((v) => v.status === 'ACTIVE').map((v) => <option key={v.id} value={v.id}>{g.name}</option>))}</select></label>
        <label>Colaboradores seleccionados<SearchSelect multiple value={selected} onChange={(e) => setSelected([...e.target.selectedOptions].map((o) => o.value))}>{cat.employees.map((x) => <option key={x.id} value={x.id}>{x.firstName} {x.lastName}</option>)}</SearchSelect></label>
        <label>Motivo<textarea value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>
        <div className="form-actions"><button disabled={!f.legalEntityId || !f.payrollPeriodId || !f.conceptId || f.reason.length < 10} onClick={create}>Crear y evaluar</button></div>
      </div>
      {imp && <div className="card"><p>{imp.valid} filas válidas · {imp.invalid} con error</p><ul>{imp.rows.filter((r) => r.error).map((r) => <li key={r.row}>Fila {r.row}: {r.error}</li>)}</ul></div>}
      <table className="table"><thead><tr><th>N°</th><th>Motivo</th><th>Cálculo</th><th>Incluidos</th><th>Excluidos</th><th>Estado</th><th></th></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td>{r.number}</td><td>{r.reason}</td><td>{r.mode}</td><td>{r.included}</td><td>{r.excluded}</td><td>{r.status}</td><td><Link to={`/payroll-mass/${r.id}`}>Abrir</Link></td></tr>)}{!rows.length && <tr><td colSpan={7} className="empty">Sin correcciones masivas.</td></tr>}</tbody></table>
    </div>
  );
}

function MassDetail({ id }: { id: string }) {
  const [m, setM] = useState<Mass | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => { api.get<Mass>(`/payroll-mass/${id}`).then(setM).catch((e) => setError(msg(e))); }, [id]);
  useEffect(load, [load]);
  const act = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); load(); } catch (e) { setError(msg(e)); } };
  if (!m) return <p>{error ?? 'Cargando…'}</p>;
  const t = m.simulation?.totales, sim = new Map((m.simulation?.filas ?? []).map((f) => [f.employeeId, f]));
  return (
    <div>
      <div className="page-header"><h1>Corrección masiva N° {m.number}</h1><Link to="/payroll-mass">Volver</Link></div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="card"><p><strong>{m.status}</strong> · {m.concept?.name} · {m.mode}{m.value ? ` ${m.value}` : ''}</p><p className="hint">{m.reason}</p>
        <div className="row-actions">{['BORRADOR', 'SIMULADA'].includes(m.status) && <button onClick={() => act(() => api.post(`/payroll-mass/${id}/simulate`))}>Simular</button>}{m.status === 'SIMULADA' && <button onClick={() => window.confirm('Se crearán las nóminas de corrección. ¿Confirmar?') && act(() => api.post(`/payroll-mass/${id}/confirm`))}>Confirmar</button>}{['BORRADOR', 'SIMULADA'].includes(m.status) && <button className="secondary" onClick={() => { const reason = window.prompt('Motivo de la anulación'); if (reason) act(() => api.post(`/payroll-mass/${id}/cancel`, { reason })); }}>Anular</button>}</div>
        {m.processes.map((p) => <p key={p.id}><Link to={`/payroll-corrections/${p.id}`}>Corrección N° {p.correctionNumber} ({p.status})</Link></p>)}
      </div>
      {t && <div className="card"><h3>Impacto simulado</h3><p>{t.incluidos} incluidos · {t.excluidos} excluidos · monto {clp(t.monto)} · imponible {clp(t.imponible)} · tributable {clp(t.tributable)} · impuesto {clp(t.impuesto)} · líquido {clp(t.liquido)}</p></div>}
      <table className="table"><thead><tr><th>Colaborador</th><th>RUN</th><th>Monto</th><th>Imponible</th><th>Tributable</th><th>Impuesto</th><th>Líquido</th><th>Situación</th></tr></thead><tbody>{m.lines.map((l) => { const s = sim.get(l.employeeId); return <tr key={l.id}><td>{l.name}</td><td>{l.rut}</td><td>{clp(l.amount)}</td><td>{clp(s?.imponible)}</td><td>{clp(s?.tributable)}</td><td>{clp(s?.impuesto)}</td><td>{clp(s?.liquido)}</td><td>{l.included ? 'Incluido' : l.exclusionReason}</td></tr>; })}</tbody></table>
    </div>
  );
}

// ── Pagos extraordinarios ─────────────────────────────────────────────────
interface Ben { id: string; name: string; rut: string | null; devengado: string; anticipado: string; enProceso: string; liquidoDefinitivo: string | null; saldoPendiente: string; imputed: boolean; transferStatus: string | null }
interface Extra { id: string; number: number; status: string; description: string; legalBasis: string; accrualDate: string; concepts: Array<{ id: string; name: string }>; beneficiaries: Ben[]; approvals: Array<{ id: string; level: number; decision: string; userEmail: string }>; can: { submit: boolean; decide: boolean; decideReasons: string[]; impute: boolean; cancel: boolean } }

export function ExtraPaymentsPage() { const { id } = useParams<{ id: string }>(); return id ? <ExtraDetail id={id} /> : <ExtraList />; }

function ExtraList() {
  const cat = useCatalogs();
  const [rows, setRows] = useState<Array<{ id: string; number: number; status: string; description: string; count: number; accrued: string; advance: string }>>([]);
  const [employees, setEmployees] = useState<Array<{ id: string; firstName: string; lastName: string; rut: string | null }>>([]);
  const [f, setF] = useState({ legalEntityId: '', conceptId: '', advanceConceptId: '', accrualDate: '', imputationPeriodId: '', description: '', legalBasis: '' });
  const [lines, setLines] = useState([{ employeeId: '', accruedAmount: '', advanceAmount: '0' }]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.get<typeof rows>('/extra-payments').then(setRows).catch((e) => setError(msg(e))); api.get<typeof employees>('/employees').then(setEmployees).catch(() => setEmployees([])); }, []);
  const create = async () => { setError(null); try { const p = await api.post<Extra>('/extra-payments', { ...f, advanceConceptId: f.advanceConceptId || undefined, beneficiaries: lines }); window.location.assign(`/extra-payments/${p.id}`); } catch (e) { setError(msg(e)); } };
  return (
    <div>
      <div className="page-header"><h1>Pagos extraordinarios y anticipos</h1></div>
      <p className="hint">Paga aguinaldos, bonos u otros beneficios fuera del ciclo, cuando legal y contractualmente proceda. El haber y su descuento de anticipo se eligen explícitamente y deben tener su tratamiento validado.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="card form-grid">
        <label>Empresa<select value={f.legalEntityId} onChange={(e) => setF({ ...f, legalEntityId: e.target.value })}><option value="">Seleccione</option>{cat.entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label>Haber devengado<select value={f.conceptId} onChange={(e) => setF({ ...f, conceptId: e.target.value })}><option value="">Seleccione</option>{cat.concepts.filter((c) => c.type === 'EARNING' && c.treatmentValidatedAt).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label>Descuento de anticipo<select value={f.advanceConceptId} onChange={(e) => setF({ ...f, advanceConceptId: e.target.value })}><option value="">Sin anticipo</option>{cat.concepts.filter((c) => c.type === 'DEDUCTION' && c.treatmentValidatedAt).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label>Fecha de devengo<input type="date" value={f.accrualDate} onChange={(e) => setF({ ...f, accrualDate: e.target.value })} /></label>
        <label>Período de imputación<select value={f.imputationPeriodId} onChange={(e) => setF({ ...f, imputationPeriodId: e.target.value })}><option value="">Seleccione</option>{cat.periods.map((x) => <option key={x.id} value={x.id}>{x.code}</option>)}</select></label>
        <label>Descripción<input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
        <label>Base legal o contractual<input value={f.legalBasis} onChange={(e) => setF({ ...f, legalBasis: e.target.value })} /></label>
      </div>
      <div className="card"><table className="table compact"><thead><tr><th>Beneficiario</th><th>Devengado</th><th>Anticipo</th><th></th></tr></thead><tbody>{lines.map((l, i) => <tr key={i}><td><select aria-label="Beneficiario" value={l.employeeId} onChange={(e) => setLines(lines.map((x, n) => (n === i ? { ...x, employeeId: e.target.value } : x)))}><option value="">Seleccione</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}</option>)}</select></td><td><input aria-label="Devengado" value={l.accruedAmount} onChange={(e) => setLines(lines.map((x, n) => (n === i ? { ...x, accruedAmount: e.target.value } : x)))} /></td><td><input aria-label="Anticipo" value={l.advanceAmount} onChange={(e) => setLines(lines.map((x, n) => (n === i ? { ...x, advanceAmount: e.target.value } : x)))} /></td><td><button className="secondary" onClick={() => setLines(lines.filter((_x, n) => n !== i))}>Quitar</button></td></tr>)}</tbody></table>
        <div className="row-actions"><button className="secondary" onClick={() => setLines([...lines, { employeeId: '', accruedAmount: '', advanceAmount: '0' }])}>Agregar</button><button disabled={!f.legalEntityId || !f.conceptId || !f.accrualDate || !f.imputationPeriodId || f.legalBasis.length < 5} onClick={create}>Crear</button></div></div>
      <table className="table"><thead><tr><th>N°</th><th>Descripción</th><th>Beneficiarios</th><th>Devengado</th><th>Anticipo</th><th>Estado</th><th></th></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td>{r.number}</td><td>{r.description}</td><td>{r.count}</td><td>{clp(r.accrued)}</td><td>{clp(r.advance)}</td><td>{r.status}</td><td><Link to={`/extra-payments/${r.id}`}>Abrir</Link></td></tr>)}{!rows.length && <tr><td colSpan={7} className="empty">Sin pagos extraordinarios.</td></tr>}</tbody></table>
    </div>
  );
}

function ExtraDetail({ id }: { id: string }) {
  const [p, setP] = useState<Extra | null>(null);
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => { api.get<Extra>(`/extra-payments/${id}`).then(setP).catch((e) => setError(msg(e))); }, [id]);
  useEffect(load, [load]);
  const act = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); load(); } catch (e) { setError(msg(e)); } };
  if (!p) return <p>{error ?? 'Cargando…'}</p>;
  return (
    <div>
      <div className="page-header"><h1>Pago extraordinario N° {p.number}</h1><Link to="/extra-payments">Volver</Link></div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="card"><p><strong>{p.status}</strong> · {p.description} · devengo {p.accrualDate.slice(0, 10)}</p><p className="hint">{p.legalBasis} · {p.concepts.map((c) => c.name).join(' / ')}</p>
        <div className="row-actions">{p.can.submit && <button onClick={() => act(() => api.post(`/extra-payments/${id}/submit`))}>Enviar a aprobación</button>}{p.status === 'APROBADO' && <Link to="/bank-payments">Generar lote bancario</Link>}{p.can.impute && <button onClick={() => window.confirm('Se reflejará el devengo y el anticipo en la nómina del período. ¿Confirmar?') && act(() => api.post(`/extra-payments/${id}/impute`))}>Imputar en nómina</button>}{p.can.cancel && <button className="secondary" onClick={() => { const reason = window.prompt('Motivo de la anulación'); if (reason) act(() => api.post(`/extra-payments/${id}/cancel`, { reason })); }}>Anular</button>}</div></div>
      {['PENDIENTE_N1', 'PENDIENTE_N2'].includes(p.status) && <div className="card"><h3>Aprobación nivel {p.status.slice(-1)}</h3>{p.can.decide ? <><label>Comentario<textarea value={comment} onChange={(e) => setComment(e.target.value)} /></label><div className="row-actions"><button onClick={() => act(() => api.post(`/extra-payments/${id}/decision`, { decision: 'APROBAR', comment }))}>Aprobar</button><button className="secondary" onClick={() => act(() => api.post(`/extra-payments/${id}/decision`, { decision: 'RECHAZAR', comment }))}>Rechazar</button></div></> : <p className="hint">No puede decidir: {p.can.decideReasons.join('; ')}</p>}</div>}
      <table className="table"><thead><tr><th>Beneficiario</th><th>Devengado</th><th>Anticipado</th><th>En proceso</th><th>Saldo pendiente</th><th>Líquido definitivo</th><th>Pago</th><th>Imputado</th></tr></thead><tbody>{p.beneficiaries.map((b) => <tr key={b.id}><td>{b.name}</td><td>{clp(b.devengado)}</td><td>{clp(b.anticipado)}</td><td>{clp(b.enProceso)}</td><td>{clp(b.saldoPendiente)}</td><td>{clp(b.liquidoDefinitivo)}</td><td>{b.transferStatus ?? '—'}</td><td>{b.imputed ? 'Sí' : 'No'}</td></tr>)}</tbody></table>
      <div className="card"><h3>Aprobaciones</h3><ul>{p.approvals.map((a) => <li key={a.id}>Nivel {a.level}: {a.decision} por {a.userEmail}</li>)}{!p.approvals.length && <li>Sin decisiones.</li>}</ul></div>
    </div>
  );
}
