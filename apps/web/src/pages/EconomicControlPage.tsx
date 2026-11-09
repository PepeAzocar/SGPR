import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, ApiError } from '../api/client';
import type { LegalEntity } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { InstitutionalReimbursementsPanel, LeaveAccount } from '../components/InstitutionalReimbursements';
import { SearchSelect } from '../components/SearchSelect';

/**
 * LM-8 — Gestión de Personas → Licencias Médicas → Control Económico y Reembolsos.
 * Panel general, registro de reembolsos, detalle por licencia, catálogo de aportes y reportes.
 * Todo se deriva en el servidor (valorizaciones del motor, movimientos, reintegros y Nómina).
 */
const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api';
const clp = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n.toLocaleString('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 }));
const day = (v: string | null | undefined) => (v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : '—');
const msgOf = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
const PAYERS = ['CCAF', 'ISAPRE', 'FONASA', 'COMPIN', 'MUTUAL', 'ISL', 'EMPLEADOR', 'OTRA'];
const FIN: Record<string, string> = {
  PENDIENTE_VALORIZACION: 'Pendiente de valorización', PROYECTADA: 'Recuperación proyectada', PENDIENTE_COBRO: 'Reconocida, pendiente', PARCIALMENTE_RECUPERADA: 'Recuperación parcial',
  TOTALMENTE_RECUPERADA: 'Recuperación completa', SIN_DERECHO: 'Rechazada / sin derecho', PAGADA_TRABAJADOR: 'Subsidio pagado al trabajador', DIFERENCIA_EN_REVISION: 'Diferencia en revisión',
  DEVOLUCION_PENDIENTE: 'Devolución pendiente', CERRADA: 'Caso cerrado', OBSERVADA: 'Observada', INCOBRABLE: 'Incobrable',
};
const ADMIN: Record<string, string> = { REGISTRADA: 'Registrada', RECIBIDA: 'Recibida', EN_REVISION: 'En revisión', TRAMITADA: 'En tramitación', PENDIENTE_RESOLUCION: 'Pendiente de resolución', AUTORIZADA: 'Autorizada', REDUCIDA: 'Reducida', RECHAZADA: 'Rechazada', EN_APELACION: 'En apelación', ANULADA: 'Anulada' };
type Measures = Record<string, number>;
type Dim = { id: string | null; name: string; origin: string };
type Row = {
  leaveId: string; leaveNumber: string; legalEntity: string; employeeId: string; rut: string | null; worker: string; contractNumber: string | null; staffCategory: Dim; area: Dim; costCenter: Dim; payerType: string | null; payerName: string | null;
  period: string; startDate: string; endDate: string; days: number; authorizedDays: number | null; adminStatus: string; financialStatus: string; dailySubsidy: number | null; valuationVersion: number | null;
  differencesInReview: number; due: { date: string | null; overdue: boolean; source: string } | null; measures: Measures;
};
type Dashboard = { asOf: string; indicators: Measures; leaves: number; days: number; overdue: number; statuses: Record<string, number>; contributionsByType: { code: string; name: string; paid: number; accruedUnpaid: number }[]; contributionsUnclassified: number;
  reimbursements: { count: number; received: number; allocated: number; unallocated: number; pendingReconciliation: { count: number; unallocated: number }; unidentified: number; differencesInReview: number }; rows: Row[] };

/** Indicadores del panel: medida, etiqueta y criterio para ver el detalle que lo origina. */
const KPIS: Array<{ key: string; label: string; color: string; hint: string }> = [
  { key: 'projectedRecoverable', label: 'Proyectado por recuperar', color: 'blue', hint: 'Motor de licencias, solo con derecho a reembolso' },
  { key: 'recognized', label: 'Reconocido por las entidades', color: 'violet', hint: 'Resoluciones y liquidaciones de la entidad (principal)' },
  { key: 'recovered', label: 'Efectivamente recuperado', color: 'teal', hint: 'Pagos recibidos y asignados (principal)' },
  { key: 'pendingProjected', label: 'Saldo proyectado pendiente', color: 'amber', hint: 'Sin pronunciamiento: no es deuda reconocida' },
  { key: 'pendingRecognized', label: 'Saldo reconocido pendiente', color: 'amber', hint: 'Reconocido vigente − recuperado, por componente' },
  { key: 'rejected', label: 'Rechazado', color: 'violet', hint: 'Rechazos y reducciones' },
  { key: 'projectionDifference', label: 'Diferencia proyectado − reconocido', color: 'violet', hint: 'Ajustes de la entidad frente a la proyección' },
  { key: 'refundPending', label: 'Devolución pendiente', color: 'amber', hint: 'Recibido sobre lo reconocido vigente' },
  { key: 'componentsRecovered', label: 'Cotizaciones, reajustes e intereses', color: 'teal', hint: 'Recuperado en componentes distintos del principal' },
  { key: 'contributionsProjected', label: 'Aporte empresarial proyectado', color: 'blue', hint: 'Condicionado a obligación legal o pactada' },
  { key: 'contributionsPaid', label: 'Aporte empresarial pagado', color: 'teal', hint: 'Nómina definitiva o comprobante, sin duplicar' },
];

async function download(path: string, name: string) {
  const res = await fetch(`${API_URL}${path}`, { headers: { Authorization: `Bearer ${localStorage.getItem('gpr_token') ?? ''}` } });
  if (!res.ok) throw new ApiError(res.status, `Error ${res.status}`);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

type Filters = { legalEntityId: string; from: string; to: string; payerType: string; payerName: string; staffCategoryId: string; departmentId: string; costCenterId: string; employeeId: string; financialStatus: string };
const EMPTY: Filters = { legalEntityId: '', from: '', to: '', payerType: '', payerName: '', staffCategoryId: '', departmentId: '', costCenterId: '', employeeId: '', financialStatus: '' };
const qs = (f: Partial<Filters> & Record<string, string>) => new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]).toString();

function FilterBar({ f, setF, entities, rows, onRun, extra }: { f: Filters; setF: (f: Filters) => void; entities: LegalEntity[]; rows: Row[]; onRun: () => void; extra?: ReactNode }) {
  // Las opciones de estamento, unidad, centro de costo y trabajador provienen de las vinculaciones vigentes (Clases de Datos).
  const opts = (pick: (r: Row) => Dim) => [...new Map(rows.map(pick).filter((d) => d.id).map((d) => [d.id!, d.name])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const workers = [...new Map(rows.map((r) => [r.rut ?? r.worker, r])).values()];
  return (
    <div className="form-grid">
      <label>Empresa<select value={f.legalEntityId} onChange={(e) => setF({ ...f, legalEntityId: e.target.value })}><option value="">Todas</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
      <label>Inicio desde<input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
      <label>Inicio hasta<input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
      <label>Entidad pagadora<select value={f.payerType} onChange={(e) => setF({ ...f, payerType: e.target.value })}><option value="">Todas</option>{PAYERS.map((p) => <option key={p}>{p}</option>)}</select></label>
      <label>Nombre de la entidad<input value={f.payerName} onChange={(e) => setF({ ...f, payerName: e.target.value })} /></label>
      <label>Estamento<select value={f.staffCategoryId} onChange={(e) => setF({ ...f, staffCategoryId: e.target.value })}><option value="">Todos</option>{opts((r) => r.staffCategory).map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select></label>
      <label>Unidad organizacional<select value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value })}><option value="">Todas</option>{opts((r) => r.area).map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select></label>
      <label>Centro de costo<SearchSelect value={f.costCenterId} onChange={(e) => setF({ ...f, costCenterId: e.target.value })}><option value="">Todos</option>{opts((r) => r.costCenter).map(([id, n]) => <option key={id} value={id}>{n}</option>)}</SearchSelect></label>
      <label>Trabajador<SearchSelect value={f.employeeId} onChange={(e) => setF({ ...f, employeeId: e.target.value })}><option value="">Todos</option>{workers.map((r) => <option key={r.leaveId} value={r.employeeId}>{r.rut} · {r.worker}</option>)}</SearchSelect></label>
      <label>Estado de recuperación<select value={f.financialStatus} onChange={(e) => setF({ ...f, financialStatus: e.target.value })}><option value="">Todos</option>{Object.entries(FIN).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <div><button className="btn btn-primary" onClick={onRun}>Consultar</button> <button className="btn" onClick={() => setF(EMPTY)}>Limpiar</button> {extra}</div>
    </div>
  );
}

function LeaveTable({ rows, onOpen, measure }: { rows: Row[]; onOpen: (id: string) => void; measure?: string }) {
  return (
    <div style={{ overflowX: 'auto' }}>
      <table className="table">
        <thead><tr><th>Licencia</th><th>Trabajador</th><th>Estamento · unidad · CC</th><th>Entidad</th><th>Reposo</th><th>Estado adm.</th><th>Estado económico</th><th>Proyectado</th><th>Reconocido</th><th>Recuperado</th><th>Pendiente</th>{measure && !['projectedRecoverable', 'recognized', 'recovered', 'pendingRecognized', 'pendingProjected'].includes(measure) && <th>{KPIS.find((k) => k.key === measure)?.label ?? measure}</th>}<th>Vence</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.leaveId}>
            <td><button className="btn-link" onClick={() => onOpen(r.leaveId)}>{r.leaveNumber}</button></td><td>{r.rut} · {r.worker}</td>
            <td><small>{r.staffCategory.name} · {r.area.name} · {r.costCenter.name}</small></td><td>{r.payerName ?? r.payerType ?? '—'}</td><td>{day(r.startDate)} a {day(r.endDate)} ({r.days} d)</td>
            <td>{ADMIN[r.adminStatus] ?? r.adminStatus}</td><td>{FIN[r.financialStatus] ?? r.financialStatus}{r.differencesInReview ? ` · ${r.differencesInReview} dif.` : ''}</td>
            <td>{clp(r.measures.projectedRecoverable)}</td><td>{clp(r.measures.recognized)}</td><td>{clp(r.measures.recovered)}</td><td>{clp(r.measures.pendingRecognized + r.measures.pendingProjected)}</td>
            {measure && !['projectedRecoverable', 'recognized', 'recovered', 'pendingRecognized', 'pendingProjected'].includes(measure) && <td>{clp(r.measures[measure])}</td>}
            <td>{r.due?.date ? <span className={r.due.overdue ? 'badge terminated' : ''}>{day(r.due.date)}</span> : '—'}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function Panel({ entities, onOpen }: { entities: LegalEntity[]; onOpen: (id: string) => void }) {
  const [f, setF] = useState<Filters>(EMPTY), [d, setD] = useState<Dashboard | null>(null), [err, setErr] = useState<string | null>(null), [drill, setDrill] = useState<string | null>(null);
  const run = () => api.get<Dashboard>(`/medical-leave-economics/dashboard?${qs(f)}`).then((x) => { setD(x); setErr(null); }).catch((e) => setErr(msgOf(e, 'Sin acceso al control económico')));
  useEffect(() => { void run(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const rows = useMemo(() => (d && drill ? d.rows.filter((r) => Math.abs(r.measures[drill] ?? 0) > 0.004) : d?.rows ?? []), [d, drill]);
  return (
    <div className="card">
      <h2>Panel económico general</h2>
      {err && <div className="alert alert-error">{err}</div>}
      <FilterBar f={f} setF={setF} entities={entities} rows={d?.rows ?? []} onRun={run} />
      {d && (
        <>
          <p><small>Corte {day(d.asOf)} · {d.leaves} licencias · {d.days} días · {d.overdue} con cobro vencido. El saldo proyectado no es una deuda reconocida por la entidad.</small></p>
          <div className="kpi-grid">
            {KPIS.map((k) => (
              <button key={k.key} className="kpi-card" style={{ textAlign: 'left', cursor: 'pointer', outline: drill === k.key ? '2px solid var(--primary, #1f5fbf)' : undefined }} onClick={() => setDrill(drill === k.key ? null : k.key)} title="Ver el detalle que origina el indicador">
                <span className={`kpi-icon ${k.color}`} aria-hidden>$</span>
                <span className="kpi-body"><span className="kpi-label">{k.label}</span><strong className="kpi-value">{clp(d.indicators[k.key])}</strong><span className="kpi-detail">{k.hint}</span></span>
              </button>
            ))}
            <div className="kpi-card"><span className="kpi-icon amber" aria-hidden>⇄</span><span className="kpi-body"><span className="kpi-label">Pagos pendientes de conciliación</span><strong className="kpi-value">{d.reimbursements.pendingReconciliation.count}</strong>
              <span className="kpi-detail">Recibido {clp(d.reimbursements.received)} = asignado {clp(d.reimbursements.allocated)} + sin asignar {clp(d.reimbursements.unallocated)} · sin identificar {clp(d.reimbursements.unidentified)} · {d.reimbursements.differencesInReview} dif. en revisión</span></span></div>
          </div>
          <h3>Aportes empresariales por tipo (sin duplicar)</h3>
          <table className="table"><thead><tr><th>Tipo</th><th>Pagado</th><th>Devengado no pagado</th></tr></thead>
            <tbody>{d.contributionsByType.map((c) => <tr key={c.code}><td>{c.code} · {c.name}</td><td>{clp(c.paid)}</td><td>{clp(c.accruedUnpaid)}</td></tr>)}
              {d.contributionsUnclassified ? <tr><td>Sin clasificar en el catálogo</td><td>{clp(d.contributionsUnclassified)}</td><td /></tr> : null}
              <tr className="row-total"><td><strong>Total pagado</strong></td><td><strong>{clp(d.indicators.contributionsPaid)}</strong></td><td>{clp(d.indicators.contributionsAccrued - d.indicators.contributionsPaid)}</td></tr></tbody></table>
          <h3>Estados de recuperación</h3>
          <p>{Object.entries(d.statuses).map(([k, v]) => <span key={k} className="badge" style={{ marginRight: 6 }}>{FIN[k] ?? k}: {v}</span>)}</p>
          <h3>{drill ? `Detalle: ${KPIS.find((k) => k.key === drill)?.label}` : 'Licencias'} ({rows.length}) {drill && <button className="btn" onClick={() => setDrill(null)}>Ver todas</button>}</h3>
          <LeaveTable rows={rows} onOpen={onOpen} measure={drill ?? undefined} />
        </>
      )}
    </div>
  );
}

type LeaveDetail = {
  summary: Row & { components: Record<string, { recognized: number; recovered: number; pending: number; excess: number }>; reimbursementRight: { kind: string | null; basis: string | null } | null;
    contributionsByType: { types: { code: string; paid: number; accrued: number }[]; unclassified: { paid: number }; multiClassified: { key: string; types: string[]; assignedTo: string }[] } };
  valuations: { id: string; version: number; status: string; ruleset: string; method: string; amount: number; recoverableAmount: number | null; dailyBase: number | null; totalDays: number; carenciaDays: number; subsidizedDays: number; reason: string | null; createdAt: string; createdBy: string | null }[];
  resolutions: { adminStatus: string; resolutionNumber: string | null; resolutionDate: string | null; resolutionNotes: string | null; entries: { id: string; type: string; component: string; date: string; amount: number; reference: string | null; notes: string | null; reversesId: string | null }[] };
  recoveries: { id: string; type: string; component: string; date: string; amount: number; informedAmount: number | null; reference: string | null; reimbursementId: string | null; reversesId: string | null }[];
  contributions: { id: string; category: string | null; contributionTypeCode: string | null; date: string; amount: number; payrollResultId: string | null; basis: string | null; reversesId: string | null }[];
  differences: { id: string; kind: string; component: string; amount: number; reason: string; status: string; resolution: string | null }[];
  reimbursements: { id: string; reference: string; operationNumber: string | null; bankName: string | null; receiptDate: string; reconciliation: string }[];
  documents: { id: string; documentType: string; originalName: string; status: string; uploadedAt: string }[] | { restricted: true };
  audit: { id: string; action: string; detail: Record<string, unknown> | null; performedBy: string | null; performedAt: string }[] | { restricted: true };
};

function Detail({ leaveId, setLeaveId, can }: { leaveId: string | null; setLeaveId: (id: string | null) => void; can: (p: string) => boolean }) {
  const [d, setD] = useState<LeaveDetail | null>(null), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null), [q, setQ] = useState(''), [found, setFound] = useState<Row[]>([]), [account, setAccount] = useState(false);
  const load = (id: string) => api.get<LeaveDetail>(`/medical-leave-economics/leaves/${id}`).then((x) => { setD(x); setMsg(null); }).catch((e) => setMsg({ ok: false, text: msgOf(e, 'No se pudo cargar la licencia') }));
  useEffect(() => { if (leaveId) void load(leaveId); else setD(null); }, [leaveId]);
  const search = () => api.get<Dashboard>('/medical-leave-economics/dashboard').then((x) => setFound(x.rows.filter((r) => `${r.leaveNumber} ${r.rut} ${r.worker}`.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 30))).catch((e) => setMsg({ ok: false, text: msgOf(e, 'Sin acceso') }));
  const act = async (path: string, ok: string) => { const reason = window.prompt('Motivo / justificación'); if (!reason) return; try { await api.post(path, { reason }); setMsg({ ok: true, text: ok }); if (leaveId) await load(leaveId); } catch (e) { setMsg({ ok: false, text: msgOf(e, 'Acción no permitida') }); } };
  const s = d?.summary;
  return (
    <div className="card">
      <h2>Detalle económico por licencia</h2>
      <div className="form-grid"><label>Buscar por número de licencia, trabajador o RUT<input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void search(); }} /></label><div><button className="btn" onClick={search}>Buscar</button></div></div>
      {found.length > 0 && <ul>{found.map((r) => <li key={r.leaveId}><button className="btn-link" onClick={() => { setLeaveId(r.leaveId); setFound([]); }}>{r.leaveNumber}</button> · {r.rut} · {r.worker} · {day(r.startDate)}</li>)}</ul>}
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      {s && d && (
        <>
          <h3>Licencia {s.leaveNumber} · {s.rut} · {s.worker}</h3>
          <dl className="detail-grid">
            <dt>Contrato / estamento</dt><dd>{s.contractNumber ?? '—'} · {s.staffCategory.name} <small>({s.staffCategory.origin === 'CLASE_DATOS' ? 'Clases de Datos' : s.staffCategory.origin === 'CONTRATO' ? 'contrato' : 'sin dato'})</small></dd>
            <dt>Unidad / centro de costo</dt><dd>{s.area.name} · {s.costCenter.name}</dd>
            <dt>Entidad pagadora</dt><dd>{s.payerName ?? s.payerType ?? '—'} · {s.reimbursementRight ? `derecho a reembolso: ${s.reimbursementRight.basis ?? s.reimbursementRight.kind}` : 'sin derecho a reembolso al empleador (subsidio referencial)'}</dd>
            <dt>Reposo</dt><dd>{day(s.startDate)} a {day(s.endDate)} · {s.days} días · autorizados {s.authorizedDays ?? '—'} · subsidio diario {clp(s.dailySubsidy)}</dd>
            <dt>Estados</dt><dd>Administrativo: {ADMIN[s.adminStatus] ?? s.adminStatus} · Económico: <strong>{FIN[s.financialStatus] ?? s.financialStatus}</strong></dd>
            <dt>Saldo vigente</dt><dd>Reconocido pendiente {clp(s.measures.pendingRecognized)} · proyectado pendiente {clp(s.measures.pendingProjected)} · devolución pendiente {clp(s.measures.refundPending)}{s.due?.date ? ` · vence ${day(s.due.date)}${s.due.overdue ? ' (vencido)' : ''}` : ''}</dd>
          </dl>
          <p>
            <button className="btn" onClick={() => setAccount(!account)}>{account ? 'Ocultar' : 'Ver'} cuenta corriente</button>{' '}
            {can('medical_leaves.economic.approve') && s.financialStatus !== 'CERRADA' && <button className="btn" onClick={() => act(`/medical-leave-economics/leaves/${s.leaveId}/close`, 'Caso cerrado')}>Cerrar caso</button>}
            {can('medical_leaves.economic.approve') && s.financialStatus === 'CERRADA' && <button className="btn" onClick={() => act(`/medical-leave-economics/leaves/${s.leaveId}/reopen`, 'Caso reabierto')}>Reabrir caso</button>}
          </p>
          {account && <LeaveAccount leaveId={s.leaveId} onClose={() => setAccount(false)} />}
          <h4>Proyecciones (versiones del motor de licencias)</h4>
          <table className="table"><thead><tr><th>Versión</th><th>Estado</th><th>Reglas</th><th>Método</th><th>Días (carencia/subsidio)</th><th>Diario</th><th>Subsidio</th><th>Recuperable</th><th>Motivo</th><th>Fecha</th></tr></thead>
            <tbody>{d.valuations.map((v) => <tr key={v.id}><td>{v.version}</td><td>{v.status}</td><td>{v.ruleset}</td><td>{v.method}</td><td>{v.totalDays} ({v.carenciaDays}/{v.subsidizedDays})</td><td>{clp(v.dailyBase)}</td><td>{clp(v.amount)}</td><td>{clp(v.recoverableAmount)}</td><td>{v.reason ?? '—'}</td><td>{new Date(v.createdAt).toLocaleString('es-CL')}</td></tr>)}</tbody></table>
          <h4>Resoluciones y montos reconocidos</h4>
          <p><small>Resolución {d.resolutions.resolutionNumber ?? '—'} {d.resolutions.resolutionDate ? `del ${day(d.resolutions.resolutionDate)}` : ''} {d.resolutions.resolutionNotes ?? ''}</small></p>
          <table className="table"><thead><tr><th>Fecha</th><th>Tipo</th><th>Componente</th><th>Monto</th><th>Referencia</th><th>Notas</th></tr></thead>
            <tbody>{d.resolutions.entries.map((e) => <tr key={e.id}><td>{day(e.date)}</td><td>{e.type}{e.reversesId ? ' (reverso)' : ''}</td><td>{e.component}</td><td>{clp(e.amount)}</td><td>{e.reference ?? '—'}</td><td>{e.notes ?? ''}</td></tr>)}</tbody></table>
          <h4>Reembolsos recibidos</h4>
          <table className="table"><thead><tr><th>Fecha</th><th>Tipo</th><th>Componente</th><th>Informado</th><th>Asignado</th><th>Referencia</th></tr></thead>
            <tbody>{d.recoveries.map((e) => <tr key={e.id}><td>{day(e.date)}</td><td>{e.type}{e.reversesId ? ' (reverso)' : ''}</td><td>{e.component}</td><td>{clp(e.informedAmount)}</td><td>{clp(e.amount)}</td><td>{e.reference ?? '—'}</td></tr>)}</tbody></table>
          {Object.keys(s.components).length > 0 && <><h4>Componentes distintos del principal</h4>
            <table className="table"><thead><tr><th>Componente</th><th>Reconocido</th><th>Recuperado</th><th>Pendiente</th><th>Exceso</th></tr></thead>
              <tbody>{Object.entries(s.components).map(([k, c]) => <tr key={k}><td>{k}</td><td>{clp(c.recognized)}</td><td>{clp(c.recovered)}</td><td>{clp(c.pending)}</td><td>{clp(c.excess)}</td></tr>)}</tbody></table></>}
          <h4>Diferencias</h4>
          <ul>{d.differences.length ? d.differences.map((x) => <li key={x.id}>{x.kind} · {x.component} · {clp(x.amount)} · {x.status} · {x.reason}{x.resolution ? ` → ${x.resolution}` : ''}</li>) : <li>Sin diferencias.</li>}</ul>
          <h4>Aportes empresariales</h4>
          <table className="table"><thead><tr><th>Tipo (catálogo)</th><th>Pagado</th><th>Devengado no pagado</th></tr></thead>
            <tbody>{s.contributionsByType.types.map((t) => <tr key={t.code}><td>{t.code}</td><td>{clp(t.paid)}</td><td>{clp(t.accrued)}</td></tr>)}
              <tr className="row-total"><td>Proyectado (condicionado a obligación)</td><td colSpan={2}>{clp(s.measures.contributionsProjected)}</td></tr></tbody></table>
          {s.contributionsByType.multiClassified.length > 0 && <p><small>Importes con más de un tipo aplicable (imputados una sola vez): {s.contributionsByType.multiClassified.map((m) => `${m.types.join('/')} → ${m.assignedTo}`).join('; ')}</small></p>}
          <ul>{d.contributions.map((c) => <li key={c.id}><small>{day(c.date)} · {c.category} {c.contributionTypeCode ?? ''} · {clp(c.amount)} · {c.payrollResultId ? 'liquidación de Nómina' : c.basis ?? 'comprobante'}{c.reversesId ? ' (reverso)' : ''}</small></li>)}</ul>
          <h4>Pagos vinculados</h4>
          <ul>{d.reimbursements.map((r) => <li key={r.id}>{day(r.receiptDate)} · {r.reference} {r.operationNumber ? `· ${r.bankName ?? ''} op. ${r.operationNumber}` : ''} · conciliación {r.reconciliation.toLowerCase()}</li>)}</ul>
          <h4>Documentos vinculados</h4>
          {'restricted' in d.documents ? <p><small>Requiere el permiso de documentos de licencias.</small></p> : <ul>{d.documents.map((x) => <li key={x.id}>{x.documentType} · {x.originalName} · {x.status}</li>)}</ul>}
          <h4>Trazabilidad</h4>
          {'restricted' in d.audit ? <p><small>Requiere el permiso de auditoría de licencias.</small></p>
            : <ul>{d.audit.map((a) => <li key={a.id}><small>{new Date(a.performedAt).toLocaleString('es-CL')} · {a.action} · {a.performedBy ?? 'sistema'}{a.detail && 'from' in a.detail ? ` · ${String(a.detail.from)} → ${String(a.detail.to)}` : ''}{a.detail?.reason ? ` · ${String(a.detail.reason)}` : ''}</small></li>)}</ul>}
        </>
      )}
    </div>
  );
}

type CatalogType = { code: string; name: string; isActive: boolean; entries: number; versions: { id: string; version: number; status: string; description: string; basisType: string; basisReference: string; economicCategory: string; dimension: string | null;
  payrollConceptCodes: string[]; staffCategoryIds: string[]; conditions: string | null; formula: string | null; recoverable: boolean; recoverableBasis: string; payrollTreatment: string | null; effectiveFrom: string; effectiveTo: string | null; validated: boolean; reason: string | null; createdBy: string | null }[] };
const BLANK_V = { description: '', basisType: 'ADMINISTRATIVO', basisReference: '', economicCategory: 'OTRO', dimension: '', payrollConceptCodes: '', staffCategoryIds: '', conditions: '', formula: '', recoverable: false, recoverableBasis: '', payrollTreatment: '', effectiveFrom: '', reason: '', retroactiveAuthorization: '' };

function Catalog({ can }: { can: (p: string) => boolean }) {
  const [list, setList] = useState<CatalogType[]>([]), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null), [edit, setEdit] = useState<string | null>(null);
  const [v, setV] = useState({ ...BLANK_V, code: '', name: '' });
  const load = () => api.get<CatalogType[]>('/medical-leave-economics/catalog').then(setList).catch((e) => setMsg({ ok: false, text: msgOf(e, 'Sin acceso al catálogo') }));
  useEffect(() => { void load(); }, []);
  const split = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);
  const body = () => ({ description: v.description, basisType: v.basisType, basisReference: v.basisReference, economicCategory: v.economicCategory, dimension: v.dimension || undefined, payrollConceptCodes: split(v.payrollConceptCodes), staffCategoryIds: split(v.staffCategoryIds),
    conditions: v.conditions || undefined, formula: v.formula || undefined, recoverable: v.recoverable, recoverableBasis: v.recoverableBasis, payrollTreatment: v.payrollTreatment || undefined, effectiveFrom: v.effectiveFrom, reason: v.reason || undefined, retroactiveAuthorization: v.retroactiveAuthorization || undefined });
  const save = async () => {
    try {
      if (edit === 'NEW') await api.post('/medical-leave-economics/catalog', { ...body(), code: v.code, name: v.name });
      else await api.post(`/medical-leave-economics/catalog/${edit}/versions`, body());
      setMsg({ ok: true, text: edit === 'NEW' ? 'Tipo de aporte creado (versión 1)' : 'Nueva versión registrada; la anterior se conserva' }); setEdit(null); await load();
    } catch (e) { setMsg({ ok: false, text: msgOf(e, 'No se pudo guardar') }); }
  };
  const startVersion = (t: CatalogType) => { const c = t.versions.find((x) => x.status === 'VIGENTE') ?? t.versions[t.versions.length - 1];
    setV({ ...BLANK_V, code: t.code, name: t.name, description: c.description, basisType: c.basisType, basisReference: c.basisReference, economicCategory: c.economicCategory, dimension: c.dimension ?? '', payrollConceptCodes: c.payrollConceptCodes.join(', '),
      staffCategoryIds: c.staffCategoryIds.join(', '), conditions: c.conditions ?? '', formula: c.formula ?? '', recoverable: c.recoverable, recoverableBasis: c.recoverableBasis, payrollTreatment: c.payrollTreatment ?? '' }); setEdit(t.code); };
  const deactivate = async (code: string) => { const effectiveTo = window.prompt('Vigencia hasta (AAAA-MM-DD)'); const reason = effectiveTo && window.prompt('Motivo de la desactivación'); if (!effectiveTo || !reason) return;
    try { await api.post(`/medical-leave-economics/catalog/${code}/deactivate`, { effectiveTo, reason }); setMsg({ ok: true, text: 'Tipo desactivado (su historia se conserva)' }); await load(); } catch (e) { setMsg({ ok: false, text: msgOf(e, 'No se pudo desactivar') }); } };
  const editing = can('medical_leaves.economic.catalog');
  return (
    <div className="card">
      <h2>Catálogo de aportes empresariales</h2>
      <p><small>Códigos de clasificación configurables y versionados. APE-02 y APE-03 son dimensiones del mismo complemento de Nómina: su importe se reparte, no se suma dos veces. Una versión nueva no recalcula períodos de Nómina cerrados salvo proceso formal autorizado.</small></p>
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      {editing && <p><button className="btn btn-primary" onClick={() => { setV({ ...BLANK_V, code: '', name: '' }); setEdit('NEW'); }}>Nuevo tipo de aporte</button></p>}
      {edit && (
        <div className="form-grid">
          {edit === 'NEW' && <><label>Código<input value={v.code} onChange={(e) => setV({ ...v, code: e.target.value.toUpperCase() })} /></label><label>Nombre<input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></label></>}
          <label>Descripción<input value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} /></label>
          <label>Fundamento<select value={v.basisType} onChange={(e) => setV({ ...v, basisType: e.target.value })}>{['LEGAL', 'CONTRACTUAL', 'CONVENIO', 'ADMINISTRATIVO'].map((x) => <option key={x}>{x}</option>)}</select></label>
          <label>Referencia del fundamento<input value={v.basisReference} onChange={(e) => setV({ ...v, basisReference: e.target.value })} /></label>
          <label>Naturaleza económica<select value={v.economicCategory} onChange={(e) => setV({ ...v, economicCategory: e.target.value })}>{['CARENCIA', 'DIFERENCIA_TOPE', 'OTRO'].map((x) => <option key={x}>{x}</option>)}</select></label>
          <label>Dimensión del complemento<select value={v.dimension} onChange={(e) => setV({ ...v, dimension: e.target.value })}><option value="">—</option><option value="TOPE">TOPE</option><option value="BRECHA">BRECHA</option></select></label>
          <label>Conceptos de Nómina (coma)<input value={v.payrollConceptCodes} onChange={(e) => setV({ ...v, payrollConceptCodes: e.target.value })} /></label>
          <label>Estamentos aplicables (ids, coma; vacío = todos)<input value={v.staffCategoryIds} onChange={(e) => setV({ ...v, staffCategoryIds: e.target.value })} /></label>
          <label>Condiciones de procedencia<input value={v.conditions} onChange={(e) => setV({ ...v, conditions: e.target.value })} /></label>
          <label>Fórmula o procedimiento<input value={v.formula} onChange={(e) => setV({ ...v, formula: e.target.value })} /></label>
          <label><span><input type="checkbox" checked={v.recoverable} onChange={(e) => setV({ ...v, recoverable: e.target.checked })} /> Recuperable</span></label>
          <label>Fundamento de la recuperabilidad<input value={v.recoverableBasis} onChange={(e) => setV({ ...v, recoverableBasis: e.target.value })} /></label>
          <label>Tratamiento en Nómina<input value={v.payrollTreatment} onChange={(e) => setV({ ...v, payrollTreatment: e.target.value })} /></label>
          <label>Vigencia desde<input type="date" value={v.effectiveFrom} onChange={(e) => setV({ ...v, effectiveFrom: e.target.value })} /></label>
          {edit !== 'NEW' && <label>Motivo de la nueva versión<input value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} /></label>}
          <label>Autorización para períodos cerrados (si aplica)<input value={v.retroactiveAuthorization} onChange={(e) => setV({ ...v, retroactiveAuthorization: e.target.value })} /></label>
          <div><button className="btn btn-primary" onClick={save}>Guardar</button> <button className="btn" onClick={() => setEdit(null)}>Cancelar</button></div>
        </div>
      )}
      {list.map((t) => (
        <div key={t.code} className="card">
          <h3>{t.code} · {t.name} {t.isActive ? '' : <span className="badge inactive">Inactivo</span>} <small>({t.entries} registro(s))</small>
            {editing && t.isActive && <> <button className="btn" onClick={() => startVersion(t)}>Nueva versión</button> <button className="btn" onClick={() => deactivate(t.code)}>Desactivar</button></>}</h3>
          <table className="table"><thead><tr><th>Versión</th><th>Estado</th><th>Vigencia</th><th>Fundamento</th><th>Naturaleza</th><th>Conceptos</th><th>Recuperable</th><th>Validada</th><th>Motivo</th></tr></thead>
            <tbody>{t.versions.map((x) => <tr key={x.id}><td>{x.version}</td><td>{x.status}</td><td>{day(x.effectiveFrom)} – {x.effectiveTo ? day(x.effectiveTo) : 'abierta'}</td><td>{x.basisType}: {x.basisReference}</td><td>{x.economicCategory}{x.dimension ? ` (${x.dimension})` : ''}</td>
              <td>{x.payrollConceptCodes.join(', ') || '—'}</td><td>{x.recoverable ? 'Sí' : 'No'} <small>{x.recoverableBasis}</small></td><td>{x.validated ? 'Sí' : 'Pendiente'}</td><td>{x.reason ?? '—'}</td></tr>)}</tbody></table>
        </div>
      ))}
    </div>
  );
}

const GROUPS: Array<[string, string]> = [['payer', 'Entidad pagadora'], ['leave', 'Licencia'], ['period', 'Período'], ['costCenter', 'Centro de costo'], ['staffCategory', 'Estamento'], ['area', 'Unidad organizacional'], ['legalEntity', 'Empresa'], ['employee', 'Trabajador']];
const REPORT_MEASURES: Array<[string, string]> = [['projectedRecoverable', 'Proyectado por recuperar'], ['recognized', 'Reconocido'], ['recovered', 'Recuperado'], ['pendingProjected', 'Pend. proyectado'], ['pendingRecognized', 'Pend. reconocido'], ['rejected', 'Rechazado'], ['refundPending', 'Devolución'], ['componentsRecovered', 'Cotiz./reaj./int.'], ['contributionsPaid', 'Aporte pagado']];

function Reports({ entities }: { entities: LegalEntity[] }) {
  const [f, setF] = useState<Filters>(EMPTY), [groupBy, setGroupBy] = useState('payer'), [r, setR] = useState<{ reconciled: boolean; total: { measures: Measures; days: number; leaves: number }; groups: { key: string; label: string; measures: Measures; days: number; leaves: number }[]; detail: Row[] } | null>(null);
  const [err, setErr] = useState<string | null>(null), [proj, setProj] = useState<Array<Record<string, string | number | null>> | null>(null);
  const run = () => api.get<typeof r>(`/medical-leave-economics/reports?${qs({ ...f, groupBy })}`).then((x) => { setR(x); setErr(null); }).catch((e) => setErr(msgOf(e, 'Sin acceso a reportes')));
  useEffect(() => { void run(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const exp = (format: 'xlsx' | 'csv') => download(`/medical-leave-economics/reports?${qs({ ...f, groupBy, format })}`, `control_economico_${groupBy}.${format}`).catch((e) => setErr(msgOf(e, 'No se pudo exportar')));
  return (
    <div className="card">
      <h2>Reportes y exportación</h2>
      {err && <div className="alert alert-error">{err}</div>}
      <FilterBar f={f} setF={setF} entities={entities} rows={r?.detail ?? []} onRun={run}
        extra={<><label>Agrupar por<select value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>{GROUPS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label> <button className="btn" onClick={() => exp('xlsx')}>Excel</button> <button className="btn" onClick={() => exp('csv')}>CSV</button>
          <button className="btn" onClick={() => api.get<Array<Record<string, string | number | null>>>(`/medical-leave-economics/projections?${qs(f)}`).then(setProj).catch((e) => setErr(msgOf(e, 'Sin acceso')))}>Historial de proyecciones</button></>} />
      {r && (
        <div style={{ overflowX: 'auto' }}>
          <p><small>Total = Σ grupos = Σ licencias: <strong>{r.reconciled ? 'cuadra' : 'NO CUADRA'}</strong></small></p>
          <table className="table">
            <thead><tr><th>{GROUPS.find(([k]) => k === groupBy)?.[1]}</th><th>Licencias</th><th>Días</th>{REPORT_MEASURES.map(([k, l]) => <th key={k}>{l}</th>)}</tr></thead>
            <tbody>
              {r.groups.map((g) => <tr key={g.key}><td>{g.label}</td><td>{g.leaves}</td><td>{g.days}</td>{REPORT_MEASURES.map(([k]) => <td key={k}>{clp(g.measures[k])}</td>)}</tr>)}
              <tr className="row-total"><td><strong>Total</strong></td><td>{r.total.leaves}</td><td>{r.total.days}</td>{REPORT_MEASURES.map(([k]) => <td key={k}><strong>{clp(r.total.measures[k])}</strong></td>)}</tr>
            </tbody>
          </table>
        </div>
      )}
      {proj && (
        <div style={{ overflowX: 'auto' }}>
          <h3>Recuperaciones proyectadas (todas las versiones)</h3>
          <table className="table"><thead><tr><th>Licencia</th><th>Trabajador</th><th>Estamento</th><th>Unidad</th><th>CC</th><th>Entidad</th><th>Período</th><th>Días / autorizados</th><th>Diario</th><th>Proyectado recuperación</th><th>Versión</th><th>Estado</th><th>Fecha</th></tr></thead>
            <tbody>{proj.map((p) => <tr key={String(p.valuationId)}><td>{p.leaveNumber}</td><td>{p.rut} · {p.worker}</td><td>{p.staffCategory}</td><td>{p.area}</td><td>{p.costCenter}</td><td>{p.payerName ?? p.payerType}</td><td>{p.period}</td><td>{p.days} / {p.authorizedDays ?? '—'}</td>
              <td>{clp(p.dailySubsidy as number | null)}</td><td>{clp(p.projectedRecovery as number)}</td><td>{p.version}</td><td>{p.status}</td><td>{new Date(String(p.createdAt)).toLocaleDateString('es-CL')}</td></tr>)}</tbody></table>
        </div>
      )}
    </div>
  );
}

const TABS: Array<[string, string]> = [['panel', 'Panel económico'], ['reimbursements', 'Registro de reembolsos'], ['detail', 'Detalle por licencia'], ['catalog', 'Catálogo de aportes'], ['reports', 'Reportes y exportación']];

export function EconomicControlPage() {
  const { user } = useAuth();
  const can = (p: string) => user?.role === 'ADMIN' || (user?.permissions ?? []).includes(p);
  const [tab, setTab] = useState('panel'), [entities, setEntities] = useState<LegalEntity[]>([]), [leaveId, setLeaveId] = useState<string | null>(null);
  useEffect(() => { api.get<LegalEntity[]>('/legal-entities').then(setEntities).catch(() => setEntities([])); }, []);
  const open = (id: string) => { setLeaveId(id); setTab('detail'); };
  return (
    <div>
      <h1>Control Económico y Reembolsos</h1>
      <p><small>Licencias Médicas: cuánto se proyecta recuperar, cuánto reconocieron las entidades, cuánto se recibió, cuánto queda pendiente y cuánto aportó la empresa.</small></p>
      <div className="tabs" style={{ flexWrap: 'wrap' }}>
        {TABS.filter(([k]) => k !== 'reimbursements' || can('medical_leaves.economic.register') || can('medical_leaves.economic.view')).map(([k, l]) => <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {tab === 'panel' && <Panel entities={entities} onOpen={open} />}
      {tab === 'reimbursements' && <InstitutionalReimbursementsPanel entities={entities} showCube={false} />}
      {tab === 'detail' && <Detail leaveId={leaveId} setLeaveId={setLeaveId} can={can} />}
      {tab === 'catalog' && <Catalog can={can} />}
      {tab === 'reports' && <Reports entities={entities} />}
    </div>
  );
}
