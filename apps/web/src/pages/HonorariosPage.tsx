import { vigentes } from '../lib/vigentes';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError, isRouteMissing } from '../api/client';
import { PersonSearch } from '../components/PersonSearch';
import { postForm } from '../lib/documentFiles';
import { SearchSelect } from '../components/SearchSelect';

export const msg = (e: unknown) => {
  if (!(e instanceof ApiError)) return 'No se pudo completar la operación';
  if (e.status === 0) return 'Problema de conexión: no se pudo contactar la API de GPR.';
  if (e.status === 403) return `Sin permiso para esta operación. ${e.message}`;
  if (isRouteMissing(e)) return 'Esta función no existe en la API en ejecución.';
  return e.message;
};

const PaymentsContext = createContext(false);
export const usePaymentsEnabled = () => useContext(PaymentsContext);
const READINESS = '/honorarios/preparacion-pagos';

/** Aviso único: solo en las pantallas desde donde se llega a un pago. El resto del módulo opera sin él. */
export function PaymentsNotice() {
  if (usePaymentsEnabled()) return null;
  return <div className="card" role="status"><p>Módulo de Honorarios operativo. Las transferencias bancarias reales permanecen deshabilitadas hasta completar su configuración y autorización.</p><Link to={READINESS}>Ver causa y requisitos pendientes</Link></div>;
}

/** Operación protegida: se ve, no se puede pulsar y explica por qué. */
export function BlockedPayment({ label }: { label: string }) {
  return <div className="form-actions"><button disabled>{label}</button><details><summary>¿Por qué no está disponible?</summary><p className="hint">El interruptor de pagos reales de Honorarios está apagado. Se enciende solo con autorización expresa y con la configuración completa. El registro, la consulta y la simulación siguen disponibles.</p><Link to={READINESS}>Ver requisitos pendientes</Link></details></div>;
}

/** Ninguna opción se muestra operativa sin confirmar que la API y la base tienen el módulo. */
export function Gate({ children }: { children: ReactNode }) {
  const [s, setS] = useState<{ kind: 'loading' | 'ok' | 'notice'; title?: string; text?: string; rate?: string | null; payments?: boolean }>({ kind: 'loading' });
  useEffect(() => {
    api.get<{ available: boolean; ratePercent: string | null; paymentsEnabled: boolean }>('/honorarios/status')
      .then((r) => setS(r.available ? { kind: 'ok', rate: r.ratePercent, payments: r.paymentsEnabled } : { kind: 'notice', title: 'Módulo no habilitado', text: 'La API incluye Honorarios, pero su migración no está aplicada en esta base de datos.' }))
      .catch((e: unknown) => {
        const st = e instanceof ApiError ? e.status : -1;
        setS(st === 404 ? { kind: 'notice', title: 'Módulo no habilitado', text: 'La API en ejecución todavía no incluye Honorarios. Se habilitará cuando se autorice la migración y se despliegue la API.' }
          : st === 403 ? { kind: 'notice', title: 'Sin permiso', text: 'Su cuenta no tiene permisos de Honorarios. Solicítelos al administrador de seguridad.' }
            : st === 0 ? { kind: 'notice', title: 'Problema de conexión', text: 'No se pudo contactar la API de GPR. Revise que esté en ejecución.' }
              : { kind: 'notice', title: 'No disponible', text: msg(e) });
      });
  }, []);
  if (s.kind === 'loading') return <p>Comprobando disponibilidad…</p>;
  if (s.kind === 'notice') return <div><div className="page-header"><h1>Honorarios</h1></div><div className="card" role="alert"><h3>{s.title}</h3><p>{s.text}</p></div></div>;
  return <>{s.rate === null && <p className="error" role="alert">No hay una tasa de retención aprobada vigente hoy: no se podrán registrar boletas.</p>}<PaymentsContext.Provider value={!!s.payments}>{children}</PaymentsContext.Provider></>;
}
const clp = (n: string | number | null | undefined) => (n === null || n === undefined ? '—' : `$${Math.round(Number(n)).toLocaleString('es-CL')}`);
const d10 = (s: string | null | undefined) => (s ? s.slice(0, 10) : '—');
const STATE: Record<string, string> = { HABILITADA: 'Habilitado', PENDIENTE: 'Pendiente', BLOQUEADA: 'Bloqueado', EN_PAGO: 'En pago', PAGADA: 'Pagado' };
const REQ: Record<string, string> = { CONTRATO: 'Contrato vigente', BOLETA: 'Boleta validada', INFORME: 'Informe del servicio', RECEPCION: 'Recepción conforme' };
const Tabs = () => null;

interface Named { id: string; name: string }
interface Doc { id: string; number: string; title: string }
interface Req { code: string; ok: boolean; cause: string | null }
interface Ob { id: string; number: number; contractId: string; periodKey: string; status: string; state: string; causes: string[]; requirements: Req[]; gross: string | null; retention: string | null; retentionRate: string | null; net: string | null; paid: string; inProcess: string; balance: string | null; extra: { id: string; number: number; status: string } | null; person?: string; rut?: string | null }

function useEntities() { const [e, setE] = useState<Named[]>([]); useEffect(() => { api.get<Named[]>('/legal-entities').then(setE).catch(() => setE([])); }, []); return e; }
function DocPick({ docs, value, onChange, label }: { docs: Doc[]; value: string; onChange: (v: string) => void; label: string }) { return <label>{label}<select value={value} onChange={(e) => onChange(e.target.value)}><option value="">Seleccione</option>{docs.map((d) => <option key={d.id} value={d.id}>{d.number} · {d.title}</option>)}</select></label>; }
function Upload({ employeeId, legalEntityId, categoryId, title, onDone, onError }: { employeeId: string; legalEntityId: string; categoryId: string; title: string; onDone: () => void; onError: (m: string) => void }) {
  return <label>Cargar {title.toLowerCase()} al expediente<input type="file" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; const form = new FormData(); form.append('file', f); form.append('categoryId', categoryId); form.append('legalEntityId', legalEntityId); form.append('title', `${title}: ${f.name}`.slice(0, 250)); try { await postForm(`/document-management/employee-files/${employeeId}/documents`, form); onDone(); } catch (x) { onError(msg(x)); } }} /></label>;
}

type Minister = { employeeId: string; rut: string | null; name: string; cargo: string; establishment: string | null; department: string; contractFrom: string; contractTo: string | null; canEmit: boolean };
function MinisterPicker({ legalEntityId, providerId, on, value, onChange }: { legalEntityId: string; providerId: string; on: string; value: string; onChange: (v: string) => void }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<Minister[]>([]);
  useEffect(() => { if (!legalEntityId) { setRows([]); return; } const t = setTimeout(() => { api.get<Minister[]>(`/honorarios/ministers?legalEntityId=${legalEntityId}&providerId=${providerId}&on=${on}&q=${encodeURIComponent(q)}`).then(setRows).catch(() => setRows([])); }, 200); return () => clearTimeout(t); }, [legalEntityId, providerId, on, q]);
  const sel = rows.find((r) => r.employeeId === value);
  return <><label>Buscar funcionario (RUN, nombre, establecimiento o unidad)<input value={q} onChange={(e) => setQ(e.target.value)} /></label>
    <label>Ministro de fe<select value={value} onChange={(e) => onChange(e.target.value)}><option value="">Definir después</option>{value && !sel && <option value={value}>Designado</option>}{rows.map((r) => <option key={r.employeeId} value={r.employeeId}>{r.rut} · {r.name} · {r.cargo} · {r.establishment ?? r.department}</option>)}</select></label>
    {sel && <p className="hint">{sel.cargo} · {sel.establishment ?? 'Sin establecimiento'} · {sel.department} · contrato desde {sel.contractFrom}{sel.contractTo ? ` hasta ${sel.contractTo}` : ' indefinido'}{sel.canEmit ? '' : ' · falta cuenta con permiso de recepción para emitirla'}</p>}
    {!rows.length && <p className="hint">No hay funcionarios autorizados con contrato laboral vigente en esa fecha. Se autorizan en Configuración y responsables.</p>}</>;
}
type Imp = { costCenterId: string; percentage: string };
function ImputationEditor({ legalEntityId, value, onChange }: { legalEntityId: string; value: Imp[]; onChange: (v: Imp[]) => void }) {
  const [centers, setCenters] = useState<Array<{ id: string; code: string; name: string; status: string; legalEntityId: string | null }>>([]);
  useEffect(() => { api.get<typeof centers>('/cost-centers').then(setCenters).catch(() => setCenters([])); }, []);
  const opts = centers.filter((c) => c.status === 'ACTIVE' && (!c.legalEntityId || c.legalEntityId === legalEntityId));
  const rows = value.length ? value : [{ costCenterId: '', percentage: '100' }];
  const set = (i: number, p: Partial<Imp>) => onChange(rows.map((r, n) => (n === i ? { ...r, ...p } : r)));
  return <>{rows.map((r, i) => <div key={i} className="form-grid"><label>Centro de costos<select value={r.costCenterId} onChange={(e) => set(i, { costCenterId: e.target.value })}><option value="">Definir después</option>{vigentes(opts, r.costCenterId).map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}</select></label><label>Porcentaje<input value={r.percentage} onChange={(e) => set(i, { percentage: e.target.value })} /></label></div>)}<button type="button" className="secondary" onClick={() => onChange([...rows, { costCenterId: '', percentage: '' }])}>Agregar centro</button></>;
}
const cleanImp = (v: Imp[]) => v.filter((r) => r.costCenterId);

export function HonorariosPage() {
  const { id } = useParams<{ id: string }>();
  return <Gate>{id ? <ContractDetail id={id} /> : <ContractList />}</Gate>;
}

const EMPTY = { employeeId: '', legalEntityId: '', workplaceId: '', departmentId: '', ministerEmployeeId: '', serviceObject: '', activities: '', deliverables: '', startDate: '', endDate: '', totalAmount: '', economicTerms: '' };
function ContractList() {
  const nav = useNavigate();
  // Derivación desde Nueva contratación (Contratos): conserva el empleador y el prestador seleccionados.
  const [params] = useSearchParams();
  const fromHiring = params.get('origen') === 'contratacion';
  const okId = (v: string | null) => (v && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : '');
  const initialRut = (params.get('rut') ?? '').slice(0, 15);
  const initialEntity = okId(params.get('legalEntityId'));
  const entities = useEntities();
  const [rows, setRows] = useState<Array<{ id: string; number: number; person: string; rut: string | null; status: string; startDate: string; endDate: string; totalAmount: string; serviceObject: string }>>([]);
  const [deps, setDeps] = useState<Named[]>([]);
  const [places, setPlaces] = useState<Named[]>([]);
  const [imp, setImp] = useState<Imp[]>([]);
  const [rut, setRut] = useState(initialRut);
  const [p, setP] = useState<{ rut: string; found: boolean; person?: { id: string; firstName: string; lastName: string }; situation?: string; honorariosContracts?: Array<{ id: string; number: number; status: string; startDate: string; endDate: string }> } | null>(null);
  const [np, setNp] = useState({ firstName: '', lastName: '' });
  const [f, setF] = useState({ ...EMPTY, legalEntityId: initialEntity });
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.get<typeof rows>('/honorarios/contracts').then(setRows).catch((e) => setError(msg(e))); api.get<Named[]>('/departments').then(setDeps).catch(() => setDeps([])); api.get<Named[]>('/position-catalogs/WORKPLACE').then(setPlaces).catch(() => setPlaces([])); }, []);
  const search = async (value = rut) => { setError(null); try { const r = await api.get<NonNullable<typeof p>>(`/honorarios/persons?rut=${encodeURIComponent(value)}`); setP(r); if (r.person) setF((x) => ({ ...x, employeeId: r.person!.id })); } catch (e) { setP(null); setError(msg(e)); } };
  const create = async () => { setError(null); try { const r = await api.post<{ person: { id: string } }>('/honorarios/persons', { rut, ...np }); setF((x) => ({ ...x, employeeId: r.person.id })); await search(); } catch (e) { setError(msg(e)); } };
  const save = async () => { setError(null); try { const c = await api.post<{ id: string }>('/honorarios/contracts', { ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)), imputations: cleanImp(imp) }); nav(`/honorarios/contratos/${c.id}`); } catch (e) { setError(msg(e)); } };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (initialRut) void search(initialRut); }, []);
  const back = `/contracts?asistente=1&vinculacion=HONORARIOS${initialEntity ? `&legalEntityId=${initialEntity}` : ''}${okId(params.get('employeeId')) ? `&employeeId=${okId(params.get('employeeId'))}` : ''}`;
  const inp = (k: keyof typeof EMPTY, label: string, type = 'text') => <label>{label}<input type={type} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>;
  return (
    <div>
      <div className="page-header"><h1>Honorarios</h1></div><Tabs /><PaymentsNotice />
      {fromHiring && <p className="hint" data-testid="from-hiring">Contratación de servicios iniciada desde <strong>Nueva contratación</strong>: el empleador y el prestador vienen preseleccionados. <Link to={back}>Volver al asistente de contratación</Link></p>}
      <p className="hint">Una persona tiene una sola ficha por RUN. El contrato de honorarios es independiente de su contrato laboral y su incorporación a la estructura no implica subordinación.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="card"><div className="form-grid"><PersonSearch label="Persona registrada" value={null} onChange={(x: { rut: string | null } | null) => { if (x?.rut) { setRut(x.rut); void search(x.rut); } }} /><label>RUN de una persona sin ficha<input value={rut} onChange={(e) => setRut(e.target.value)} /></label><div className="form-actions"><button onClick={() => search()} disabled={!rut}>Buscar persona</button></div></div>
        {p?.found && <p data-testid="hon-person"><strong>{p.person!.firstName} {p.person!.lastName}</strong> · {p.situation} · {p.honorariosContracts!.length} contrato(s) de honorarios</p>}
        {p && !p.found && <div className="form-grid"><p className="hint">RUN {p.rut} sin ficha. Se creará una única ficha personal.</p><label>Nombres<input value={np.firstName} onChange={(e) => setNp({ ...np, firstName: e.target.value })} /></label><label>Apellido<input value={np.lastName} onChange={(e) => setNp({ ...np, lastName: e.target.value })} /></label><div className="form-actions"><button disabled={!np.firstName || !np.lastName} onClick={create}>Crear ficha</button></div></div>}
      </div>
      {f.employeeId && <div className="card form-grid"><h3>Nuevo contrato</h3>
        <label>Empresa<select value={f.legalEntityId} onChange={(e) => setF({ ...f, legalEntityId: e.target.value })}><option value="">Seleccione</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label>Establecimiento<select value={f.workplaceId} onChange={(e) => setF({ ...f, workplaceId: e.target.value })}><option value="">No aplica</option>{vigentes(places, f.workplaceId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label>Unidad organizacional<select value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value })}><option value="">Seleccione</option>{vigentes(deps, f.departmentId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <MinisterPicker legalEntityId={f.legalEntityId} providerId={f.employeeId} on={f.startDate || new Date().toISOString().slice(0, 10)} value={f.ministerEmployeeId} onChange={(v) => setF({ ...f, ministerEmployeeId: v })} />
        {f.legalEntityId && <ImputationEditor legalEntityId={f.legalEntityId} value={imp} onChange={setImp} />}
        {inp('serviceObject', 'Objeto del servicio')}{inp('activities', 'Actividades')}{inp('deliverables', 'Entregables')}{inp('startDate', 'Inicio', 'date')}{inp('endDate', 'Término', 'date')}{inp('totalAmount', 'Valor contratado')}{inp('economicTerms', 'Condiciones económicas')}
        <div className="form-actions"><p className="hint">Para guardar el borrador bastan empresa, inicio y término. Los demás antecedentes se exigen al solicitar la activación.</p><button disabled={!f.legalEntityId || !f.startDate || !f.endDate} onClick={save}>Guardar borrador</button></div></div>}
      <table className="table"><thead><tr><th>N°</th><th>Persona</th><th>RUN</th><th>Servicio</th><th>Período</th><th>Valor</th><th>Estado</th><th></th></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td>{r.number}</td><td>{r.person}</td><td>{r.rut}</td><td>{r.serviceObject}</td><td>{d10(r.startDate)} a {d10(r.endDate)}</td><td>{clp(r.totalAmount)}</td><td>{r.status}</td><td><Link to={`/honorarios/contratos/${r.id}`}>Abrir</Link></td></tr>)}{!rows.length && <tr><td colSpan={8} className="empty">Sin contratos.</td></tr>}</tbody></table>
    </div>
  );
}

interface ContractView { id: string; number: number; employeeId: string; legalEntityId: string; person: string; rut: string | null; status: string; serviceObject: string | null; activities: string | null; deliverables: string | null; startDate: string; endDate: string; totalAmount: string | null; committed: string; available: string | null; economicTerms: string | null; documentId: string | null; departmentId: string | null; workplaceId: string | null; ministerEmployeeId: string | null; minister: { rut: string | null; name: string } | null; imputations: Array<{ id: string; costCenterId: string; center: { code: string; name: string } | null; percentage: string; createdBy: string; supersededAt: string | null }>; documents: Array<{ id: string; kind: string; periodKey: string | null; document: { number: string; title: string; status: string } | null }>; payments: Array<{ id: string; batchId: string; amount: string; status: string; periodKey: string | null; executedOn: string | null; batch: { number: number; status: string } }>; missing: string[]; activationRequestedAt: string | null; activationRequestedBy: string | null; activatedBy: string | null; createdBy: string; versions: Array<{ id: string; action: string; reason: string | null; performedBy: string; performedAt: string }>; obligations: Ob[] }
function ContractDetail({ id }: { id: string }) {
  const [c, setC] = useState<ContractView | null>(null);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [documentId, setDocumentId] = useState('');
  const [period, setPeriod] = useState('');
  const [mod, setMod] = useState({ endDate: '', totalAmount: '', reason: '' });
  const [error, setError] = useState<string | null>(null);
  const [ed, setEd] = useState({ departmentId: '', ministerEmployeeId: '', serviceObject: '', activities: '', deliverables: '', totalAmount: '', economicTerms: '', documentId: '' });
  const [deps, setDeps] = useState<Named[]>([]);
  const [imp, setImp] = useState<Imp[]>([]);
  useEffect(() => { api.get<Named[]>('/departments').then(setDeps).catch(() => setDeps([])); }, []);
  const load = useCallback(() => { api.get<ContractView>(`/honorarios/contracts/${id}`).then((x) => { setC(x); setImp(x.imputations.filter((i) => !i.supersededAt).map((i) => ({ costCenterId: i.costCenterId, percentage: i.percentage }))); setEd({ departmentId: x.departmentId ?? '', ministerEmployeeId: x.ministerEmployeeId ?? '', serviceObject: x.serviceObject ?? '', activities: x.activities ?? '', deliverables: x.deliverables ?? '', totalAmount: x.totalAmount ?? '', economicTerms: x.economicTerms ?? '', documentId: x.documentId ?? '' }); api.get<Doc[]>(`/honorarios/persons/${x.employeeId}/documents`).then(setDocs).catch(() => setDocs([])); }).catch((e) => setError(msg(e))); }, [id]);
  useEffect(load, [load]);
  const act = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); load(); } catch (e) { setError(msg(e)); } };
  if (!c) return <p>{error ?? 'Cargando…'}</p>;
  const u = `/honorarios/contracts/${id}`;
  const saveDraft = () => api.put(u, Object.fromEntries(Object.entries({ employeeId: c.employeeId, legalEntityId: c.legalEntityId, workplaceId: c.workplaceId, startDate: d10(c.startDate), endDate: d10(c.endDate), ...ed, imputations: cleanImp(imp) }).filter(([, v]) => v)));
  return (
    <div>
      <div className="page-header"><h1>Contrato de honorarios N° {c.number}</h1><span className="row-actions"><Link to={`/honorarios/prestadores/${c.employeeId}`}>Ver prestador</Link> <Link to="/honorarios">Volver</Link></span></div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="card"><p><strong>{c.status}</strong> · {c.person} · {c.rut} · {d10(c.startDate)} a {d10(c.endDate)}</p><p>{c.serviceObject}</p><p className="hint">Valor {clp(c.totalAmount)} · comprometido {clp(c.committed)} · disponible {clp(c.available)} · {c.economicTerms}</p><p className="hint">Actividades: {c.activities}. Entregables: {c.deliverables}.</p>
      </div>
      {c.status === 'BORRADOR' && <div className="card form-grid"><h3>Completar antecedentes</h3>
        {c.missing.length ? <p className="hint">Antecedentes faltantes: {c.missing.join('; ')}.</p> : <p className="hint">Antecedentes completos.</p>}
        {c.activationRequestedAt && <p className="success">Activación solicitada por {c.activationRequestedBy}.</p>}
        <label>Unidad organizacional<select value={ed.departmentId} onChange={(e) => setEd({ ...ed, departmentId: e.target.value })}><option value="">Definir después</option>{vigentes(deps, ed.departmentId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <MinisterPicker legalEntityId={c.legalEntityId} providerId={c.employeeId} on={d10(c.startDate)} value={ed.ministerEmployeeId} onChange={(v) => setEd({ ...ed, ministerEmployeeId: v })} />
        <ImputationEditor legalEntityId={c.legalEntityId} value={imp} onChange={setImp} />
        {(['serviceObject', 'activities', 'deliverables', 'totalAmount', 'economicTerms'] as const).map((k) => <label key={k}>{{ serviceObject: 'Objeto del servicio', activities: 'Actividades', deliverables: 'Entregables', totalAmount: 'Valor contratado', economicTerms: 'Condiciones económicas' }[k]}<input value={ed[k]} onChange={(e) => setEd({ ...ed, [k]: e.target.value })} /></label>)}
        <Upload employeeId={c.employeeId} legalEntityId={c.legalEntityId} categoryId="gdcat_hon_contrato" title="Contrato de honorarios" onDone={() => { api.get<Doc[]>(`/honorarios/persons/${c.employeeId}/documents`).then(setDocs).catch(() => setDocs([])); }} onError={setError} />
        <DocPick docs={docs} value={ed.documentId} onChange={(v) => setEd({ ...ed, documentId: v })} label="Documento original" />
        <div className="row-actions"><button className="secondary" onClick={() => act(() => saveDraft())}>Guardar cambios</button><button disabled={!!c.missing.length || !!c.activationRequestedAt} onClick={() => act(() => api.post(`${u}/request-activation`))}>Solicitar activación</button><button disabled={!c.activationRequestedAt} onClick={() => act(() => api.post(`${u}/activate`))}>Activar</button><button className="secondary" onClick={() => { const reason = window.prompt('Motivo'); if (reason) void act(() => api.post(`${u}/annul`, { reason })); }}>Anular</button></div></div>}
      {c.status === 'VIGENTE' && <div className="card form-grid"><h3>Modificar o finalizar</h3><label>Nuevo término<input type="date" value={mod.endDate} onChange={(e) => setMod({ ...mod, endDate: e.target.value })} /></label><label>Nuevo valor<input value={mod.totalAmount} onChange={(e) => setMod({ ...mod, totalAmount: e.target.value })} /></label><label>Motivo<input value={mod.reason} onChange={(e) => setMod({ ...mod, reason: e.target.value })} /></label><DocPick docs={docs} value={documentId} onChange={setDocumentId} label="Respaldo" /><div className="row-actions"><button disabled={mod.reason.length < 10 || !documentId} onClick={() => act(() => api.post(`${u}/modify`, { endDate: mod.endDate || undefined, totalAmount: mod.totalAmount || undefined, reason: mod.reason, documentId }))}>Modificar</button><button className="secondary" disabled={mod.reason.length < 10 || !mod.endDate} onClick={() => act(() => api.post(`${u}/finalize`, { endDate: mod.endDate, reason: mod.reason }))}>Finalizar</button></div></div>}
      {['VIGENTE', 'FINALIZADO'].includes(c.status) && <div className="card form-grid"><label>Período del servicio (AAAA-MM)<input value={period} onChange={(e) => setPeriod(e.target.value)} /></label><div className="form-actions"><button disabled={!period} onClick={() => act(() => api.post('/honorarios/obligations', { contractId: id, periodKey: period }))}>Crear obligación</button></div></div>}
      <table className="table"><thead><tr><th>Período</th><th>Bruto</th><th>Líquido</th><th>Saldo</th><th>Situación</th><th>Causas</th><th></th></tr></thead><tbody>{c.obligations.map((o) => <tr key={o.id}><td>{o.periodKey}</td><td>{clp(o.gross)}</td><td>{clp(o.net)}</td><td>{clp(o.balance)}</td><td>{STATE[o.state]}</td><td>{o.causes.join('; ')}</td><td><Link to={`/honorarios/obligaciones/${o.id}`}>Abrir</Link></td></tr>)}{!c.obligations.length && <tr><td colSpan={7} className="empty">Sin obligaciones.</td></tr>}</tbody></table>
      <div className="card"><h3>Responsables e imputaciones</h3><p>Ministro de fe: {c.minister ? `${c.minister.name} (${c.minister.rut})` : 'Sin designar'}</p><ul>{c.imputations.map((i) => <li key={i.id}>{i.center?.code} · {i.center?.name} · {i.percentage} %{i.supersededAt ? ' · reemplazada' : ' · vigente'}</li>)}{!c.imputations.length && <li>Sin centro de costos.</li>}</ul></div>
      <div className="card"><h3>Documentos del expediente</h3><table className="table compact"><thead><tr><th>Tipo</th><th>Período</th><th>Documento</th><th>Estado</th></tr></thead><tbody>{c.documents.map((d) => <tr key={d.id}><td>{d.kind}</td><td>{d.periodKey ?? '—'}</td><td>{d.document?.number} · {d.document?.title}</td><td>{d.document?.status}</td></tr>)}{!c.documents.length && <tr><td colSpan={4} className="empty">Sin documentos vinculados.</td></tr>}</tbody></table></div>
      <div className="card"><h3>Pagos</h3><table className="table compact"><thead><tr><th>Período</th><th>Lote</th><th>Monto</th><th>Estado</th><th>Pago efectivo</th></tr></thead><tbody>{c.payments.map((p) => <tr key={p.id}><td>{p.periodKey}</td><td><Link to={`/bank-payments/${p.batchId}`}>N° {p.batch.number}</Link></td><td>{clp(p.amount)}</td><td>{p.status}</td><td>{d10(p.executedOn)}</td></tr>)}{!c.payments.length && <tr><td colSpan={5} className="empty">Sin pagos.</td></tr>}</tbody></table></div>
      <div className="card"><h3>Historial</h3><ul>{c.versions.map((v) => <li key={v.id}>{new Date(v.performedAt).toLocaleString('es-CL')} · {v.action} · {v.performedBy}{v.reason ? ` · ${v.reason}` : ''}</li>)}</ul></div>
    </div>
  );
}

interface ObView extends Ob { employeeId: string; documents: Doc[]; invoice: { number: string; issueDate: string; validatedAt: string | null; validatedBy: string | null; validationRef: string | null; validationMethod: string | null } | null; report: { summary: string } | null; reception: { decision: string; responsibleEmail: string; receptionDate: string; comment: string | null; ministerName: string | null; ministerRut: string | null } | null; linkedDocuments: Array<{ id: string; kind: string; document: { number: string; title: string } | null }>; verifications: Array<{ id: string; kind: string; verifiedOn: string; reference: string; performedBy: string }>; lastVerifiedOn: string | null; reviewCause: string | null; review: { reason: string; cause: string; performedBy: string } | null; dates: { servicePeriod: string; issueDate: string | null; scheduledPayment: string | null; effectivePayment: string | null; retentionPeriod: string | null; dj1879TaxYear: number | null }; audit: Array<{ id: string; action: string; performedBy: string; performedAt: string; reason: string | null }>; can: { register: boolean; validate: boolean; receive: boolean; enable: boolean; disable: boolean; extra: boolean; revalidate: boolean; review: boolean } }
export const HonorarioObligationPage = () => <Gate><ObligationView /></Gate>;
function ObligationView() {
  const { id = '' } = useParams<{ id: string }>();
  const [o, setO] = useState<ObView | null>(null);
  const [legal, setLegal] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [inv, setInv] = useState({ issuerRut: '', number: '', issueDate: '', grossAmount: '', retentionAmount: '', netAmount: '', documentId: '' });
  const [val, setVal] = useState({ validationRef: '', documentId: '', verifiedOn: '', issuerRut: '', number: '', issueDate: '', grossAmount: '' });
  const [rep, setRep] = useState({ summary: '', documentId: '' });
  const [rec, setRec] = useState({ receptionDate: '', comment: '', documentId: '' });
  const [why, setWhy] = useState('');
  const [ext, setExt] = useState({ kind: 'ENTREGABLE', documentId: '' });
  const [rev, setRev] = useState({ reason: '', documentId: '' });
  const load = useCallback(() => { api.get<ObView>(`/honorarios/obligations/${id}`).then((x) => { setO(x); api.get<{ legalEntityId: string }>(`/honorarios/contracts/${x.contractId}`).then((c) => setLegal(c.legalEntityId)).catch(() => undefined); }).catch((e) => setError(msg(e))); }, [id]);
  useEffect(load, [load]);
  const act = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); load(); } catch (e) { setError(msg(e)); } };
  if (!o) return <p>{error ?? 'Cargando…'}</p>;
  const u = `/honorarios/obligations/${id}`;
  const up = (categoryId: string, title: string) => legal && <Upload employeeId={o.employeeId} legalEntityId={legal} categoryId={categoryId} title={title} onDone={load} onError={setError} />;
  return (
    <div>
      <div className="page-header"><h1>Honorario {o.periodKey} · {o.person}</h1><Link to={`/honorarios/contratos/${o.contractId}`}>Volver al contrato</Link></div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="card"><p><strong>{STATE[o.state]}</strong> · bruto {clp(o.gross)} · retención {clp(o.retention)}{o.retentionRate ? ` (${o.retentionRate}%)` : ''} · líquido {clp(o.net)} · pagado {clp(o.paid)} · saldo {clp(o.balance)}</p>
        <ul>{o.requirements.map((r) => <li key={r.code}>{r.ok ? '✓' : '✗'} {REQ[r.code]}{r.cause ? `: ${r.cause}` : ''}</li>)}</ul>
        {!!o.causes.length && <p className="hint">{o.causes.join('; ')}</p>}
        {o.reviewCause && <p className="error">Requiere revisión tributaria: {o.reviewCause}</p>}
        {o.review && <p className="hint">Retención consignada aceptada por {o.review.performedBy}: {o.review.reason}</p>}
        <p className="hint">Período de prestación {o.dates.servicePeriod} · emisión {d10(o.dates.issueDate)} · pago programado {d10(o.dates.scheduledPayment)} · pago efectivo {d10(o.dates.effectivePayment)} · período de retención {o.dates.retentionPeriod ?? '—'} · año tributario {o.dates.dj1879TaxYear ?? '—'}</p>
        <p className="hint">GPR no modifica lo consignado en la boleta. Antes de la aprobación final del lote debe registrarse una comprobación ante el SII hecha ese mismo día.</p>
        {!!o.verifications.length && <ul>{o.verifications.map((v) => <li key={v.id}>{v.kind} · {d10(v.verifiedOn)} · {v.reference} · {v.performedBy}</li>)}</ul>}
        <div className="row-actions">{o.can.enable && <button onClick={() => act(() => api.post(`${u}/enable`))}>Habilitar para pago</button>}{o.can.disable && <button className="secondary" onClick={() => { const reason = window.prompt('Motivo'); if (reason) void act(() => api.post(`${u}/disable`, { reason })); }}>Revertir habilitación</button>}</div></div>
      <div className="card form-grid"><h3>Boleta de honorarios electrónica</h3>
        {o.invoice ? <p>N° {o.invoice.number} · {d10(o.invoice.issueDate)} · {o.invoice.validatedAt ? `Validada por ${o.invoice.validatedBy} · ${o.invoice.validationRef}` : 'Sin validar'}</p> : o.can.register && <>{up('gdcat_hon_boleta', 'Boleta de honorarios')}{(['issuerRut', 'number', 'grossAmount', 'retentionAmount', 'netAmount'] as const).map((k) => <label key={k}>{{ issuerRut: 'RUN emisor', number: 'N° boleta', grossAmount: 'Bruto', retentionAmount: 'Retención', netAmount: 'Líquido' }[k]}<input value={inv[k]} onChange={(e) => setInv({ ...inv, [k]: e.target.value })} /></label>)}<label>Emisión<input type="date" value={inv.issueDate} onChange={(e) => setInv({ ...inv, issueDate: e.target.value })} /></label><DocPick docs={o.documents} value={inv.documentId} onChange={(v) => setInv({ ...inv, documentId: v })} label="Documento" /><div className="form-actions"><button onClick={() => act(() => api.post(`${u}/invoice`, inv))}>Registrar boleta</button></div></>}
        {o.can.validate && <><p className="hint">GPR no consulta al SII. Registre el resultado de la verificación hecha según el procedimiento autorizado, con su evidencia.</p>{up('gdcat_hon_validacion', 'Validación SII')}<label>Referencia de verificación<input value={val.validationRef} onChange={(e) => setVal({ ...val, validationRef: e.target.value })} /></label><label>Fecha de verificación<input type="date" value={val.verifiedOn} onChange={(e) => setVal({ ...val, verifiedOn: e.target.value })} /></label><label>RUN constatado<input value={val.issuerRut} onChange={(e) => setVal({ ...val, issuerRut: e.target.value })} /></label><label>N° constatado<input value={val.number} onChange={(e) => setVal({ ...val, number: e.target.value })} /></label><label>Emisión constatada<input type="date" value={val.issueDate} onChange={(e) => setVal({ ...val, issueDate: e.target.value })} /></label><label>Bruto constatado<input value={val.grossAmount} onChange={(e) => setVal({ ...val, grossAmount: e.target.value })} /></label><DocPick docs={o.documents} value={val.documentId} onChange={(v) => setVal({ ...val, documentId: v })} label="Evidencia" /><div className="form-actions"><button onClick={() => act(() => api.post(`${u}/invoice/validate`, val))}>Registrar validación</button></div></>}
        {o.can.revalidate && <><h4>Revalidar antes de liberar el pago</h4><p className="hint">Última verificación: {d10(o.lastVerifiedOn)}.</p>{up('gdcat_hon_validacion', 'Revalidación SII')}<label>Referencia de verificación<input value={val.validationRef} onChange={(e) => setVal({ ...val, validationRef: e.target.value })} /></label><label>Fecha de verificación<input type="date" value={val.verifiedOn} onChange={(e) => setVal({ ...val, verifiedOn: e.target.value })} /></label><label>RUN constatado<input value={val.issuerRut} onChange={(e) => setVal({ ...val, issuerRut: e.target.value })} /></label><label>N° constatado<input value={val.number} onChange={(e) => setVal({ ...val, number: e.target.value })} /></label><label>Emisión constatada<input type="date" value={val.issueDate} onChange={(e) => setVal({ ...val, issueDate: e.target.value })} /></label><label>Bruto constatado<input value={val.grossAmount} onChange={(e) => setVal({ ...val, grossAmount: e.target.value })} /></label><DocPick docs={o.documents} value={val.documentId} onChange={(v) => setVal({ ...val, documentId: v })} label="Evidencia de revalidación" /><div className="form-actions"><button onClick={() => act(() => api.post(`${u}/invoice/revalidate`, val))}>Registrar revalidación</button></div></>}
      </div>
      <div className="card form-grid"><h3>Informe del servicio</h3>{o.report ? <p>{o.report.summary}</p> : o.can.register && <>{up('gdcat_hon_informe', 'Informe de servicio')}<label>Resumen<textarea value={rep.summary} onChange={(e) => setRep({ ...rep, summary: e.target.value })} /></label><DocPick docs={o.documents} value={rep.documentId} onChange={(v) => setRep({ ...rep, documentId: v })} label="Documento" /><div className="form-actions"><button onClick={() => act(() => api.post(`${u}/report`, rep))}>Registrar informe</button></div></>}</div>
      <div className="card form-grid"><h3>Recepción conforme</h3>{o.reception && <p>{o.reception.decision} · Ministro de fe {o.reception.ministerName ?? o.reception.responsibleEmail} ({o.reception.ministerRut ?? 's/RUN'}) · {d10(o.reception.receptionDate)} {o.reception.comment}</p>}{o.can.receive && <>{up('gdcat_hon_recepcion', 'Recepción conforme')}<label>Fecha<input type="date" value={rec.receptionDate} onChange={(e) => setRec({ ...rec, receptionDate: e.target.value })} /></label><label>Comentario<textarea value={rec.comment} onChange={(e) => setRec({ ...rec, comment: e.target.value })} /></label><DocPick docs={o.documents} value={rec.documentId} onChange={(v) => setRec({ ...rec, documentId: v })} label="Evidencia" /><div className="row-actions"><button onClick={() => act(() => api.post(`${u}/reception`, { ...rec, decision: 'CONFORME' }))}>Conforme</button><button className="secondary" onClick={() => act(() => api.post(`${u}/reception`, { ...rec, decision: 'RECHAZADA' }))}>Rechazar</button></div></>}</div>
      {o.can.review && <div className="card"><h3>Revisión tributaria</h3><p className="hint">Referencia: Oficio SII N.º 593 de 26-03-2024 (emisión, pago, retención y DJ 1879). El oficio no resuelve por sí solo la tasa si emisión y pago caen en años distintos: se requiere resolución documentada. Aceptar mantiene la retención consignada; para corregirla, anule la boleta y registre otra.</p>{up('gdcat_hon_validacion', 'Respaldo tributario')}<label>Fundamento<textarea value={rev.reason} onChange={(e) => setRev({ ...rev, reason: e.target.value })} /></label><DocPick docs={o.documents} value={rev.documentId} onChange={(v) => setRev({ ...rev, documentId: v })} label="Respaldo" /><button disabled={rev.reason.length < 20 || !rev.documentId} onClick={() => act(() => api.post(`${u}/tax-review`, rev))}>Aceptar retención consignada</button></div>}
      {o.can.extra && <div className="card"><h3>Pago extraordinario</h3><label>Motivo fundamentado<textarea value={why} onChange={(e) => setWhy(e.target.value)} /></label><button disabled={why.length < 20} onClick={() => act(() => api.post('/honorarios/extra', { obligationId: id, reason: why }))}>Solicitar</button></div>}
      <div className="card form-grid"><h3>Entregables y antecedentes</h3>{o.can.register && <>{up('gdcat_hon_entregable', 'Entregable')}<label>Tipo<select value={ext.kind} onChange={(e) => setExt({ ...ext, kind: e.target.value })}><option value="ENTREGABLE">Entregable</option><option value="AUTORIZACION">Autorización</option><option value="PAGO">Antecedente de pago</option></select></label><DocPick docs={o.documents} value={ext.documentId} onChange={(v) => setExt({ ...ext, documentId: v })} label="Documento vinculado" /><div className="form-actions"><button disabled={!ext.documentId} onClick={() => act(() => api.post(`${u}/documents`, ext))}>Vincular documento</button></div></>}<ul>{o.linkedDocuments.map((d) => <li key={d.id}>{d.kind} · {d.document?.number} · {d.document?.title}</li>)}</ul></div>
      <div className="card"><h3>Trazabilidad</h3><ul>{o.audit.map((a) => <li key={a.id}>{new Date(a.performedAt).toLocaleString('es-CL')} · {a.action} · {a.performedBy}{a.reason ? ` · ${a.reason}` : ''}</li>)}</ul></div>
    </div>
  );
}

type PayrollView = { id: string | null; number: number | null; paymentDate: string; calendarWarning: string | null; config: { paymentDay: number; nonBusiness: string }; items: Ob[]; summary: Record<string, { count: number; net: string }> };
export const HonorarioPayrollPage = () => <Gate><PayrollScreen /></Gate>;
function PayrollScreen() {
  const enabled = usePaymentsEnabled();
  const entities = useEntities();
  const [le, setLe] = useState('');
  const [period, setPeriod] = useState('');
  const nav = useNavigate();
  const [v, setV] = useState<PayrollView | null>(null);
  const [formats, setFormats] = useState<Array<{ id: string; name: string; versions: Array<{ status: string }> }>>([]);
  const [formatId, setFormatId] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.get<typeof formats>('/bank-payments/formats').then(setFormats).catch(() => setFormats([])); }, []);
  const load = async () => { setError(null); try { setV(await api.get(`/honorarios/payroll/${le}/${period}`)); } catch (e) { setError(msg(e)); } };
  const generate = async () => { setError(null); try { setV(await api.post('/honorarios/payroll', { legalEntityId: le, periodKey: period })); } catch (e) { setError(msg(e)); } };
  const lot = async () => { setError(null); try { const b = await api.post<{ id: string }>('/bank-payments/batches', { sourceType: 'HONORARIOS', sourceId: v!.id, formatId, paymentDate: v!.paymentDate }); nav(`/bank-payments/${b.id}`); } catch (e) { setError(msg(e)); } };
  return (
    <div>
      <div className="page-header"><h1>Nómina mensual de honorarios</h1></div><Tabs /><PaymentsNotice />
      <p className="hint">Separada de las remuneraciones. Solo los honorarios habilitados entran al lote bancario. Generar la nómina o habilitar un honorario no mueve dinero.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="card form-grid"><label>Empresa<select value={le} onChange={(e) => setLe(e.target.value)}><option value="">Seleccione</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label><label>Mes del servicio (AAAA-MM)<input value={period} onChange={(e) => setPeriod(e.target.value)} /></label><div className="row-actions"><button className="secondary" disabled={!le || !period} onClick={load}>Consultar</button><button disabled={!le || !period} onClick={generate}>Generar o actualizar</button></div></div>
      {v && <><div className="card"><p>Fecha de pago: <strong>{v.paymentDate}</strong> (día {v.config.paymentDay}; inhábil: {v.config.nonBusiness}){v.calendarWarning ? ` · ${v.calendarWarning}` : ''}</p><p>{Object.entries(v.summary).map(([k, s]) => `${STATE[k]}: ${s.count} (${clp(s.net)})`).join(' · ')}</p>
        {v.id && !!v.summary.HABILITADA?.count && (!enabled ? <BlockedPayment label="Generar lote bancario" /> : <div className="form-grid">{!formats.some((x) => x.versions.some((y) => y.status === 'VIGENTE')) && <p className="hint">No hay formatos bancarios publicados.</p>}<label>Formato bancario<select value={formatId} onChange={(e) => setFormatId(e.target.value)}><option value="">Seleccione</option>{formats.filter((x) => x.versions.some((y) => y.status === 'VIGENTE')).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label><div className="form-actions"><button disabled={!formatId} onClick={lot}>Generar lote bancario</button></div></div>)}</div>
        <table className="table"><thead><tr><th>Persona</th><th>RUN</th><th>Bruto</th><th>Retención</th><th>Líquido</th><th>Situación</th><th>Causas</th><th></th></tr></thead><tbody>{v.items.map((o) => <tr key={o.id}><td>{o.person}</td><td>{o.rut}</td><td>{clp(o.gross)}</td><td>{clp(o.retention)}</td><td>{clp(o.net)}</td><td>{STATE[o.state]}</td><td>{o.causes.join('; ')}</td><td><Link to={`/honorarios/obligaciones/${o.id}`}>Abrir</Link></td></tr>)}{!v.items.length && <tr><td colSpan={8} className="empty">Sin honorarios en el mes.</td></tr>}</tbody></table></>}
    </div>
  );
}

type ExtraRow = { id: string; number: number; status: string; reason: string; periodKey: string; net: string | null; person: string; createdBy: string };
export const HonorarioExtraPage = () => <Gate><ExtraScreen /></Gate>;
function ExtraScreen() {
  const enabled = usePaymentsEnabled();
  const nav = useNavigate();
  const [rows, setRows] = useState<ExtraRow[]>([]);
  const [sel, setSel] = useState<{ id: string; number: number; status: string; can: { decide: boolean; decideReasons: string[] } } | null>(null);
  const [formats, setFormats] = useState<Array<{ id: string; name: string; versions: Array<{ status: string }> }>>([]);
  const [f, setF] = useState({ formatId: '', paymentDate: '' });
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => { api.get<ExtraRow[]>('/honorarios/extra').then(setRows).catch((e) => setError(msg(e))); }, []);
  useEffect(() => { load(); api.get<typeof formats>('/bank-payments/formats').then(setFormats).catch(() => setFormats([])); }, [load]);
  const open = (id: string) => api.get<NonNullable<typeof sel>>(`/honorarios/extra/${id}`).then(setSel).catch((e) => setError(msg(e)));
  const decide = async (decision: string) => { setError(null); try { await api.post(`/honorarios/extra/${sel!.id}/decision`, { decision, comment }); await open(sel!.id); load(); } catch (e) { setError(msg(e)); } };
  const lot = async () => { setError(null); try { const b = await api.post<{ id: string }>('/bank-payments/batches', { sourceType: 'HONORARIOS', sourceId: sel!.id, ...f }); nav(`/bank-payments/${b.id}`); } catch (e) { setError(msg(e)); } };
  return (
    <div>
      <div className="page-header"><h1>Pagos extraordinarios de honorarios</h1></div><Tabs /><PaymentsNotice />
      <p className="hint">Se solicitan desde el honorario habilitado. Requieren dos autorizaciones y se pagan por lote bancario; el proceso mensual ya no los incluye.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <table className="table"><thead><tr><th>N°</th><th>Persona</th><th>Período</th><th>Líquido</th><th>Motivo</th><th>Estado</th><th></th></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td>{r.number}</td><td>{r.person}</td><td>{r.periodKey}</td><td>{clp(r.net)}</td><td>{r.reason}</td><td>{r.status}</td><td><button className="secondary" onClick={() => open(r.id)}>Abrir</button></td></tr>)}{!rows.length && <tr><td colSpan={7} className="empty">Sin solicitudes.</td></tr>}</tbody></table>
      {sel && <div className="card"><h3>Solicitud N° {sel.number}: {sel.status}</h3>{sel.can.decide ? <><label>Comentario<textarea value={comment} onChange={(e) => setComment(e.target.value)} /></label><div className="row-actions"><button onClick={() => decide('APROBAR')}>Autorizar</button><button className="secondary" onClick={() => decide('RECHAZAR')}>Rechazar</button></div></> : <p className="hint">{sel.can.decideReasons.join('; ')}</p>}
        {sel.status === 'APROBADO' && !enabled && <BlockedPayment label="Generar lote bancario" />}{sel.status === 'APROBADO' && enabled && <div className="form-grid">{!formats.some((x) => x.versions.some((y) => y.status === 'VIGENTE')) && <p className="hint">No hay formatos bancarios publicados.</p>}<label>Formato bancario<select value={f.formatId} onChange={(e) => setF({ ...f, formatId: e.target.value })}><option value="">Seleccione</option>{formats.filter((x) => x.versions.some((y) => y.status === 'VIGENTE')).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label><label>Fecha de pago<input type="date" value={f.paymentDate} onChange={(e) => setF({ ...f, paymentDate: e.target.value })} /></label><div className="form-actions"><button disabled={!f.formatId || !f.paymentDate} onClick={lot}>Generar lote bancario</button></div></div>}</div>}
    </div>
  );
}

function MinisterAuthorizations({ legalEntityId }: { legalEntityId: string }) {
  const [rows, setRows] = useState<Array<{ id: string; name: string; rut: string | null; validFrom: string; validTo: string | null; instrument: string; status: string }>>([]);
  const [cand, setCand] = useState<Minister[]>([]);
  const [f, setF] = useState({ employeeId: '', validFrom: new Date().toISOString().slice(0, 10), validTo: '', instrument: '' });
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => { api.get<typeof rows>(`/honorarios/minister-authorizations/${legalEntityId}`).then(setRows).catch((e) => setError(msg(e))); api.get<Minister[]>(`/honorarios/ministers?legalEntityId=${legalEntityId}&candidates=true`).then(setCand).catch(() => setCand([])); }, [legalEntityId]);
  useEffect(load, [load]);
  const act = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); load(); } catch (e) { setError(msg(e)); } };
  return <div className="card"><h3>Ministros de fe autorizados</h3>{error && <p className="error" role="alert">{error}</p>}<table className="table compact"><thead><tr><th>Funcionario</th><th>Vigencia</th><th>Instrumento</th><th>Estado</th><th></th></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td>{r.name} ({r.rut})</td><td>{d10(r.validFrom)} a {r.validTo ? d10(r.validTo) : 'indefinida'}</td><td>{r.instrument}</td><td>{r.status}</td><td>{r.status === 'ACTIVA' && <button className="secondary" onClick={() => { const reason = window.prompt('Motivo'); if (reason) void act(() => api.post(`/honorarios/minister-authorizations/${r.id}/revoke`, { reason })); }}>Revocar autorización</button>}</td></tr>)}{!rows.length && <tr><td colSpan={5} className="empty">Sin autorizaciones.</td></tr>}</tbody></table>
    <div className="form-grid"><label>Funcionario con contrato vigente<SearchSelect value={f.employeeId} onChange={(e) => setF({ ...f, employeeId: e.target.value })}><option value="">Seleccione</option>{cand.map((x) => <option key={x.employeeId} value={x.employeeId}>{x.rut} · {x.name} · {x.cargo}</option>)}</SearchSelect></label><label>Desde<input type="date" value={f.validFrom} onChange={(e) => setF({ ...f, validFrom: e.target.value })} /></label><label>Hasta (opcional)<input type="date" value={f.validTo} onChange={(e) => setF({ ...f, validTo: e.target.value })} /></label><label>Instrumento de autorización<input value={f.instrument} onChange={(e) => setF({ ...f, instrument: e.target.value })} /></label><div className="form-actions"><button disabled={!f.employeeId || f.instrument.length < 5} onClick={() => act(() => api.post('/honorarios/minister-authorizations', { ...f, legalEntityId, validTo: f.validTo || undefined }))}>Autorizar</button></div></div></div>;
}

type Holders = { users: Array<{ id: string; email: string; hasRut: boolean; legalEntityIds: string[] }>; functions: Array<{ key: string; label: string; permission: string; holders: Array<{ id: string; email: string; legalEntityIds: string[] }> }> };
/** Asigna y revoca por el servicio de roles de Seguridad: mismas reglas, incompatibilidades y bitácora. */
function RoleHolders() {
  const [d, setD] = useState<Holders | null>(null);
  const [pick, setPick] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  useEffect(() => { api.get<Holders>('/honorarios/role-holders').then(setD).catch((e) => { if (e instanceof ApiError && e.status === 403) setDenied(true); else setError(msg(e)); }); }, []);
  const change = async (userId: string, fn: string, grant: boolean) => { setError(null); try { setD(await api.post<Holders>('/honorarios/role-holders', { userId, fn, grant })); setPick((p) => ({ ...p, [fn]: '' })); } catch (e) { setError(msg(e)); } };
  if (denied) return <p className="hint">La administración de responsables requiere el permiso de Seguridad.</p>;
  if (!d) return error ? <p className="error" role="alert">{error}</p> : null;
  return <div className="card"><h3>Responsables de Honorarios</h3>{error && <p className="error" role="alert">{error}</p>}{d.functions.map((f) => <div key={f.key}><h4>{f.label}</h4><table className="table compact"><thead><tr><th>Usuario</th><th>Empresas</th><th></th></tr></thead><tbody>{f.holders.map((h) => <tr key={h.id}><td>{h.email}</td><td>{h.legalEntityIds.length || 'Sin empresa asignada'}</td><td><button className="secondary" onClick={() => change(h.id, f.key, false)}>Revocar</button></td></tr>)}{!f.holders.length && <tr><td colSpan={3} className="empty">Sin responsables.</td></tr>}</tbody></table><label>Asignar {f.label.toLowerCase()}<select value={pick[f.key] ?? ''} onChange={(e) => setPick({ ...pick, [f.key]: e.target.value })}><option value="">Seleccione</option>{d.users.filter((u) => u.hasRut && !f.holders.some((h) => h.id === u.id)).map((u) => <option key={u.id} value={u.id}>{u.email}</option>)}</select></label><button disabled={!pick[f.key]} onClick={() => change(pick[f.key], f.key, true)}>Asignar</button></div>)}</div>;
}

export const HonorarioConfigPage = () => <Gate><ConfigScreen /></Gate>;
function ConfigScreen() {
  const entities = useEntities();
  const [le, setLe] = useState('');
  const [c, setC] = useState({ paymentDay: 5, nonBusiness: 'MISMO_DIA', revalidationDays: 5, multiCostCenter: false, multiCostRule: '' });
  const [year, setYear] = useState(new Date().getFullYear() + 1);
  const [dj, setDj] = useState<{ note: string; rows: Array<{ rut: string | null; name: string; totalGross: string; totalRetention: string }> } | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (le) api.get<typeof c & { multiCostRule: string | null }>(`/honorarios/config/${le}`).then((x) => setC({ paymentDay: x.paymentDay, nonBusiness: x.nonBusiness, revalidationDays: x.revalidationDays, multiCostCenter: !!x.multiCostCenter, multiCostRule: x.multiCostRule ?? '' })).catch((e) => setError(msg(e))); }, [le]);
  return (
    <div>
      <div className="page-header"><h1>Configuración de honorarios</h1></div><Tabs />
      {error && <p className="error" role="alert">{error}</p>}{info && <p className="success">{info}</p>}
      <div className="card form-grid"><label>Empresa<select value={le} onChange={(e) => setLe(e.target.value)}><option value="">Seleccione</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label><label>Día de pago (mes siguiente)<input type="number" min={1} max={28} value={c.paymentDay} onChange={(e) => setC({ ...c, paymentDay: Number(e.target.value) })} /></label><label>Si cae en día inhábil<select value={c.nonBusiness} onChange={(e) => setC({ ...c, nonBusiness: e.target.value })}><option value="MISMO_DIA">Mantener la fecha</option><option value="ANTERIOR">Día hábil anterior</option><option value="SIGUIENTE">Día hábil siguiente</option></select></label><label>Días de validez de la verificación SII<input type="number" min={0} max={30} value={c.revalidationDays} onChange={(e) => setC({ ...c, revalidationDays: Number(e.target.value) })} /></label><label>Permitir varios centros de costos<input type="checkbox" checked={c.multiCostCenter} onChange={(e) => setC({ ...c, multiCostCenter: e.target.checked })} /></label><label>Regla expresa<input value={c.multiCostRule} onChange={(e) => setC({ ...c, multiCostRule: e.target.value })} /></label><div className="form-actions"><button disabled={!le} onClick={async () => { setError(null); try { await api.put('/honorarios/config', { legalEntityId: le, ...c }); setInfo('Configuración guardada'); } catch (e) { setError(msg(e)); } }}>Guardar</button></div></div>
      <p className="hint">La tasa de retención se administra en Parámetros legales (RETENCION_HONORARIOS), con su fuente y vigencia.</p>
      {le && <MinisterAuthorizations legalEntityId={le} />}
      <RoleHolders />
      <div className="card"><h3>Información para DJ 1879</h3><label>Año tributario<input type="number" value={year} onChange={(e) => setYear(Number(e.target.value))} /></label><button disabled={!le} onClick={async () => { setError(null); try { setDj(await api.get(`/honorarios/dj1879/${le}/${year}`)); } catch (e) { setError(msg(e)); } }}>Consultar</button>{dj && <><p className="hint">{dj.note}</p><table className="table compact"><thead><tr><th>RUN</th><th>Nombre</th><th>Bruto pagado</th><th>Retención</th></tr></thead><tbody>{dj.rows.map((r, i) => <tr key={i}><td>{r.rut}</td><td>{r.name}</td><td>{clp(r.totalGross)}</td><td>{clp(r.totalRetention)}</td></tr>)}{!dj.rows.length && <tr><td colSpan={4} className="empty">Sin pagos en el año.</td></tr>}</tbody></table></>}</div>
    </div>
  );
}
