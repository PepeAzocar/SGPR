import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { clp, currentPeriod, downloadFile, errText, qs } from './familyAllowanceShared';

interface Opt { id: string; name: string }
interface Rec { employeeId: string; run: string | null; name: string; official: number | null; informed: boolean; entityPaid: number; gpr: number | null; gprStatus: string; gprTramo: string | null; officialCharges: number; gprCharges: number | null; approved: number; paid: number; inPayroll: number; pending: number; diffOfficialGpr: number | null; diffOfficialApproved: number; diffApprovedPaid: number; mode: string | null }
interface Case { id: string; employeeId: string; period: string; kind: string; officialAmount: string; gprAmount: string | null; approvedAmount: string; paidAmount: string; difference: string; probableCause: string; responsible: string | null; status: string; resolution: string | null; closedAt: string | null }
interface Passive { employeeId: string; run: string | null; name: string; mode: string; informativeOnly: boolean; tramoPeriod: string | null; incomeSemester: string[]; tramoSource: string | null; status: string; tramo: string | null; income: number | null; charges: { simple: number; double: number; maternal: number }; amount: number | null; reasons: string[] }
interface SourceAlert { code: string; message: string; employees?: Array<string | null> }
interface SourceStatus { legalEntityId: string; legalEntity: string; period: string; mode: 'CCAF' | 'IPS_DIRECTO' | 'SIN_CONFIGURAR'; configuration: { status: string; ccaf: string | null; effectiveFrom: string | null; effectiveTo: string | null } | null; paymentSource: string; employees: number; withCharges: number; ccafBatches: number; alerts: SourceAlert[] }
const MODE: Record<string, string> = { CCAF: 'CCAF', IPS_DIRECTO: 'IPS (determinación GPR)', SIN_CONFIGURAR: 'Sin configurar' };
interface Econ { period: string; informed: number; approved: number; monthly: number; retroactive: number; entityPaid: number; paid: number; inPayroll: number; pending: number; regularizations: number; openCases: number; openDifferences: number; compensated: number; toRecover: number }

const REPORTS: Record<string, string> = {
  'grupo-familiar': 'Grupo familiar por colaborador', cargas: 'Cargas reconocidas / no reconocidas, vigentes / extinguidas, con / sin derecho', historico: 'Histórico de beneficios por trabajador',
  retroactivos: 'Pagos retroactivos (con y sin desglose)', importaciones: 'Importaciones por lote', 'observados-rechazados': 'Registros observados y rechazados', diferencias: 'Diferencias entre Caja y GPR', casos: 'Casos pendientes de resolución',
  pagos: 'Asignaciones pagadas y pendientes', conciliacion: 'Conciliación de pagos', compensaciones: 'Conciliación de pagos y compensaciones (empleador)',
};
const KIND: Record<string, string> = { OFICIAL_VS_GPR: 'Entidad vs. GPR', INFORMADO_VS_APROBADO: 'Informado vs. aprobado', APROBADO_VS_PAGADO: 'Aprobado vs. pagado', NO_INFORMADO: 'No informado por la entidad', RETRO_SIN_DESGLOSE: 'Retroactivo sin desglose', DIFERENCIA_RETROACTIVA: 'Diferencia retroactiva (original + ajuste)', NOMINA_CCAF_FALTANTE: 'Nómina CCAF faltante', FUENTE_SIN_CONFIGURAR: 'Fuente de pago sin configurar' };
const GPR_STATUS: Record<string, string> = { DETERMINADO: 'Determinado', ESTIMADO: 'Estimado', NO_DETERMINABLE: 'No determinable', SIN_CARGAS_RECONOCIDAS: 'Sin cargas reconocidas', SIN_CONTRATO_EN_PERIODO: 'Sin contrato en el período' };

/**
 * Asignación Familiar → Conciliación y Control (ASF-01): conciliación oficial / GPR / aprobado /
 * pagado, casos de revisión, cálculo pasivo (informativo en CCAF), control del empleador y reportes.
 */
export function FamilyAllowanceControlPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';
  const [tab, setTab] = useState<'rec' | 'cases' | 'passive' | 'econ' | 'reports'>('rec');
  const [flt, setFlt] = useState({ period: currentPeriod(), from: currentPeriod(), to: currentPeriod(), legalEntityId: '', staffCategoryId: '', costCenterId: '', departmentId: '' });
  const [opts, setOpts] = useState<{ le: Opt[]; sc: Opt[]; cc: Opt[]; dep: Opt[] }>({ le: [], sc: [], cc: [], dep: [] });
  const [rec, setRec] = useState<Rec[]>([]);
  const [cases, setCases] = useState<Case[]>([]);
  const [passive, setPassive] = useState<Passive[]>([]);
  const [econ, setEcon] = useState<Econ[]>([]);
  const [sources, setSources] = useState<SourceStatus[]>([]);
  const [report, setReport] = useState('pagos');
  const [preview, setPreview] = useState<{ title: string; head: string[]; rows: Array<Array<string | number | null>> } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const names = new Map(rec.map((r) => [r.employeeId, `${r.name} (${r.run})`]));

  useEffect(() => {
    const g = (p: string) => api.get<Array<{ id: string; name: string }>>(p).catch(() => []);
    Promise.all([g('/legal-entities'), g('/staff-categories'), g('/cost-centers'), g('/departments')]).then(([le, sc, cc, dep]) => setOpts({ le, sc, cc, dep }));
  }, []);
  const filters = { period: flt.period, legalEntityId: flt.legalEntityId, staffCategoryId: flt.staffCategoryId, costCenterId: flt.costCenterId, departmentId: flt.departmentId };
  const run = async () => {
    try {
      if (tab === 'rec' || tab === 'passive') setSources(await api.get<SourceStatus[]>(`/family-allowance/source-status?${qs(filters)}`).catch(() => []));
      if (tab === 'rec') setRec(await api.get<Rec[]>(`/family-allowance/reconciliation?${qs(filters)}`));
      if (tab === 'cases') setCases(await api.get<Case[]>(`/family-allowance/cases?${qs({ period: flt.period })}`));
      if (tab === 'passive') setPassive(await api.get<Passive[]>(`/family-allowance/passive?${qs(filters)}`));
      if (tab === 'econ') setEcon(await api.get<Econ[]>(`/family-allowance/economic?${qs({ from: flt.from, to: flt.to, legalEntityId: flt.legalEntityId })}`));
      if (tab === 'reports') setPreview(await api.get(`/family-allowance/reports/${report}?${qs({ ...filters, from: flt.from, to: flt.to })}`));
      setMsg(null);
    } catch (e) { setMsg({ ok: false, text: errText(e, 'No se pudo consultar') }); }
  };
  useEffect(() => { run(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [tab, report]);

  const generate = async () => { try { const r = await api.post<{ created: number; updated: number }>('/family-allowance/cases/generate', { period: flt.period }); setMsg({ ok: true, text: `Casos generados: ${r.created} nuevos, ${r.updated} actualizados (los pagos oficiales no se modifican)` }); } catch (e) { setMsg({ ok: false, text: errText(e, 'No se pudieron generar') }); } };
  const updateCase = async (c: Case, change: Partial<Case>) => { try { await api.patch(`/family-allowance/cases/${c.id}`, change); await run(); } catch (e) { setMsg({ ok: false, text: errText(e, 'No se pudo actualizar') }); } };
  const direct = async () => {
    const reason = window.prompt('Determinación directa (modalidad IPS: empleador registrado «Sin afiliación» a CCAF): motivo/acto que aprueba pagar el cálculo GPR DETERMINADO del período:');
    if (!reason?.trim()) return;
    try { const r = await api.post<{ created: number; notEligible: number; conflicts?: Array<{ employeeId: string; reason: string }> }>('/family-allowance/direct-payments', { period: flt.period, reason }); setMsg({ ok: !(r.conflicts ?? []).length, text: `${r.created} pago(s) aprobados por determinación directa; ${r.notEligible} no elegibles (CCAF, sin configurar, estimados o sin derecho)${(r.conflicts ?? []).length ? `; ${r.conflicts!.length} omitidos: ${[...new Set(r.conflicts!.map((c) => c.reason))].join(' · ')}` : ''}` }); await run(); } catch (e) { setMsg({ ok: false, text: errText(e, 'No se pudo aprobar') }); }
  };
  const compensation = async () => {
    const amount = window.prompt(`Monto compensado o recuperado en ${flt.period} (pesos):`); if (!amount) return;
    const mechanism = window.prompt('Mecanismo (p. ej. compensación en planilla de la CCAF):', 'Compensación en planilla de cotizaciones'); if (!mechanism) return;
    const document = window.prompt('Documento de respaldo (opcional):') ?? undefined;
    try { await api.post('/family-allowance/compensations', { period: flt.period, amount: Number(amount.replace(/\D/g, '')), mechanism, document: document || undefined, legalEntityId: flt.legalEntityId || undefined }); await run(); } catch (e) { setMsg({ ok: false, text: errText(e, 'No se pudo registrar') }); }
  };
  const sel = (k: keyof typeof flt, label: string, list: Opt[]) => <label>{label}<select value={flt[k]} onChange={(e) => setFlt({ ...flt, [k]: e.target.value })}><option value="">Todos</option>{list.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>;

  return (
    <div>
      <div className="page-header"><h1>Asignación Familiar — Conciliación y Control</h1></div>
      <p className="hint">La fuente del pago depende de la afiliación CCAF del empleador en el período: CCAF = solo la valorización oficial importada y aprobada (el cálculo GPR es de control); IPS = determinación GPR aprobada; sin configurar = no se paga. Nunca pagan dos fuentes el mismo mes.</p>
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      <div className="tabs">
        {([['rec', 'Conciliación'], ['cases', 'Casos de revisión'], ['passive', 'Cálculo GPR (control)'], ['econ', 'Control económico del empleador'], ['reports', 'Reportes']] as const).map(([k, l]) => <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      <div className="contract-filter">
        {tab === 'econ' ? <><label>Desde<input type="month" value={flt.from} onChange={(e) => setFlt({ ...flt, from: e.target.value })} /></label><label>Hasta<input type="month" value={flt.to} onChange={(e) => setFlt({ ...flt, to: e.target.value })} /></label></>
          : <label>Período<input type="month" value={flt.period} onChange={(e) => setFlt({ ...flt, period: e.target.value })} /></label>}
        {sel('legalEntityId', 'Empleador', opts.le)}
        {tab !== 'econ' && tab !== 'cases' && <>{sel('staffCategoryId', 'Estamento', opts.sc)}{sel('costCenterId', 'Centro de costo', opts.cc)}{sel('departmentId', 'Unidad', opts.dep)}</>}
        {tab === 'reports' && <label>Reporte<select value={report} onChange={(e) => setReport(e.target.value)}>{Object.entries(REPORTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>}
        <button onClick={run}>Consultar</button>
        {tab === 'rec' && <button onClick={generate}>Generar casos de revisión</button>}
        {tab === 'passive' && isAdmin && sources.some((s) => s.mode === 'IPS_DIRECTO') && <button onClick={direct}>Aprobar determinación directa (modalidad IPS)</button>}
        {tab === 'econ' && isAdmin && <button onClick={compensation}>Registrar compensación / recuperación</button>}
        {tab === 'reports' && <button onClick={() => downloadFile(`/family-allowance/reports/${report}?${qs({ ...filters, from: flt.from, to: flt.to, format: 'xlsx' })}`, `${report}.xlsx`).catch((e) => setMsg({ ok: false, text: errText(e, 'No se pudo exportar') }))}>Exportar Excel</button>}
      </div>

      {(tab === 'rec' || tab === 'passive') && sources.length > 0 && (
        <table className="table" style={{ marginBottom: 16 }}>
          <thead><tr><th>Empleador</th><th>Modalidad {flt.period}</th><th>Fuente del pago</th><th>Cargas</th><th>Alertas</th></tr></thead>
          <tbody>
            {sources.map((s) => (
              <tr key={s.legalEntityId}>
                <td>{s.legalEntity}</td>
                <td><strong>{MODE[s.mode]}</strong><div className="hint">{s.configuration ? `${s.configuration.status === 'AFILIADA' ? s.configuration.ccaf ?? 'CCAF' : 'Sin afiliación CCAF'} · desde ${s.configuration.effectiveFrom}${s.configuration.effectiveTo ? ` hasta ${s.configuration.effectiveTo}` : ''}` : 'Registre la afiliación CCAF en Entidades legales'}</div></td>
                <td>{s.paymentSource}{s.mode === 'CCAF' && <div className="hint">{s.ccafBatches} nómina(s) importada(s)</div>}</td>
                <td>{s.withCharges} de {s.employees} colaborador(es)</td>
                <td>{s.alerts.length === 0 ? 'Sin alertas' : s.alerts.map((a) => <div key={a.code} className="alert alert-error" style={{ margin: '2px 0' }}>{a.message}{a.employees?.length ? <div className="hint">{a.employees.filter(Boolean).join(', ')}</div> : null}</div>)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {tab === 'rec' && (
        <table className="table">
          <thead><tr><th>Colaborador</th><th>Informado entidad</th><th>Cálculo GPR</th><th>Aprobado</th><th>Pagado (cerrado)</th><th>En liquidación</th><th>Pendiente</th><th>Diferencias</th></tr></thead>
          <tbody>
            {rec.length === 0 && <tr><td colSpan={8} className="empty">Sin movimientos de asignación familiar en el período.</td></tr>}
            {rec.map((r) => (
              <tr key={r.employeeId}>
                <td>{r.name}<div className="hint">{r.run} · {r.mode ?? '—'}</div></td>
                <td>{r.informed ? clp(r.official) : 'No informado'}<div className="hint">{r.informed ? `${r.officialCharges} carga(s)` : 'no se presume $0'}</div></td>
                <td>{r.gpr === null ? '—' : clp(r.gpr)}<div className="hint">{GPR_STATUS[r.gprStatus] ?? r.gprStatus}{r.gprTramo ? ` · tramo ${r.gprTramo}` : ''}{r.gprCharges !== null ? ` · ${r.gprCharges} carga(s)` : ''}</div></td>
                <td>{clp(r.approved)}{r.entityPaid ? <div className="hint">{clp(r.entityPaid)} lo paga la entidad</div> : null}</td><td>{clp(r.paid)}</td><td>{clp(r.inPayroll)}</td><td>{clp(r.pending)}</td>
                <td>{[r.diffOfficialGpr ? `Entidad − GPR ${clp(r.diffOfficialGpr)}` : null, r.diffOfficialApproved ? `Informado − aprobado ${clp(r.diffOfficialApproved)}` : null, r.diffApprovedPaid ? `Aprobado − pagado ${clp(r.diffApprovedPaid)}` : null].filter(Boolean).map((t) => <div key={t!} className="hint">{t}</div>)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {tab === 'cases' && (
        <table className="table">
          <thead><tr><th>Colaborador / período</th><th>Tipo</th><th>Informado / GPR / aprobado / pagado</th><th>Diferencia</th><th>Causa probable</th><th>Responsable</th><th>Estado</th><th>Resolución</th></tr></thead>
          <tbody>
            {cases.length === 0 && <tr><td colSpan={8} className="empty">Sin casos. Genérelos desde la pestaña Conciliación.</td></tr>}
            {cases.map((c) => (
              <tr key={c.id}>
                <td>{names.get(c.employeeId) ?? c.employeeId}<div className="hint">{c.period}</div></td>
                <td>{KIND[c.kind] ?? c.kind}</td>
                <td className="hint">{clp(c.officialAmount)} / {c.gprAmount === null ? '—' : clp(c.gprAmount)} / {clp(c.approvedAmount)} / {clp(c.paidAmount)}</td>
                <td>{clp(c.difference)}</td><td className="hint">{c.probableCause}</td>
                <td><button onClick={() => { const r = window.prompt('Responsable de la revisión:', c.responsible ?? user?.email ?? ''); if (r) updateCase(c, { responsible: r }); }}>{c.responsible ?? 'Asignar'}</button></td>
                <td><select value={c.status} onChange={(e) => { const status = e.target.value; const resolution = status === 'RESUELTO' || status === 'CERRADO' ? window.prompt('Resolución del caso:') ?? undefined : undefined; if ((status === 'RESUELTO' || status === 'CERRADO') && !resolution && !c.resolution) return; updateCase(c, { status, ...(resolution ? { resolution } : {}) }); }}>{['ABIERTO', 'EN_REVISION', 'RESUELTO', 'CERRADO'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select>{c.closedAt && <div className="hint">{c.closedAt.slice(0, 10)}</div>}</td>
                <td className="hint" style={{ whiteSpace: 'pre-line' }}>{c.resolution ?? '—'}<div><button onClick={() => { const r = window.prompt('Agregar antecedente o nota de gestión:'); if (r) updateCase(c, { resolution: r }); }}>Agregar nota</button></div></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {tab === 'passive' && (
        <table className="table">
          <thead><tr><th>Colaborador</th><th>Modalidad</th><th>Cargas reconocidas</th><th>Ingreso promedio</th><th>Tramo</th><th>Monto GPR</th><th>Estado</th></tr></thead>
          <tbody>
            {passive.length === 0 && <tr><td colSpan={7} className="empty">Sin colaboradores con contrato en el período.</td></tr>}
            {passive.map((p) => (
              <tr key={p.employeeId}>
                <td>{p.name}<div className="hint">{p.run}</div></td>
                <td>{p.mode === 'CCAF' ? 'CCAF (solo control)' : p.mode === 'IPS_DIRECTO' ? 'IPS: determinación GPR' : 'Sin configurar (no paga)'}</td>
                <td>{p.charges.simple + p.charges.double + p.charges.maternal}<div className="hint">{p.charges.simple} simples / {p.charges.double} dobles / {p.charges.maternal} maternales</div></td>
                <td>{p.income === null ? '—' : clp(p.income)}<div className="hint">semestre {p.incomeSemester?.join(' a ')}</div></td><td>{p.tramo ?? '—'}<div className="hint">{p.tramoPeriod ? `período SUSESO ${p.tramoPeriod}` : ''}{p.tramoSource === 'ACREDITADO' ? ' · acreditado' : p.tramoSource === 'CALCULADO' ? ' · calculado' : ''}</div></td><td>{p.amount === null ? '—' : clp(p.amount)}</td>
                <td>{GPR_STATUS[p.status] ?? p.status}{p.reasons.map((r) => <div key={r} className="hint">{r}</div>)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {tab === 'econ' && (
        <table className="table">
          <thead><tr><th>Período</th><th>Informado</th><th>Aprobado</th><th>Del mes</th><th>Retroactivo</th><th>Pagado por la entidad</th><th>Pagado</th><th>En liquidación</th><th>Pendiente</th><th>Regularizaciones</th><th>Casos abiertos</th><th>Diferencias abiertas</th><th>Compensado / recuperado</th><th>Por recuperar</th></tr></thead>
          <tbody>{econ.map((e) => <tr key={e.period}><td>{e.period}</td><td>{clp(e.informed)}</td><td>{clp(e.approved)}</td><td>{clp(e.monthly)}</td><td>{clp(e.retroactive)}</td><td>{clp(e.entityPaid)}</td><td>{clp(e.paid)}</td><td>{clp(e.inPayroll)}</td><td>{clp(e.pending)}</td><td>{clp(e.regularizations)}</td><td>{e.openCases}</td><td>{clp(e.openDifferences)}</td><td>{clp(e.compensated)}</td><td>{clp(e.toRecover)}</td></tr>)}</tbody>
        </table>
      )}

      {tab === 'reports' && preview && (
        <div style={{ overflowX: 'auto' }}>
          <h3 className="section-title">{preview.title} ({preview.rows.length})</h3>
          <table className="table"><thead><tr>{preview.head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>{preview.rows.slice(0, 300).map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c === null ? '—' : typeof c === 'number' ? c.toLocaleString('es-CL') : c}</td>)}</tr>)}</tbody></table>
          {preview.rows.length > 300 && <p className="hint">Se muestran 300 filas; exporte a Excel para ver todas.</p>}
        </div>
      )}
    </div>
  );
}
