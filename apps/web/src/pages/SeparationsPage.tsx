import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api/client';
import { PersonSearch, type PersonHit } from '../components/PersonSearch';
import { SearchSelect } from '../components/SearchSelect';
import { downloadFile, upload as sendFile } from './familyAllowanceShared';

const BASE = '/separations';
const clp = (n: string | number | null | undefined) => (n === null || n === undefined ? '—' : `$${Math.round(Number(n)).toLocaleString('es-CL')}`);
const day = (d: string | null | undefined) => (d ? d.slice(0, 10) : '—');
const msg = (e: unknown) => (e as { message?: string })?.message ?? 'No fue posible completar la operación';
const STATUS: Record<string, string> = { SOLICITADO: 'Solicitado', EN_REVISION: 'En revisión', OBSERVADO: 'Observado', APROBADO: 'Aprobado', RECHAZADO: 'Rechazado', NOTIFICADO: 'Notificado', EN_CALCULO: 'En cálculo', PENDIENTE_RATIFICACION: 'Pendiente de ratificación', RATIFICADO: 'Ratificado', EN_PAGO: 'En pago', CONCILIADO: 'Conciliado', CERRADO: 'Cerrado', JUDICIALIZADO: 'Judicializado' };

type Line = { code: string; group: string; name: string; amount: string; legalBasis: string; tax: string; formula: string };
type Result = { lines: Line[]; totals: Record<string, string>; blocks: string[]; notes: string[]; bases: Record<string, string> };
type Case = { id: string; number: number; legalEntityId: string; employeeId: string; regime: string; causeCode: string; status: string; cycle: number; proposedEnd: string; hiredOn: string; establishment: string | null; grounds: string; employee?: { firstName: string; lastName: string; rut: string } | null };
type Payment = { id: string; number: number; caseId: string; caseNumber?: number; kind: string; method: string; installment: number; dueDate: string | null; amount: string; paidAmount: string; conciliatedAmount: string; balance: string; status: string; accountMask: string | null; movements: Array<{ id: string; kind: string; operationId: string | null }> };
type Detail = Case & { controls: Array<{ id: string; code: string; outcome: string; detail: string | null; automatic: boolean; reviewedBy: string | null }>; events: Array<{ id: string; action: string; fromStatus: string | null; toStatus: string | null; performedBy: string; performedAt: string; cycle: number }>; approvals: Array<{ id: string; stage: string; cycle: number; levelName: string; decision: string; userEmail: string }>; tasks: Array<{ id: string; kind: string; cycle: number; dueDate: string | null; status: string; externalRef: string | null }>; calculations: Array<{ id: string; number: number; kind: string; cycle: number; sha256: string; result: Result; createdAt: string }>; pensions: Array<{ id: string; institution: string; periodKey: string; state: string }>; retentions: Array<{ id: string; orderId: string; component: string; amount: string }>; ratifications: Array<{ id: string; mode: string; result: string; reference: string; ratifiedOn: string }>; documents: Array<{ id: string; kind: string; documentId: string; version: number; sha256: string }>; payments: Payment[] };

function useLoad<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => { if (!path) return; setError(null); api.get<T>(path).then(setData).catch((e) => setError(msg(e))); }, [path]);
  useEffect(reload, [reload]);
  return { data, error, reload };
}
function useAction(after: () => void) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); setError(null); try { await fn(); after(); } catch (e) { setError(msg(e)); } finally { setBusy(false); } };
  return { error, busy, run };
}
const Err = ({ text }: { text: string | null }) => (text ? <p className="error" role="alert">{text}</p> : null);
const fields = (e: FormEvent<HTMLFormElement>) => Object.fromEntries([...new FormData(e.currentTarget)].filter(([, v]) => typeof v === 'string' && v.trim() !== '')) as Record<string, string>;
const fileOf = (e: FormEvent<HTMLFormElement>) => new FormData(e.currentTarget).get('file') as File | null;
const post = (path: string, body: Record<string, string>, file: File | null) => { if (!file || !file.size) return api.post(path, body); const f = new FormData(); f.append('file', file); for (const [k, v] of Object.entries(body)) if (k !== 'file') f.append(k, v); return sendFile(path, f); };
const Page = ({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) => <div><div className="page-header"><h1>{title}</h1></div>{hint && <p className="hint">{hint}</p>}{children}</div>;

function CasesTable({ query = '', link = 'detalle' }: { query?: string; link?: string }) {
  const { data, error } = useLoad<Case[]>(`${BASE}/cases${query}`);
  return <><Err text={error} /><table className="table"><thead><tr><th>N.°</th><th>Colaborador</th><th>Régimen</th><th>Causal</th><th>Término</th><th>Estado</th><th></th></tr></thead><tbody>{(data ?? []).map((c) => <tr key={c.id}><td>{c.number}</td><td>{c.employee ? `${c.employee.firstName} ${c.employee.lastName}` : c.employeeId}</td><td>{c.regime}</td><td>{c.causeCode}</td><td>{day(c.proposedEnd)}</td><td>{STATUS[c.status]}</td><td><Link to={`/separations/${link}/${c.id}`}>Abrir</Link></td></tr>)}{data && !data.length && <tr><td colSpan={7}>Sin expedientes</td></tr>}</tbody></table></>;
}

export function SeparationRequestsPage({ employeeId }: { employeeId?: string } = {}) {
  const [person, setPerson] = useState<PersonHit | null>(null);
  const emp = employeeId ?? person?.id ?? '';
  const { data: contracts } = useLoad<Array<{ id: string; contractNumber: string; legalEntityId: string; startDate: string; endDate: string | null; legalEntity?: { name: string } }>>(emp ? `/contracts?employeeId=${emp}` : null);
  const [contractId, setContractId] = useState('');
  const contract = (contracts ?? []).find((k) => k.id === contractId) ?? (contracts ?? [])[0];
  const { data: matrix } = useLoad<{ rules: Array<{ code: string; regime: string; title: string; category: string; status: string }> }>(`${BASE}/matrix`);
  const [created, setCreated] = useState<string | null>(null);
  const [establishment, setEstablishment] = useState('');
  const { data: places } = useLoad<Array<{ id: string; name: string }>>('/position-catalogs/WORKPLACE');
  const { error, busy, run } = useAction(() => undefined);
  const submit = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); if (!emp || !contract) return; const b = fields(e); run(async () => setCreated((await api.post<{ id: string }>(`${BASE}/cases`, { ...b, employeeId: emp, contractId: contract.id, legalEntityId: contract.legalEntityId })).id)); };
  return <Page title="Solicitudes de Desvinculación" hint="El expediente no autoriza nada por sí solo: requiere controles, matriz normativa validada y dos niveles de aprobación.">
    {!employeeId && <CasesTable />}
    {created ? <div className="card"><p>Expediente creado.</p><Link to={`/separations/detalle/${created}`}>Abrir expediente</Link></div> :
      <form className="card form-grid" onSubmit={submit}><h3>Nueva solicitud</h3>
        {!employeeId && <PersonSearch label="Colaborador" value={person} onChange={(p) => { setPerson(p); setContractId(''); }} required />}
        {emp && <label>Contrato<select value={contract?.id ?? ''} onChange={(e) => setContractId(e.target.value)} required>{(contracts ?? []).map((k) => <option key={k.id} value={k.id}>{k.contractNumber} · {k.legalEntity?.name ?? ''} · desde {day(k.startDate)}{k.endDate ? ` hasta ${day(k.endDate)}` : ''}</option>)}</select></label>}
        {emp && contracts && !contracts.length && <p className="hint">La persona no tiene contratos registrados.</p>}
        <label>Establecimiento<SearchSelect name="establishment" value={establishment} onChange={(e) => setEstablishment(e.target.value)}><option value="">Sin establecimiento</option>{(places ?? []).map((p) => <option key={p.id} value={p.name}>{p.name}</option>)}</SearchSelect></label>
        <label>Causal<select name="causeCode" required>{(matrix?.rules ?? []).filter((r) => r.category === 'CAUSAL').map((r) => <option key={r.code + r.regime} value={r.code.replace('CAUSAL:', '')}>{r.regime} · {r.title}{r.status !== 'VALIDADA' ? ' (por validar)' : ''}</option>)}</select></label>
        <label>Fecha propuesta de término<input type="date" name="proposedEnd" required /></label>
        <label>Antigüedad reconocida desde<input type="date" name="recognizedFrom" /></label>
        <label>Hechos y fundamentos<textarea name="grounds" required minLength={1} /></label>
        <label>Observaciones jurídicas<textarea name="legalNotes" /></label>
        <Err text={error} /><button className="btn" disabled={busy || !emp || !contract}>Crear expediente</button></form>}
  </Page>;
}

export function SeparationDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { data: c, error, reload } = useLoad<Detail>(`${BASE}/cases/${id}`);
  const { error: e2, busy, run } = useAction(reload);
  if (!c) return <p>{error ?? 'Cargando…'}</p>;
  const act = (path: string, body: Record<string, string> = {}, file: File | null = null) => run(() => post(`${BASE}${path}`, body, file));
  const ask = (label: string) => window.prompt(label) ?? '';
  const last = c.calculations.find((x) => x.cycle === c.cycle);
  return <Page title={`Expediente ${c.number} · ${STATUS[c.status]}`}>
    <Err text={error ?? e2} />
    <div className="card"><p>{c.employee ? `${c.employee.firstName} ${c.employee.lastName} · RUN ${c.employee.rut}` : c.employeeId} · {c.regime} · Causal {c.causeCode} · Ingreso {day(c.hiredOn)} · Término {day(c.proposedEnd)} · Ciclo de aprobación {c.cycle}</p><p>{c.grounds}</p>
      <div>{c.status === 'SOLICITADO' && <button className="btn" disabled={busy} onClick={() => act(`/cases/${c.id}/submit`)}>Enviar a revisión</button>} {c.status === 'OBSERVADO' && <button className="btn" disabled={busy} onClick={() => act(`/cases/${c.id}/review`)}>Reingresar</button>} {['EN_REVISION', 'EN_CALCULO'].includes(c.status) && ['APROBAR', 'OBSERVAR', 'RECHAZAR'].map((d) => <button key={d} className="btn" disabled={busy} onClick={() => act(`/cases/${c.id}/decide/${c.status === 'EN_REVISION' ? 'SOLICITUD' : 'CALCULO'}`, { decision: d, comment: ask('Comentario') })}>{d.toLowerCase()}</button>)} {!['CERRADO', 'RECHAZADO', 'JUDICIALIZADO'].includes(c.status) && <button className="btn" disabled={busy} onClick={() => { const reason = ask('Fundamento (mínimo 10 caracteres)'); if (reason) act(`/cases/${c.id}/judicialize`, { reason }); }}>Judicializado</button>} {['CONCILIADO', 'EN_PAGO', 'JUDICIALIZADO'].includes(c.status) && <button className="btn" disabled={busy} onClick={() => act(`/cases/${c.id}/close`, c.status === 'CONCILIADO' ? {} : { reason: ask('Estado excepcional y responsabilidad (mínimo 20 caracteres)') })}>Cerrar expediente</button>}</div></div>
    <div className="card"><h3>Controles previos</h3><table className="table"><tbody>{c.controls.map((k) => <tr key={k.id}><td>{k.code}</td><td><strong>{k.outcome}</strong></td><td>{k.detail}</td><td>{k.automatic ? 'Automático' : ''} {k.reviewedBy ?? ''}</td><td><form onSubmit={(e) => { e.preventDefault(); act(`/cases/${c.id}/controls/${k.code}`, fields(e), fileOf(e)); }}><select name="outcome">{['OK', 'ALERTA', 'BLOQUEA'].map((o) => <option key={o}>{o}</option>)}</select><input name="detail" placeholder="Fundamento" required /><input type="file" name="file" aria-label="Respaldo" /><button className="btn" disabled={busy}>Registrar</button></form></td></tr>)}</tbody></table></div>
    <div className="card"><h3>Aprobaciones</h3><table className="table"><tbody>{c.approvals.map((a) => <tr key={a.id}><td>{a.stage}</td><td>Ciclo {a.cycle}</td><td>{a.levelName}</td><td>{a.decision}</td><td>{a.userEmail}</td></tr>)}</tbody></table>
      <form className="form-grid" onSubmit={(e) => { e.preventDefault(); act(`/cases/${c.id}/change`, fields(e)); }}><h4>Cambiar causal, fecha o fundamentos (exige nueva aprobación)</h4><label>Causal<input name="causeCode" /></label><label>Término<input type="date" name="proposedEnd" /></label><label>Fundamentos<input name="grounds" /></label><label>Motivo<input name="reason" required /></label><button className="btn" disabled={busy}>Registrar cambio</button></form></div>
    <div className="card"><h3>Documentos</h3><ul>{c.documents.map((d) => <li key={d.id}>{d.kind} v{d.version} · {d.sha256.slice(0, 12)}… <button className="btn" onClick={() => downloadFile(`${BASE}/documents/${d.documentId}/pdf`, `${d.kind}.pdf`)}>Descargar</button></li>)}</ul></div>
    {last && <CalcView calc={last} />}
    <div className="card"><h3>Trazabilidad</h3><table className="table"><tbody>{c.events.map((e) => <tr key={e.id}><td>{e.performedAt.slice(0, 19).replace('T', ' ')}</td><td>{e.action}</td><td>{e.fromStatus ?? ''}{e.toStatus ? ` → ${e.toStatus}` : ''}</td><td>Ciclo {e.cycle}</td><td>{e.performedBy}</td></tr>)}</tbody></table></div>
    <p><Link to={`/separations/evaluacion/${c.id}`}>Evaluación legal y previsional</Link> · <Link to={`/separations/calculo/${c.id}`}>Cálculo</Link> · <Link to={`/separations/cartas/${c.id}`}>Cartas</Link> · <Link to={`/separations/ratificacion/${c.id}`}>Ratificación</Link></p>
  </Page>;
}

function CalcView({ calc }: { calc: { number: number; kind: string; sha256: string; result: Result } }) {
  const r = calc.result;
  return <div className="card"><h3>Cálculo {calc.number} · {calc.kind}</h3>{!!r.blocks.length && <div className="error"><strong>Bloqueos para el definitivo:</strong><ul>{r.blocks.map((b) => <li key={b}>{b}</li>)}</ul></div>}{!!r.notes.length && <ul className="hint">{r.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
    <table className="table"><thead><tr><th>Grupo</th><th>Concepto</th><th>Monto</th><th>Fundamento</th><th>Tratamiento</th><th>Fórmula</th></tr></thead><tbody>{r.lines.map((l) => <tr key={l.code}><td>{l.group}</td><td>{l.name}</td><td>{clp(l.amount)}</td><td>{l.legalBasis}</td><td>{l.tax}</td><td>{l.formula}</td></tr>)}</tbody></table>
    <p>Remuneraciones {clp(r.totals.remuneraciones)} · Indemnizaciones {clp(r.totals.indemnizaciones)} · Feriado {clp(r.totals.feriado)} · Descuentos {clp(r.totals.descuentos)} · Retenciones {clp(r.totals.retenciones)} · <strong>Líquido {clp(r.totals.liquido)}</strong></p><p className="hint">Huella {calc.sha256}</p></div>;
}

function CasePicker({ title, hint, children }: { title: string; hint: string; children: (c: Detail, run: (path: string, body?: Record<string, string>, file?: File | null) => void, busy: boolean) => ReactNode }) {
  const { id } = useParams<{ id?: string }>();
  const { data: c, error, reload } = useLoad<Detail>(id ? `${BASE}/cases/${id}` : null);
  const { error: e2, busy, run } = useAction(reload);
  if (!id) return <Page title={title} hint={hint}><CasesTable link={title === 'Evaluación Legal y Previsional' ? 'evaluacion' : title === 'Simulación y Cálculo de Finiquitos' ? 'calculo' : title === 'Cartas y Notificaciones' ? 'cartas' : 'ratificacion'} /></Page>;
  if (!c) return <p>{error ?? 'Cargando…'}</p>;
  return <Page title={`${title} · expediente ${c.number}`} hint={hint}><Err text={error ?? e2} /><p>{STATUS[c.status]} · {c.regime} · {c.causeCode} · <Link to={`/separations/detalle/${c.id}`}>Expediente</Link></p>{children(c, (path, body = {}, file = null) => run(() => post(`${BASE}${path}`, body, file)), busy)}</Page>;
}

export const SeparationLegalPage = () => <CasePicker title="Evaluación Legal y Previsional" hint="La falta de certificado no prueba deuda: solo se bloquea con cotizaciones declaradas e impagas acreditadas.">{(c, act, busy) => <>
  <div className="card"><h3>Cotizaciones previsionales</h3><table className="table"><tbody>{c.pensions.map((p) => <tr key={p.id}><td>{p.institution}</td><td>{p.periodKey}</td><td><strong>{p.state}</strong></td></tr>)}</tbody></table>
    <form className="form-grid" onSubmit={(e) => { e.preventDefault(); act(`/cases/${c.id}/pensions`, fields(e), fileOf(e)); }}><label>Institución<select name="institution">{['AFP', 'SALUD', 'AFC', 'MUTUAL', 'IPS'].map((x) => <option key={x}>{x}</option>)}</select></label><label>Período<input name="periodKey" placeholder="2026-10" required /></label><label>Declarada<select name="declared"><option value="">—</option><option value="true">Sí</option><option value="false">No</option></select></label><label>Pagada<select name="paid"><option value="">Sin evidencia</option><option value="true">Sí</option><option value="false">No</option></select></label><label>Certificado<input type="file" name="file" /></label><button className="btn" disabled={busy}>Registrar</button></form></div>
  <div className="card"><h3>Retenciones judiciales sobre el finiquito</h3><p className="hint">Determine monto y base por componente según la resolución; no se aplica un porcentaje universal.</p><table className="table"><tbody>{c.retentions.map((r) => <tr key={r.id}><td>{r.component}</td><td>{clp(r.amount)}</td></tr>)}</tbody></table>
    <form className="form-grid" onSubmit={(e) => { e.preventDefault(); act(`/cases/${c.id}/retentions`, fields(e)); }}><OrderSelect employeeId={c.employeeId} /><label>Componente<select name="component">{['INDEMNIZACION', 'REMUNERACION', 'FERIADO'].map((x) => <option key={x}>{x}</option>)}</select></label><label>Monto<input name="amount" required /></label><label>Base legal o judicial<input name="basis" required /></label><button className="btn" disabled={busy}>Registrar</button></form>
    <button className="btn" disabled={busy} onClick={() => act(`/cases/${c.id}/judicial-declaration`)}>Generar declaración sobre retenciones alimenticias</button></div></>}</CasePicker>;

export const SeparationCalcPage = () => <CasePicker title="Simulación y Cálculo de Finiquitos" hint="Cotizaciones e impuesto del mes de término los determina Nómina. Lo pendiente de validación jurídica bloquea el definitivo.">{(c, act, busy) => {
  const send = (kind: string) => (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const b = fields(e); const variable = (b.variableLast3 ?? '').split(/[;,\s]+/).filter(Boolean); act(`/cases/${c.id}/calculate`, { kind, ...(b.fixedMonthly ? { fixedMonthly: b.fixedMonthly } : {}), ...(variable.length ? { variableLast3: variable } : {}), ...(b.afcDecision ? { afcDecision: b.afcDecision } : {}), ...(b.afcCertificateAmount ? { afcCertificateAmount: b.afcCertificateAmount } : {}) } as never); };
  const last = c.calculations[0];
  return <><form className="card form-grid" onSubmit={send('SIMULACION')}><label>Remuneración fija (vacío: contrato)<input name="fixedMonthly" /></label><label>Variable últimos 3 meses (vacío: Nómina)<input name="variableLast3" placeholder="100000; 120000; 90000" /></label><label>Imputación AFC<select name="afcDecision"><option value="">Sin decidir</option><option value="IMPUTA">Imputa</option><option value="NO_IMPUTA">No imputa</option></select></label><label>Monto del certificado AFC<input name="afcCertificateAmount" /></label><button className="btn" disabled={busy}>Simular</button><button className="btn" type="button" disabled={busy} onClick={(e) => { const form = (e.currentTarget as HTMLButtonElement).form!; send('DEFINITIVO')({ preventDefault() {}, currentTarget: form } as unknown as FormEvent<HTMLFormElement>); }}>Cálculo definitivo</button></form>{last && <CalcView calc={last} />}</>;
}}</CasePicker>;

export const SeparationNoticesPage = () => <CasePicker title="Cartas y Notificaciones" hint="Generar un documento no acredita su envío: cada trámite exige comprobante externo, fecha, referencia y responsable.">{(c, act, busy) => <>
  <form className="card form-grid" onSubmit={(e) => { e.preventDefault(); act(`/cases/${c.id}/notice`, fields(e)); }}><label>Aviso entregado el (si corresponde)<input type="date" name="noticeGivenOn" /></label><label>Modalidad ofrecida para el finiquito<select name="settlementMode"><option>Ratificación ante notario</option><option>Ratificación ante inspector del trabajo</option><option>Finiquito electrónico DT</option></select></label><button className="btn" disabled={busy || c.status !== 'APROBADO'}>Generar carta y calendario</button></form>
  <div className="card"><h3>Trámites y vencimientos</h3><table className="table"><thead><tr><th>Trámite</th><th>Vence</th><th>Estado</th><th>Referencia</th><th></th></tr></thead><tbody>{c.tasks.filter((t) => t.cycle === c.cycle).map((t) => <tr key={t.id}><td>{t.kind}</td><td>{day(t.dueDate)}</td><td>{t.status}</td><td>{t.externalRef ?? '—'}</td><td>{t.status === 'PENDIENTE' && <form onSubmit={(e) => { e.preventDefault(); act(`/tasks/${t.id}/register`, fields(e), fileOf(e)); }}><input type="date" name="doneOn" required aria-label="Fecha" /><input name="externalRef" placeholder="N.° de operación o seguimiento" required /><input name="responsible" placeholder="Responsable" required /><input type="file" name="file" required aria-label="Comprobante" /><button className="btn" disabled={busy}>Registrar</button></form>}</td></tr>)}</tbody></table>
    {['NOTIFICADO', 'EN_CALCULO', 'PENDIENTE_RATIFICACION'].includes(c.status) && <button className="btn" disabled={busy} onClick={() => act(`/cases/${c.id}/apply-termination`)}>Aplicar término en el contrato</button>}</div></>}</CasePicker>;

export const SeparationRatificationPage = () => <CasePicker title="Documentos y Ratificación" hint="GPR no actúa como ministro de fe ni como la Dirección del Trabajo: se registra la evidencia de la ratificación.">{(c, act, busy) => <>
  <button className="btn" disabled={busy || c.status !== 'PENDIENTE_RATIFICACION'} onClick={() => act(`/cases/${c.id}/settlement`)}>Generar finiquito PDF</button>
  <form className="card form-grid" onSubmit={(e) => { e.preventDefault(); act(`/cases/${c.id}/ratify`, fields(e), fileOf(e)); }}><h3>Registrar ratificación</h3><label>Modalidad<select name="mode"><option value="PRESENCIAL">A · Presencial ante ministro de fe</option><option value="ELECTRONICA_DT">B · Finiquito electrónico DT</option><option value="EXCEPCION">C · Excepción legal</option></select></label><label>Resultado<select name="result">{['ACEPTADO', 'CON_RESERVA', 'RECHAZADO', 'NO_FIRMADO', 'NO_EXIGIBLE'].map((x) => <option key={x}>{x}</option>)}</select></label><label>Fecha<input type="date" name="ratifiedOn" required /></label><label>Ministro de fe<input name="officerName" /></label><label>Calidad<select name="officerKind"><option value="">—</option><option>NOTARIO</option><option>INSPECTOR_TRABAJO</option><option>OTRO_HABILITADO</option></select></label><label>Oficina<input name="office" /></label><label>Referencia o folio<input name="reference" required /></label><label>Reserva de derechos<input name="reservation" /></label><label>Plazo de pago (electrónico)<input type="date" name="paymentDue" /></label><label>Instrumento o comprobante oficial<input type="file" name="file" required /></label><button className="btn" disabled={busy}>Registrar</button></form>
  <div className="card"><table className="table"><tbody>{c.ratifications.map((r) => <tr key={r.id}><td>{r.mode}</td><td>{r.result}</td><td>{day(r.ratifiedOn)}</td><td>{r.reference}</td></tr>)}</tbody></table></div></>}</CasePicker>;

export function SeparationPaymentsPage() {
  const { data, error, reload } = useLoad<Payment[]>(`${BASE}/payments`);
  const { error: e2, busy, run } = useAction(reload);
  const step = (p: Payment, path: string, label: string) => <button className="btn" disabled={busy} onClick={() => run(() => api.post(`${BASE}/payments/${p.id}/${path}`, {}))}>{label}</button>;
  const pay = (p: Payment) => <form onSubmit={(e) => { e.preventDefault(); run(() => post(`${BASE}/payments/${p.id}/pay`, fields(e), fileOf(e))); }}><input name="amount" defaultValue={p.balance} required aria-label="Monto" /><input type="date" name="paidOn" required aria-label="Fecha" /><input name="operationId" placeholder="N.° de operación" required /><input type="file" name="file" required aria-label="Comprobante" /><button className="btn" disabled={busy}>Registrar pago</button></form>;
  const act = (p: Payment) => p.status === 'PREPARADO' ? step(p, 'review', 'Revisar') : p.status === 'REVISADO' ? step(p, 'authorize', 'Autorizar') : ['AUTORIZADO', 'PARCIAL', 'PAGADO'].includes(p.status) ? <>{p.status !== 'PAGADO' && pay(p)}{p.movements.filter((m) => m.kind === 'PAGO' && !p.movements.some((x) => x.kind === 'CONCILIACION' && x.operationId === m.operationId)).map((m) => <button key={m.id} className="btn" disabled={busy} onClick={() => { const bankAmount = window.prompt(`Importe en cartola de ${m.operationId}`); const evidence = bankAmount ? window.prompt('Referencia de la cartola') : null; if (bankAmount && evidence) run(() => api.post(`${BASE}/payments/${p.id}/conciliate`, { operationId: m.operationId, bankAmount, evidence })); }}>Conciliar {m.operationId}</button>)}{p.status !== 'PAGADO' && <button className="btn" disabled={busy} onClick={() => { const reason = window.prompt('Motivo del rechazo'); if (reason) run(() => api.post(`${BASE}/payments/${p.id}/reject`, { reason })); }}>Rechazado</button>}</> : null;
  const prepare = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const b = fields(e); run(() => api.post(`${BASE}/cases/${b.caseId}/payments`, { method: b.method })); };
  return <Page title="Pagos y Conciliación" hint="GPR no ejecuta transferencias. El dinero del trabajador y el del destinatario judicial se instruyen por separado.">
    <form className="card form-grid" onSubmit={prepare}><CaseSelect /><label>Medio<select name="method"><option>TRANSFERENCIA</option><option>VALE_VISTA</option><option>OTRO</option></select></label><button className="btn" disabled={busy}>Preparar pagos</button></form><Err text={error ?? e2} />
    <table className="table"><thead><tr><th>Pago</th><th>Expediente</th><th>Tipo</th><th>Cuota</th><th>Monto</th><th>Pagado</th><th>Conciliado</th><th>Saldo</th><th>Estado</th><th></th></tr></thead><tbody>{(data ?? []).map((p) => <tr key={p.id}><td>{p.number}</td><td>{p.caseNumber}</td><td>{p.kind}{p.accountMask ? ` ${p.accountMask}` : ''}</td><td>{p.installment} {day(p.dueDate)}</td><td>{clp(p.amount)}</td><td>{clp(p.paidAmount)}</td><td>{clp(p.conciliatedAmount)}</td><td>{clp(p.balance)}</td><td>{p.status}</td><td>{act(p)}</td></tr>)}</tbody></table></Page>;
}

export function SeparationAuditPage() {
  const [q, setQ] = useState('');
  const { data: report } = useLoad<{ items: Array<{ id: string; number: number; regime: string; cause: string; status: string; end: string; net: number; paid: number; basis: string }>; provision: { certain: number; simulated: number; contingent: number }; accountingNote: string }>(`${BASE}/report${q}`);
  const { data: runs, reload } = useLoad<Array<{ id: string; ranAt: string; findingsCount: number; sha256: string; findings: Array<{ severity: string; title: string; detail: string; recommendation: string }> }>>(`${BASE}/audit/runs`);
  const { data: matrix, reload: reloadMatrix } = useLoad<{ rules: Array<{ id: string; code: string; regime: string; category: string; title: string; article: string; source: string; status: string; notes: string | null }>; regimes: Array<{ regime: string; active: boolean }> }>(`${BASE}/matrix`);
  const { error, busy, run } = useAction(() => { reload(); reloadMatrix(); });
  const filter = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const p = new URLSearchParams(fields(e)).toString(); setQ(p ? `?${p}` : ''); };
  const last = runs?.[0];
  return <Page title="Auditoría e Informes" hint="El Agente Auditor identifica y comunica; no modifica cálculos ni autoriza pagos.">
    <Err text={error} />
    <form className="card form-grid" onSubmit={filter}><label>Régimen<input name="regime" /></label><label>Causal<input name="cause" /></label><label>Estado<select name="status"><option value="">Todos</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label><label>Establecimiento<input name="establishment" /></label><label>Centro de costos<input name="costCenterId" /></label><label>Término desde<input type="date" name="from" /></label><label>hasta<input type="date" name="to" /></label><button className="btn">Filtrar</button></form>
    {report && <div className="card"><h3>Provisión y costo de desvinculaciones</h3><p>Obligaciones ciertas {clp(report.provision.certain)} · Simulaciones {clp(report.provision.simulated)} · Contingencias {clp(report.provision.contingent)}</p><p className="hint">{report.accountingNote}</p><table className="table"><thead><tr><th>N.°</th><th>Régimen</th><th>Causal</th><th>Término</th><th>Estado</th><th>Base</th><th>Líquido</th><th>Pagado</th></tr></thead><tbody>{report.items.map((i) => <tr key={i.id}><td>{i.number}</td><td>{i.regime}</td><td>{i.cause}</td><td>{i.end}</td><td>{STATUS[i.status]}</td><td>{i.basis}</td><td>{clp(i.net)}</td><td>{clp(i.paid)}</td></tr>)}</tbody></table></div>}
    <div className="card"><h3>Agente Auditor</h3><button className="btn" disabled={busy} onClick={() => run(() => api.post(`${BASE}/audit/run`, {}))}>Ejecutar</button>{last && <><p>{last.ranAt.slice(0, 16).replace('T', ' ')} · {last.findingsCount} hallazgo(s) · {last.sha256.slice(0, 16)}…</p><table className="table"><tbody>{last.findings.map((f, i) => <tr key={i}><td>{f.severity}</td><td>{f.title}</td><td>{f.detail}</td><td>{f.recommendation}</td></tr>)}</tbody></table></>}</div>
    <div className="card"><h3>Matriz normativa</h3><p>{(matrix?.regimes ?? []).map((r) => `${r.regime}: ${r.active ? 'activo' : 'inactivo'}`).join(' · ')}</p><table className="table"><thead><tr><th>Régimen</th><th>Código</th><th>Regla</th><th>Artículo</th><th>Fuente</th><th>Estado</th><th></th></tr></thead><tbody>{(matrix?.rules ?? []).map((r) => <tr key={r.id}><td>{r.regime}</td><td>{r.code}</td><td>{r.title}{r.notes ? <small> · {r.notes}</small> : null}</td><td>{r.article}</td><td>{r.source}</td><td>{r.status}</td><td>{r.status === 'POR_VALIDAR' && <button className="btn" disabled={busy} onClick={() => { const evidence = window.prompt('Respaldo de la validación jurídica'); if (evidence) run(() => api.post(`${BASE}/matrix/${r.id}/validate`, { evidence })); }}>Validar</button>}</td></tr>)}</tbody></table></div>
  </Page>;
}

/** Obligaciones judiciales vigentes de la persona del expediente (sin identificadores manuales). */
function OrderSelect({ employeeId }: { employeeId: string }) {
  const { data } = useLoad<Array<{ id: string; number: number; type: string; court: string; rit: string | null; ruc: string | null }>>(`/judicial-retentions/orders?employeeId=${employeeId}&status=VIGENTE`);
  return <label>Obligación vigente<select name="orderId" required>{(data ?? []).map((o) => <option key={o.id} value={o.id}>RJ-{o.number} · {o.type} · {o.court} · {o.rit ?? o.ruc}</option>)}</select>{data && !data.length && <small className="hint"> Sin obligaciones vigentes</small>}</label>;
}
/** Expedientes listos para pago, identificados por número y colaborador. */
function CaseSelect() {
  const { data } = useLoad<Case[]>(`${BASE}/cases`);
  const ready = (data ?? []).filter((c) => ['RATIFICADO', 'EN_PAGO'].includes(c.status));
  return <label>Expediente<select name="caseId" required>{ready.map((c) => <option key={c.id} value={c.id}>{c.number} · {c.employee ? `${c.employee.firstName} ${c.employee.lastName} · ${c.employee.rut}` : ''} · {STATUS[c.status]}</option>)}</select>{data && !ready.length && <small className="hint"> Sin expedientes ratificados</small>}</label>;
}

/** Pestaña de la Ficha del Colaborador. */
export function SeparationTab({ employeeId }: { employeeId: string }) { return <div><CasesTable query={`?employeeId=${employeeId}`} /><SeparationRequestsPage employeeId={employeeId} /></div>; }
