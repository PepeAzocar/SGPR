import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api/client';
import { Gate, msg } from './HonorariosPage';

const clp = (n: string | null | undefined) => (n === null || n === undefined ? '—' : `$${Math.round(Number(n)).toLocaleString('es-CL')}`);
const STATE: Record<string, string> = { HABILITADA: 'Habilitado', PENDIENTE: 'Pendiente', BLOQUEADA: 'Bloqueado', EN_PAGO: 'En pago', PAGADA: 'Pagado' };
function useData<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (!path) return; api.get<T>(path).then(setData).catch((e) => setError(msg(e))); }, [path]);
  return { data, error };
}

export const HonorarioProvidersPage = () => <Gate><Providers /></Gate>;
function Providers() {
  const { data, error } = useData<Array<{ employeeId: string; rut: string | null; name: string; total: number; active: number; situation: string }>>('/honorarios/providers');
  return <div><div className="page-header"><h1>Prestadores de servicios</h1><Link to="/honorarios">Nuevo contrato</Link></div>{error && <p className="error" role="alert">{error}</p>}<table className="table"><thead><tr><th>Persona</th><th>RUN</th><th>Situación</th><th>Contratos</th><th>Vigentes</th><th></th></tr></thead><tbody>{(data ?? []).map((p) => <tr key={p.employeeId}><td>{p.name}</td><td>{p.rut}</td><td>{p.situation}</td><td>{p.total}</td><td>{p.active}</td><td><Link to={`/honorarios/prestadores/${p.employeeId}`}>Abrir</Link></td></tr>)}{data && !data.length && <tr><td colSpan={6} className="empty">Sin prestadores.</td></tr>}</tbody></table></div>;
}

export const HonorarioProviderPage = () => <Gate><Provider /></Gate>;
function Provider() {
  const { id } = useParams<{ id: string }>();
  const { data: p, error } = useData<{ rut: string | null; name: string; laborContracts: Array<{ id: string; contractNumber: string; cargo: string; from: string }>; contracts: Array<{ id: string; number: number; status: string; startDate: string; endDate: string; serviceObject: string | null; totalAmount: string | null }>; documents: Array<{ id: string; kind: string; periodKey: string | null; document: { number: string; title: string } | null }> }>(`/honorarios/providers/${id}`);
  if (!p) return <p>{error ?? 'Cargando…'}</p>;
  return <div><div className="page-header"><h1>{p.name}</h1><Link to="/honorarios/prestadores">Volver</Link></div><div className="card"><p>RUN {p.rut} · {p.laborContracts.length ? `Contrato laboral vigente: ${p.laborContracts.map((c) => `${c.contractNumber} (${c.cargo})`).join(', ')}` : 'Sin contrato laboral vigente'}</p></div>
    <table className="table"><thead><tr><th>N°</th><th>Servicio</th><th>Período</th><th>Valor</th><th>Estado</th><th></th></tr></thead><tbody>{p.contracts.map((c) => <tr key={c.id}><td>{c.number}</td><td>{c.serviceObject ?? '—'}</td><td>{c.startDate.slice(0, 10)} a {c.endDate.slice(0, 10)}</td><td>{clp(c.totalAmount)}</td><td>{c.status}</td><td><Link to={`/honorarios/contratos/${c.id}`}>Abrir</Link></td></tr>)}</tbody></table>
    <div className="card"><h3>Documentos</h3><ul>{p.documents.map((d) => <li key={d.id}>{d.kind} · {d.periodKey ?? 'contrato'} · {d.document?.number} · {d.document?.title}</li>)}{!p.documents.length && <li>Sin documentos.</li>}</ul></div></div>;
}

const QUEUES = { boletas: { title: 'Boletas de honorarios', code: 'BOLETA' }, informes: { title: 'Informes de servicios y entregables', code: 'INFORME' }, recepcion: { title: 'Recepción conforme / Ministro de fe', code: 'RECEPCION' } } as const;
type Row = { id: string; periodKey: string; person: string; rut: string | null; state: string; net: string | null; gross: string | null; requirements: Array<{ code: string; ok: boolean; cause: string | null }>; causes: string[] };
export const HonorarioQueuePage = ({ kind }: { kind: keyof typeof QUEUES }) => <Gate><Queue key={kind} kind={kind} /></Gate>;
function Queue({ kind }: { kind: keyof typeof QUEUES }) {
  const q = QUEUES[kind];
  const [period, setPeriod] = useState('');
  const [only, setOnly] = useState(true);
  const { data, error } = useData<Row[]>(`/honorarios/obligations${/^\d{4}-\d{2}$/.test(period) ? `?periodKey=${period}` : ''}`);
  const rows = (data ?? []).map((r) => ({ ...r, req: r.requirements.find((x) => x.code === q.code)! })).filter((r) => !only || !r.req.ok);
  return <div><div className="page-header"><h1>{q.title}</h1></div><p className="hint">Se registra desde cada honorario, vinculado a su contrato y período.</p>{error && <p className="error" role="alert">{error}</p>}<div className="card form-grid"><label>Período (AAAA-MM)<input value={period} onChange={(e) => setPeriod(e.target.value)} /></label><label>Solo pendientes<input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} /></label></div><table className="table"><thead><tr><th>Período</th><th>Persona</th><th>RUN</th><th>Bruto</th><th>Antecedente</th><th>Situación</th><th></th></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td>{r.periodKey}</td><td>{r.person}</td><td>{r.rut}</td><td>{clp(r.gross)}</td><td>{r.req.ok ? 'Completo' : r.req.cause}</td><td>{STATE[r.state]}</td><td><Link to={`/honorarios/obligaciones/${r.id}`}>Abrir</Link></td></tr>)}{data && !rows.length && <tr><td colSpan={7} className="empty">Sin registros.</td></tr>}</tbody></table></div>;
}

export const HonorarioImputationsPage = () => <Gate><Imputations /></Gate>;
function Imputations() {
  const { data, error } = useData<Array<{ contractId: string; number: number; status: string; person: string; imputations: Array<{ center?: { code: string; name: string }; percentage: string }> }>>('/honorarios/imputations');
  return <div><div className="page-header"><h1>Centros de costos e imputaciones</h1></div>{error && <p className="error" role="alert">{error}</p>}<table className="table"><thead><tr><th>Contrato</th><th>Persona</th><th>Estado</th><th>Imputación vigente</th><th></th></tr></thead><tbody>{(data ?? []).map((c) => <tr key={c.contractId}><td>{c.number}</td><td>{c.person}</td><td>{c.status}</td><td>{c.imputations.map((i) => `${i.center?.code} (${i.percentage} %)`).join(' · ') || 'Sin imputación'}</td><td><Link to={`/honorarios/contratos/${c.contractId}`}>Abrir</Link></td></tr>)}{data && !data.length && <tr><td colSpan={5} className="empty">Sin contratos.</td></tr>}</tbody></table></div>;
}

export const HonorarioTransfersPage = () => <Gate><Transfers /></Gate>;
function Transfers() {
  const { data, error } = useData<Array<{ id: string; number: number; sourceType: string; paymentDate: string; status: string; totalAmount: string; transferCount: number }>>('/bank-payments/batches');
  const rows = (data ?? []).filter((b) => b.sourceType === 'HONORARIOS');
  return <div><div className="page-header"><h1>Transferencias bancarias y conciliación</h1></div><p className="hint">Usa el motor bancario común. Los lotes se generan desde la nómina o el pago extraordinario.</p>{error && <p className="error" role="alert">{error}</p>}<table className="table"><thead><tr><th>Lote</th><th>Fecha</th><th>Pagos</th><th>Total</th><th>Estado</th><th></th></tr></thead><tbody>{rows.map((b) => <tr key={b.id}><td>{b.number}</td><td>{b.paymentDate.slice(0, 10)}</td><td>{b.transferCount}</td><td>{clp(b.totalAmount)}</td><td>{b.status}</td><td><Link to={`/bank-payments/${b.id}`}>Abrir</Link></td></tr>)}{data && !rows.length && <tr><td colSpan={6} className="empty">Sin lotes de honorarios.</td></tr>}</tbody></table></div>;
}

export const HonorarioHistoryPage = () => <Gate><History /></Gate>;
function History() {
  const entities = useData<Array<{ id: string; name: string }>>('/legal-entities').data ?? [];
  const [le, setLe] = useState('');
  const [year, setYear] = useState(new Date().getFullYear());
  const { data, error } = useData<Array<{ id: string; entity: string; action: string; performedBy: string; performedAt: string; reason: string | null }>>('/honorarios/history');
  const report = useData<Array<{ periodKey: string; count: number; gross: string; retention: string; net: string; paid: string }>>(le ? `/honorarios/reports/${le}/${year}` : null);
  return <div><div className="page-header"><h1>Historial y reportes</h1></div>{error && <p className="error" role="alert">{error}</p>}<div className="card form-grid"><label>Empresa<select value={le} onChange={(e) => setLe(e.target.value)}><option value="">Seleccione</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label><label>Año<input type="number" value={year} onChange={(e) => setYear(Number(e.target.value))} /></label></div>{report.data && <table className="table"><thead><tr><th>Período</th><th>Honorarios</th><th>Bruto</th><th>Retención</th><th>Líquido</th><th>Pagado</th></tr></thead><tbody>{report.data.map((r) => <tr key={r.periodKey}><td>{r.periodKey}</td><td>{r.count}</td><td>{clp(r.gross)}</td><td>{clp(r.retention)}</td><td>{clp(r.net)}</td><td>{clp(r.paid)}</td></tr>)}</tbody></table>}<table className="table"><thead><tr><th>Fecha</th><th>Registro</th><th>Acción</th><th>Usuario</th><th>Motivo</th></tr></thead><tbody>{(data ?? []).map((a) => <tr key={a.id}><td>{new Date(a.performedAt).toLocaleString('es-CL')}</td><td>{a.entity}</td><td>{a.action}</td><td>{a.performedBy}</td><td>{a.reason}</td></tr>)}</tbody></table></div>;
}
