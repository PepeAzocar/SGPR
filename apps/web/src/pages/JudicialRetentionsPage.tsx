import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api/client';
import { upload as sendFile } from './familyAllowanceShared';

const BASE = '/judicial-retentions';
const clp = (n: string | number | null | undefined) => (n === null || n === undefined ? '—' : `$${Math.round(Number(n)).toLocaleString('es-CL')}`);
const day = (d: string | null | undefined) => (d ? d.slice(0, 10) : '—');
const msg = (e: unknown) => (e as { message?: string })?.message ?? 'No fue posible completar la operación';
const TYPE: Record<string, string> = { PENSION_ALIMENTOS: 'Pensión de alimentos', EMBARGO: 'Embargo', OTRA: 'Otra orden judicial' };
const STATUS: Record<string, string> = { RECIBIDA: 'Recibida', OBSERVADA: 'Observada', VALIDADA: 'Validada', VIGENTE: 'Vigente', PENDIENTE_ACLARACION: 'Pendiente de aclaración', SUSPENDIDA: 'Suspendida', SUSTITUIDA: 'Sustituida', FINALIZADA: 'Finalizada' };
const MODALITY: Record<string, string> = { MONTO_FIJO: 'Monto fijo', UTM: 'Cantidad en UTM', PORCENTAJE_RENTA: '% de renta definida', PORCENTAJE_LIQUIDO: '% del líquido definido', CUOTA_EXTRAORDINARIA: 'Cuota o deuda ordenada' };
const KIND: Record<string, string> = { INICIAL: 'Inicial', AUMENTO: 'Aumento', REBAJA: 'Rebaja', NUEVA_RESOLUCION: 'Nueva resolución', SUSPENSION: 'Suspensión', CESE: 'Cese' };
const LEDGER: Record<string, string> = { SIN_DESCUENTO: 'Sin descuento', POR_CONTABILIZAR: 'Por contabilizar', POR_PAGAR: 'Por pagar', PAGO_POR_CONCILIAR: 'Pago por conciliar', CUMPLIDA: 'Pagada y conciliada' };

type Resolution = { id: string; version: number; kind: string; resolutionNumber: string; resolutionDate: string; notificationDate: string; legalEffectDate: string; firstPayrollPeriod: string; validTo: string | null; modality: string | null; value: string | null; baseCode: string | null; documentId: string | null; documentVersion: number | null; documentSha256: string | null; documentVerifiedBy: string | null; status: string; registeredBy: string; approvedBy: string | null };
type Order = { id: string; number: number; legalEntityId: string; employeeId: string; type: string; court: string; rit: string | null; ruc: string | null; status: string; resolutions: Resolution[]; employee?: { rut: string; firstName: string; lastName: string } | null };
type Detail = Order & { payees: Array<{ id: string; holderName: string; accountNumber: string; status: string; registeredBy: string }>; events: Array<{ id: string; action: string; performedBy: string; performedAt: string; fromStatus: string | null; toStatus: string | null }>; applications: Array<{ id: string; periodKey: string; resultType: string; version: number | null; ordered: string | null; applied: string; shortfall: string | null; resultStatus: string }>; payments: Payment[] };
type Payment = { id: string; number: number; orderId: string; periodKey: string; amount: string; status: string; preparedBy: string; bankReference: string | null };
type Ledger = { orderId: string; number: number; type: string; periodKey: string; ordered: string; calculated: string; applied: string; accounted: string; transferred: string; conciliated: string; pending: string; difference: string; status: string };
type Finding = { code: string; severity: string; title: string; detail: string; recommendation: string };
type Run = { id: string; ranAt: string; ranBy: string; findingsCount: number; findings: Finding[]; sha256: string };

function useLoad<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => { setError(null); api.get<T>(path).then(setData).catch((e) => setError(msg(e))); }, [path]);
  useEffect(reload, [reload]);
  return { data, error, reload };
}
const Err = ({ text }: { text: string | null }) => (text ? <p className="error" role="alert">{text}</p> : null);

function useAction(after: () => void) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); setError(null); try { await fn(); after(); } catch (e) { setError(msg(e)); } finally { setBusy(false); } };
  return { error, busy, run };
}
const upload = (path: string, file: File, extra: Record<string, string> = {}) => { const f = new FormData(); f.append('file', file); for (const [k, v] of Object.entries(extra)) f.append(k, v); return sendFile(path, f); };

function OrdersTable({ employeeId }: { employeeId?: string }) {
  const [status, setStatus] = useState('');
  const q = [employeeId ? `employeeId=${employeeId}` : '', status ? `status=${status}` : ''].filter(Boolean).join('&');
  const { data, error } = useLoad<Order[]>(`${BASE}/orders${q ? `?${q}` : ''}`);
  return <div>
    <div className="card"><label>Estado <select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Todos</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label></div>
    <Err text={error} />
    <table className="table"><thead><tr><th>N°</th><th>Colaborador</th><th>Tipo</th><th>Tribunal</th><th>Causa</th><th>Estado</th><th>Versión</th><th></th></tr></thead>
      <tbody>{(data ?? []).map((o) => <tr key={o.id}><td>RJ-{o.number}</td><td>{o.employee ? `${o.employee.firstName} ${o.employee.lastName}` : o.employeeId}</td><td>{TYPE[o.type]}</td><td>{o.court}</td><td>{o.rit ?? o.ruc}</td><td>{STATUS[o.status]}</td><td>{o.resolutions[0]?.version} · {KIND[o.resolutions[0]?.kind]}</td><td><Link to={`/judicial-retentions/expedientes/${o.id}`}>Ver expediente</Link></td></tr>)}
        {data && !data.length && <tr><td colSpan={8}>Sin obligaciones registradas</td></tr>}</tbody></table>
  </div>;
}

function ResolutionFields({ kinds }: { kinds: string[] }) {
  return <div className="form-grid">
    <label>Tipo de resolución<select name="kind" required>{kinds.map((k) => <option key={k} value={k}>{KIND[k]}</option>)}</select></label>
    <label>N° de resolución<input name="resolutionNumber" required maxLength={60} /></label>
    <label>Fecha de resolución<input type="date" name="resolutionDate" required /></label>
    <label>Fecha de notificación<input type="date" name="notificationDate" required /></label>
    <label>Fecha de efectos jurídicos<input type="date" name="legalEffectDate" required /></label>
    <label>Primera aplicación en nómina (AAAA-MM)<input name="firstPayrollPeriod" required pattern="\d{4}-\d{2}" placeholder="2026-12" /></label>
    <label>Vigente hasta (si la resolución lo fija)<input type="date" name="validTo" /></label>
    <label>Modalidad<select name="modality"><option value="">—</option>{Object.entries(MODALITY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
    <label>Valor ordenado<input name="value" inputMode="decimal" placeholder="Pesos, UTM o %" /></label>
    <label>Base de cálculo<select name="baseCode"><option value="">—</option><option value="TOTAL_HABERES">Total de haberes</option><option value="IMPONIBLE">Imponible</option><option value="TRIBUTABLE">Tributable</option></select></label>
    <label>N.° de cuotas<input type="number" min={1} name="installments" /></label>
    <label>Condiciones<input name="conditions" maxLength={1000} /></label>
  </div>;
}
function resolutionOf(f: FormData) {
  const out: Record<string, unknown> = {};
  for (const k of ['kind', 'resolutionNumber', 'resolutionDate', 'notificationDate', 'legalEffectDate', 'firstPayrollPeriod', 'validTo', 'modality', 'value', 'baseCode', 'conditions']) { const v = String(f.get(k) ?? '').trim(); if (v) out[k] = v; }
  const n = String(f.get('installments') ?? ''); if (n) out.installments = Number(n);
  return out;
}

function NewOrder({ employeeId }: { employeeId?: string }) {
  const { data: entities } = useLoad<Array<{ id: string; name: string }>>('/legal-entities');
  const [created, setCreated] = useState<string | null>(null);
  const { error, busy, run } = useAction(() => undefined);
  const submit = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget); run(async () => {
    const o = await api.post<{ id: string; number: number }>(`${BASE}/orders`, { legalEntityId: f.get('legalEntityId'), employeeId: employeeId ?? f.get('employeeId'), type: f.get('type'), court: f.get('court'), rit: String(f.get('rit') ?? '') || undefined, ruc: String(f.get('ruc') ?? '') || undefined, appliesToFees: f.get('appliesToFees') === 'on', resolution: resolutionOf(f) });
    setCreated(o.id);
  }); };
  if (created) return <div className="card"><p>Obligación registrada en estado Recibida.</p><Link to={`/judicial-retentions/expedientes/${created}`}>Adjuntar la resolución judicial</Link></div>;
  return <form className="card" onSubmit={submit}><h3>Registrar obligación</h3><p className="hint">Solo se aceptan órdenes judiciales; una instrucción privada no habilita un descuento.</p>
    <div className="form-grid">
      <label>Empresa<select name="legalEntityId" required>{(entities ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
      {!employeeId && <label>Colaborador (identificador)<input name="employeeId" required /></label>}
      <label>Tipo<select name="type">{Object.entries(TYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <label>Tribunal<input name="court" required minLength={3} maxLength={200} /></label>
      <label>RIT<input name="rit" maxLength={40} /></label><label>RUC<input name="ruc" maxLength={40} /></label>
      <label><input type="checkbox" name="appliesToFees" /> La orden alcanza honorarios</label>
    </div>
    <ResolutionFields kinds={['INICIAL']} /><Err text={error} /><button className="btn" disabled={busy}>Registrar</button></form>;
}

export function JudicialOrdersPage() { return <div><div className="page-header"><h1>Expedientes Judiciales</h1></div><OrdersTable /><NewOrder /></div>; }

export function JudicialResolutionsPage() {
  const { data, error, reload } = useLoad<Order[]>(`${BASE}/orders`);
  const { error: e2, busy, run } = useAction(reload);
  const pending = (data ?? []).flatMap((o) => o.resolutions.filter((r) => r.status === 'REGISTRADA').map((r) => ({ o, r })));
  return <div><div className="page-header"><h1>Órdenes y Resoluciones</h1></div><p className="hint">Una resolución rige solo con documento verificado y aprobación de una persona distinta de quien la registró.</p><Err text={error ?? e2} />
    <table className="table"><thead><tr><th>Obligación</th><th>Resolución</th><th>Tipo</th><th>Efectos</th><th>1.ª nómina</th><th>Respaldo</th><th></th></tr></thead><tbody>{pending.map(({ o, r }) => <tr key={r.id}><td><Link to={`/judicial-retentions/expedientes/${o.id}`}>RJ-{o.number}</Link></td><td>{r.resolutionNumber}</td><td>{KIND[r.kind]}</td><td>{day(r.legalEffectDate)}</td><td>{r.firstPayrollPeriod}</td><td>{!r.documentId ? 'Falta documento' : r.documentVerifiedBy ? 'Verificado' : 'Por verificar'}</td><td>{r.documentId && !r.documentVerifiedBy && <button className="btn" disabled={busy} onClick={() => run(() => api.post(`${BASE}/resolutions/${r.id}/verify`, {}))}>Verificar</button>} {r.documentVerifiedBy && <button className="btn" disabled={busy} onClick={() => run(() => api.post(`${BASE}/resolutions/${r.id}/approve`, {}))}>Aprobar</button>}</td></tr>)}
      {data && !pending.length && <tr><td colSpan={7}>Sin resoluciones pendientes</td></tr>}</tbody></table></div>;
}

export function JudicialOrderPage() {
  const { id } = useParams<{ id: string }>();
  const { data: o, error, reload } = useLoad<Detail>(`${BASE}/orders/${id}`);
  const { error: e2, busy, run } = useAction(reload);
  if (!o) return <p>{error ?? 'Cargando…'}</p>;
  const payee = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); run(() => api.post(`${BASE}/orders/${o.id}/payees`, Object.fromEntries(new FormData(e.currentTarget)))); };
  const addRes = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const body = resolutionOf(new FormData(e.currentTarget)); run(() => api.post(`${BASE}/orders/${o.id}/resolutions`, body)); };
  return <div><div className="page-header"><h1>RJ-{o.number} · {TYPE[o.type]}</h1><Link to="/judicial-retentions/expedientes">Volver</Link></div><Err text={error ?? e2} />
    <div className="card"><p>{o.court} · Causa {o.rit ?? o.ruc} · <strong>{STATUS[o.status]}</strong></p></div>
    <div className="card"><h3>Resoluciones</h3><table className="table"><thead><tr><th>V</th><th>Tipo</th><th>N°</th><th>Resolución</th><th>Notificación</th><th>Efectos</th><th>1.ª nómina</th><th>Modalidad</th><th>Valor</th><th>SHA-256</th><th>Estado</th><th></th></tr></thead><tbody>{o.resolutions.map((r) => <tr key={r.id}><td>{r.version}</td><td>{KIND[r.kind]}</td><td>{r.resolutionNumber}</td><td>{day(r.resolutionDate)}</td><td>{day(r.notificationDate)}</td><td>{day(r.legalEffectDate)}</td><td>{r.firstPayrollPeriod}</td><td>{r.modality ? MODALITY[r.modality] : '—'}</td><td>{r.value ?? '—'}</td><td title={r.documentSha256 ?? ''}>{r.documentSha256 ? `${r.documentSha256.slice(0, 10)}… v${r.documentVersion}` : 'Sin documento'}</td><td>{r.status}</td><td>{r.status === 'REGISTRADA' && <input type="file" aria-label="Adjuntar documento judicial" disabled={busy} onChange={(e) => { const file = e.target.files?.[0]; if (file) run(() => upload(`${BASE}/resolutions/${r.id}/document`, file)); }} />}{r.status === 'REGISTRADA' && r.documentId && !r.documentVerifiedBy && <button className="btn" disabled={busy} onClick={() => run(() => api.post(`${BASE}/resolutions/${r.id}/verify`, {}))}>Verificar</button>}{r.status === 'REGISTRADA' && r.documentVerifiedBy && <button className="btn" disabled={busy} onClick={() => run(() => api.post(`${BASE}/resolutions/${r.id}/approve`, {}))}>Aprobar</button>}</td></tr>)}</tbody></table></div>
    {!['SUSTITUIDA', 'FINALIZADA'].includes(o.status) && <form className="card" onSubmit={addRes}><h3>Registrar modificación judicial</h3><ResolutionFields kinds={['AUMENTO', 'REBAJA', 'NUEVA_RESOLUCION', 'SUSPENSION', 'CESE']} /><button className="btn" disabled={busy}>Registrar</button></form>}
    <div className="card"><h3>Destinatario</h3><table className="table"><thead><tr><th>Titular</th><th>Cuenta</th><th>Estado</th><th>Registró</th><th></th></tr></thead><tbody>{o.payees.map((p) => <tr key={p.id}><td>{p.holderName}</td><td>{p.accountNumber}</td><td>{p.status}</td><td>{p.registeredBy}</td><td>{p.status === 'PENDIENTE' && <button className="btn" disabled={busy} onClick={() => run(() => api.post(`${BASE}/payees/${p.id}/verify`, {}))}>Verificar cuenta</button>}</td></tr>)}</tbody></table>
      <form onSubmit={payee} className="form-grid"><label>Titular<input name="holderName" required /></label><label>RUN titular<input name="holderRut" required /></label><label>Banco (identificador)<input name="bankId" required /></label><label>Tipo de cuenta<input name="accountType" required /></label><label>N.° de cuenta<input name="accountNumber" required /></label><label>Respaldo de la cuenta<input name="evidence" required /></label><button className="btn" disabled={busy}>Registrar cuenta</button></form></div>
    <div className="card"><h3>Aplicaciones en nómina (fotografía inalterable)</h3><table className="table"><thead><tr><th>Período</th><th>Tipo</th><th>Versión</th><th>Ordenado</th><th>Descontado</th><th>No cubierto</th><th>Liquidación</th></tr></thead><tbody>{o.applications.map((a) => <tr key={a.id}><td>{a.periodKey}</td><td>{a.resultType}</td><td>{a.version ?? '—'}</td><td>{clp(a.ordered)}</td><td>{clp(a.applied)}</td><td>{clp(a.shortfall)}</td><td>{a.resultStatus}</td></tr>)}</tbody></table></div>
    <div className="card"><h3>Trazabilidad</h3><table className="table"><tbody>{o.events.map((e) => <tr key={e.id}><td>{e.performedAt.slice(0, 19).replace('T', ' ')}</td><td>{e.action}</td><td>{e.fromStatus ?? ''}{e.toStatus ? ` → ${e.toStatus}` : ''}</td><td>{e.performedBy}</td></tr>)}</tbody></table></div>
  </div>;
}

function LedgerTable({ period, withActions, onDone }: { period: string; withActions?: boolean; onDone?: () => void }) {
  const { data, error, reload } = useLoad<Ledger[]>(`${BASE}/ledger${/^\d{4}-\d{2}$/.test(period) ? `?period=${period}` : ''}`);
  const { error: e2, busy, run } = useAction(() => { reload(); onDone?.(); });
  const accrue = (l: Ledger) => { const debitAccount = window.prompt('Cuenta de débito (Remuneraciones por Pagar)'); const creditAccount = window.prompt('Cuenta de crédito (Retenciones Judiciales por Pagar)'); const evidence = window.prompt('Respaldo del registro'); if (debitAccount && creditAccount && evidence) run(() => api.post(`${BASE}/accruals`, { orderId: l.orderId, periodKey: l.periodKey, debitAccount, creditAccount, evidence })); };
  return <div><Err text={error ?? e2} /><table className="table"><thead><tr><th>Obligación</th><th>Período</th><th>Ordenado</th><th>Calculado</th><th>Descontado</th><th>Contabilizado</th><th>Transferido</th><th>Conciliado</th><th>Saldo</th><th>Estado</th>{withActions && <th></th>}</tr></thead><tbody>{(data ?? []).map((l) => <tr key={`${l.orderId}${l.periodKey}`}><td>RJ-{l.number}</td><td>{l.periodKey}</td><td>{clp(l.ordered)}</td><td>{clp(l.calculated)}</td><td>{clp(l.applied)}</td><td>{clp(l.accounted)}</td><td>{clp(l.transferred)}</td><td>{clp(l.conciliated)}</td><td>{clp(l.pending)}</td><td>{LEDGER[l.status]}</td>{withActions && <td>{Number(l.applied) > Number(l.accounted) && <button className="btn" disabled={busy} onClick={() => accrue(l)}>Contabilizar</button>} {Number(l.pending) > 0 && Number(l.applied) > Number(l.transferred) && <button className="btn" disabled={busy} onClick={() => run(() => api.post(`${BASE}/payments`, { orderId: l.orderId, periodKey: l.periodKey, amount: String(Number(l.applied) - Number(l.transferred)) }))}>Preparar pago</button>}</td>}</tr>)}{data && !data.length && <tr><td colSpan={withActions ? 11 : 10}>Sin movimientos</td></tr>}</tbody></table></div>;
}

export function JudicialControlPage() {
  const [period, setPeriod] = useState('');
  const { data: orders } = useLoad<Order[]>(`${BASE}/orders?status=VIGENTE`);
  const [sim, setSim] = useState<{ results: Array<{ ordered: string; applied: string; shortfall: string; formula: string }>; blocks: string[]; legalReview: string[] } | null>(null);
  const { error, busy, run } = useAction(() => undefined);
  const simulate = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const body = Object.fromEntries(new FormData(e.currentTarget)); run(async () => setSim(await api.post(`${BASE}/simulate`, body))); };
  return <div><div className="page-header"><h1>Control de Retenciones</h1></div>
    <div className="card"><label>Período (AAAA-MM) <input value={period} onChange={(e) => setPeriod(e.target.value)} placeholder="Todos" /></label></div><LedgerTable period={period} />
    <form className="card" onSubmit={simulate}><h3>Simulación previa</h3><p className="hint">No registra ningún descuento.</p><div className="form-grid"><label>Obligación<select name="orderId" required>{(orders ?? []).map((o) => <option key={o.id} value={o.id}>RJ-{o.number}</option>)}</select></label><label>Período<input name="period" required placeholder="2026-12" /></label><label>Total haberes<input name="totalHaberes" required /></label><label>Imponible<input name="imponible" required /></label><label>Tributable<input name="tributable" required /></label><label>Descuentos legales<input name="legalDeductions" required /></label></div><Err text={error} /><button className="btn" disabled={busy}>Simular</button>
      {sim && <div>{sim.results.map((r, i) => <p key={i}>Ordenado {clp(r.ordered)} · Descontable {clp(r.applied)} · No cubierto {clp(r.shortfall)} — {r.formula}</p>)}{[...sim.blocks, ...sim.legalReview].map((b) => <p key={b} className="hint">{b}</p>)}</div>}</form></div>;
}

export function JudicialPaymentsPage() {
  const { data, error, reload } = useLoad<Payment[]>(`${BASE}/payments`);
  const { error: e2, busy, run } = useAction(reload);
  const [period, setPeriod] = useState('');
  const act = (p: Payment) => {
    if (p.status === 'PREPARADO') return <button className="btn" disabled={busy} onClick={() => run(() => api.post(`${BASE}/payments/${p.id}/review`, {}))}>Revisar</button>;
    if (p.status === 'REVISADO') return <button className="btn" disabled={busy} onClick={() => run(() => api.post(`${BASE}/payments/${p.id}/authorize`, {}))}>Autorizar</button>;
    if (p.status === 'AUTORIZADO') return <form onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); const file = f.get('file') as File; run(() => upload(`${BASE}/payments/${p.id}/register`, file, { bankReference: String(f.get('bankReference')), transferDate: String(f.get('transferDate')) })); }}><input name="bankReference" placeholder="Referencia bancaria" required /><input type="date" name="transferDate" required /><input type="file" name="file" required aria-label="Comprobante" /><button className="btn" disabled={busy}>Registrar transferencia</button></form>;
    if (p.status === 'TRANSFERIDO') return <button className="btn" disabled={busy} onClick={() => { const evidence = window.prompt('Respaldo de la conciliación bancaria'); if (evidence) run(() => api.post(`${BASE}/payments/${p.id}/conciliate`, { evidence })); }}>Conciliar</button>;
    return null;
  };
  return <div><div className="page-header"><h1>Pagos y Conciliación</h1></div><p className="hint">GPR no ejecuta transferencias: Tesorería las realiza en el banco y aquí se registra el comprobante. Una retención se cumple solo con el pago conciliado.</p>
    <div className="card"><label>Período (AAAA-MM) <input value={period} onChange={(e) => setPeriod(e.target.value)} placeholder="Todos" /></label></div><LedgerTable period={period} withActions onDone={reload} /><Err text={error ?? e2} />
    <table className="table"><thead><tr><th>Pago</th><th>Período</th><th>Monto</th><th>Estado</th><th>Preparó</th><th>Referencia</th><th></th></tr></thead><tbody>{(data ?? []).map((p) => <tr key={p.id}><td>{p.number}</td><td>{p.periodKey}</td><td>{clp(p.amount)}</td><td>{p.status}</td><td>{p.preparedBy}</td><td>{p.bankReference ?? '—'}</td><td>{act(p)}</td></tr>)}</tbody></table></div>;
}

export function JudicialAuditPage() {
  const { data, error, reload } = useLoad<Run[]>(`${BASE}/audit/runs`);
  const { data: reviews, reload: reloadReviews } = useLoad<Array<{ id: string; kind: string; detail: string; status: string; createdAt: string }>>(`${BASE}/reviews?status=ABIERTA`);
  const { error: e2, busy, run } = useAction(() => { reload(); reloadReviews(); });
  const last = data?.[0];
  return <div><div className="page-header"><h1>Auditoría e Informes</h1><button className="btn" disabled={busy} onClick={() => run(() => api.post(`${BASE}/audit/run`, {}))}>Ejecutar Agente Auditor</button></div><p className="hint">El agente detecta, documenta y comunica; no modifica resoluciones ni autoriza pagos.</p><Err text={error ?? e2} />
    {last && <div className="card"><h3>Última ejecución: {last.ranAt.slice(0, 16).replace('T', ' ')} · {last.findingsCount} hallazgo(s)</h3><p className="hint">Huella {last.sha256}</p><table className="table"><thead><tr><th>Severidad</th><th>Hallazgo</th><th>Detalle</th><th>Recomendación</th></tr></thead><tbody>{last.findings.map((f, i) => <tr key={i}><td>{f.severity}</td><td>{f.title}</td><td>{f.detail}</td><td>{f.recommendation}</td></tr>)}</tbody></table></div>}
    <div className="card"><h3>Revisiones jurídicas abiertas</h3><table className="table"><tbody>{(reviews ?? []).map((r) => <tr key={r.id}><td>{r.kind}</td><td>{r.detail}</td><td>{day(r.createdAt)}</td><td><button className="btn" disabled={busy} onClick={() => { const resolution = window.prompt('Resolución jurídica'); if (resolution) run(() => api.post(`${BASE}/reviews/${r.id}/resolve`, { resolution })); }}>Resolver</button></td></tr>)}{reviews && !reviews.length && <tr><td>Sin revisiones abiertas</td></tr>}</tbody></table></div></div>;
}

/** Pestaña de la Ficha del Colaborador. */
export function JudicialRetentionsTab({ employeeId }: { employeeId: string }) { return <div><OrdersTable employeeId={employeeId} /><NewOrder employeeId={employeeId} /></div>; }
