import { Fragment, useEffect, useState, type ReactElement } from 'react';
import { api, ApiError } from '../api/client';
import type { LegalEntity } from '../api/types';

/**
 * LM-5B — Reintegros Institucionales: ingresos de las entidades pagadoras (cabecera + comprobante),
 * distribución exacta entre licencias, historia, cuenta corriente por licencia y cubo de análisis
 * (dimensiones, bases de fecha, antigüedad, comparación de períodos, gráfico y exportación a Excel).
 */
const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api';
const clp = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n.toLocaleString('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 }));
const day = (v: string | null | undefined) => (v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : '—');
const msgOf = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
const TYPES = ['CCAF', 'ISAPRE', 'FONASA', 'COMPIN', 'MUTUAL', 'ISL', 'OTRA'];
const STATUS: Record<string, string> = { SIN_ASIGNAR: 'Sin asignar', EN_CONCILIACION: 'En conciliación', CONCILIADO: 'Conciliado', ANULADO: 'Anulado' };
const DIMS: Record<string, string> = { institution: 'Institución', gapCoverage: 'Cobertura de la brecha', institutionType: 'Tipo de institución', legalEntity: 'Empresa', employee: 'Colaborador', leave: 'Licencia', period: 'Período', financialStatus: 'Estado financiero', regime: 'Régimen', leaveType: 'Tipo de licencia' };
const MEASURES: Array<[string, string]> = [['projected', 'Proyectado'], ['projectedRecoverable', 'Recuperable proy.'], ['recognized', 'Reconocido'], ['recovered', 'Recuperado'], ['pending', 'Pendiente'], ['rejected', 'Rechazado'], ['difference', 'Dif. reconocido − proy.'], ['contributions', 'Aportes empresa'], ['gap', 'Brecha remun.'], ['gapCap', 'Brecha por tope'], ['gapCovered', 'Brecha cubierta'], ['contributionsPending', 'Aporte pend. pago']];
const AGING: Array<[string, string]> = [['notDue', 'No vencido'], ['d0_30', '0–30'], ['d31_60', '31–60'], ['d61_90', '61–90'], ['d91_180', '91–180'], ['d180', '> 180']];

type Measures = Record<string, number> & { licences: number; employees: number; days: number; recoveryPct: number | null; aging: Record<string, number> };
type Node = { dimension: string | null; key: string; label: string; level: number; measures: Measures; delta?: Record<string, number>; children?: Node[] };
type Cube = { root: Node; reconciled: boolean; dimensions: string[]; reimbursements: { count: number; received: number; allocated: number; unallocated: number; inReconciliation: number }; compareFrom: string | null; compareTo: string | null };
type Header = { id: string; legalEntityId: string; institutionType: string; institutionName: string; receiptDate: string; amount: number; reference: string; status: string; allocated: number; unallocated: number; documents: number; legalEntity?: { name: string } };
type HeaderDetail = Header & { notes: string | null; annulReason: string | null;
  allocations: { id: string; leaveId: string; leaveNumber: string; employee: string; reposo: string; amount: number; reversesId: string | null; reversed: boolean; createdBy: string | null }[];
  documents: { id: string; documentType: string; originalName: string; sizeBytes: number; uploadedAt: string }[];
  events: { id: string; action: string; detail: Record<string, unknown> | null; performedBy: string | null; performedAt: string }[] };
type Account = { leaveNumber: string; financialStatus: string; reimbursementRight: { kind: string | null; basis: string | null } | null; opening: { projected: number | null; projectedRecoverable: number; balance: number };
  movements: { id: string; date: string; type: string; amount: number; reference: string | null; reimbursement: { reference: string } | null; recognized: number | null; recovered: number; balance: number }[];
  closing: { recognized: number | null; recovered: number; rejected: number; target: number; balance: number; recoveries: number } };
type LeaveOption = { id: string; leaveNumber: string; startDate: string; endDate: string; payerType: string | null; employee: { firstName: string; lastName: string; rut: string } };

async function fetchFile(path: string, name: string) {
  const res = await fetch(`${API_URL}${path}`, { headers: { Authorization: `Bearer ${localStorage.getItem('gpr_token') ?? ''}` } });
  if (!res.ok) throw new ApiError(res.status, `Error ${res.status}`);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function LeaveAccount({ leaveId, onClose }: { leaveId: string; onClose: () => void }) {
  const [acc, setAcc] = useState<Account | null>(null), [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.get<Account>(`/institutional-reimbursements/leaves/${leaveId}/account`).then(setAcc).catch((e) => setErr(msgOf(e, 'Sin acceso a la cuenta corriente'))); }, [leaveId]);
  if (err) return <div className="alert alert-error">{err}</div>;
  if (!acc) return null;
  return (
    <div className="card">
      <h3>Cuenta corriente · licencia {acc.leaveNumber} <button className="btn" onClick={onClose}>Cerrar</button></h3>
      <p><small>{acc.reimbursementRight ? `Derecho a reembolso: ${acc.reimbursementRight.kind === 'CONVENIO' ? 'convenio de anticipo' : 'legal'} — ${acc.reimbursementRight.basis ?? ''}` : 'Sin derecho a reembolso: el subsidio es referencial'}</small></p>
      <table className="table">
        <thead><tr><th>Fecha</th><th>Movimiento</th><th>Referencia</th><th>Monto</th><th>Reconocido acum.</th><th>Recuperado acum.</th><th>Saldo por cobrar</th></tr></thead>
        <tbody>
          <tr><td>—</td><td>Apertura (proyección {clp(acc.opening.projected)})</td><td /><td /><td /><td /><td>{clp(acc.opening.balance)}</td></tr>
          {acc.movements.map((m) => <tr key={m.id}><td>{day(m.date)}</td><td>{m.type}</td><td>{m.reimbursement ? `Reintegro ${m.reimbursement.reference}` : m.reference ?? ''}</td><td>{clp(m.amount)}</td><td>{clp(m.recognized)}</td><td>{clp(m.recovered)}</td><td>{clp(m.balance)}</td></tr>)}
          <tr><td /><td><strong>Cierre</strong> · {acc.closing.recoveries} pago(s) · rechazado {clp(acc.closing.rejected)}</td><td /><td /><td>{clp(acc.closing.recognized)}</td><td>{clp(acc.closing.recovered)}</td><td><strong>{clp(acc.closing.balance)}</strong></td></tr>
        </tbody>
      </table>
    </div>
  );
}

function HeaderPanel({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [h, setH] = useState<HeaderDetail | null>(null), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [leaves, setLeaves] = useState<LeaveOption[]>([]), [rows, setRows] = useState<Array<{ leaveId: string; amount: string }>>([{ leaveId: '', amount: '' }]), [exact, setExact] = useState(true);
  const [file, setFile] = useState<File | null>(null), [account, setAccount] = useState<string | null>(null);
  const load = () => api.get<HeaderDetail>(`/institutional-reimbursements/${id}`).then((d) => {
    setH(d);
    api.get<{ items: LeaveOption[] }>(`/medical-leaves?legalEntityId=${d.legalEntityId}&payerType=${d.institutionType}&pageSize=100`).then((r) => setLeaves(r.items)).catch(() => setLeaves([]));
  }).catch((e) => setMsg({ ok: false, text: msgOf(e, 'No se pudo cargar el reintegro') }));
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [id]);
  const act = async (fn: () => Promise<unknown>, ok: string) => { setMsg(null); try { await fn(); setMsg({ ok: true, text: ok }); await load(); onChanged(); } catch (e) { setMsg({ ok: false, text: msgOf(e, 'Acción no permitida') }); } };
  if (!h) return msg ? <div className="alert alert-error">{msg.text}</div> : null;
  const sum = rows.reduce((a, r) => a + (Number(r.amount) || 0), 0);
  const uploadDoc = () => act(async () => {
    const fd = new FormData(); fd.append('documentType', 'COMPROBANTE_PAGO'); fd.append('file', file!);
    const res = await fetch(`${API_URL}/institutional-reimbursements/${id}/documents`, { method: 'POST', headers: { Authorization: `Bearer ${localStorage.getItem('gpr_token') ?? ''}` }, body: fd });
    if (!res.ok) { let m = `Error ${res.status}`; try { const b = await res.json(); m = b.message ?? m; } catch { /* */ } throw new ApiError(res.status, m); }
    setFile(null);
  }, 'Comprobante incorporado');
  return (
    <div className="card">
      <h3>Reintegro {h.reference} · {h.institutionName} · {STATUS[h.status] ?? h.status}</h3>
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      <dl className="detail-grid">
        <dt>Recibido</dt><dd>{clp(h.amount)} el {day(h.receiptDate)} ({h.institutionType})</dd>
        <dt>Asignado / por conciliar</dt><dd>{clp(h.allocated)} / <strong>{clp(h.unallocated)}</strong></dd>
        {h.annulReason && <><dt>Anulación</dt><dd>{h.annulReason}</dd></>}
      </dl>
      <h4>Comprobantes</h4>
      <ul>{h.documents.map((d) => <li key={d.id}>{d.originalName} ({Math.round(d.sizeBytes / 1024)} KB) <button className="btn" onClick={() => fetchFile(`/institutional-reimbursements/documents/${d.id}/download`, d.originalName).catch((e) => setMsg({ ok: false, text: msgOf(e, 'No se pudo descargar') }))}>Descargar</button></li>)}</ul>
      {h.status !== 'ANULADO' && <div><input type="file" accept=".pdf,.png,.jpg,.jpeg" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /> <button className="btn" disabled={!file} onClick={uploadDoc}>Incorporar comprobante</button></div>}
      <h4>Asignaciones a licencias</h4>
      <table className="table">
        <thead><tr><th>Licencia</th><th>Colaborador</th><th>Reposo</th><th>Monto</th><th /></tr></thead>
        <tbody>{h.allocations.map((a) => (
          <tr key={a.id}><td><button className="btn-link" onClick={() => setAccount(a.leaveId)}>{a.leaveNumber}</button></td><td>{a.employee}</td><td>{a.reposo}</td><td>{clp(a.amount)}{a.reversesId ? ' (reverso)' : a.reversed ? ' (revertida)' : ''}</td>
            <td>{!a.reversesId && !a.reversed && h.status !== 'ANULADO' && <button className="btn" onClick={() => { const reason = window.prompt('Motivo del reverso'); if (reason) void act(() => api.post(`/institutional-reimbursements/${id}/allocations/${a.id}/reverse`, { reason }), 'Asignación revertida'); }}>Revertir</button>}</td></tr>
        ))}</tbody>
      </table>
      {account && <LeaveAccount leaveId={account} onClose={() => setAccount(null)} />}
      {h.status !== 'ANULADO' && h.unallocated > 0 && (
        <>
          <h4>Distribuir el saldo por conciliar</h4>
          {rows.map((r, i) => (
            <div className="form-grid" key={i}>
              <label>Licencia<select value={r.leaveId} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, leaveId: e.target.value } : x)))}><option value="">—</option>
                {leaves.map((l) => <option key={l.id} value={l.id}>{l.leaveNumber} · {l.employee.firstName} {l.employee.lastName} · {day(l.startDate)} a {day(l.endDate)}</option>)}</select></label>
              <label>Monto<input type="number" min="0" step="1" value={r.amount} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} /></label>
            </div>
          ))}
          <p><button className="btn" onClick={() => setRows([...rows, { leaveId: '', amount: '' }])}>Agregar licencia</button> Distribución: {clp(sum)} de {clp(h.unallocated)} {exact && sum !== h.unallocated && <strong>(debe cuadrar exactamente)</strong>}</p>
          <label><input type="checkbox" checked={exact} onChange={(e) => setExact(e.target.checked)} /> Exigir cuadratura exacta con el saldo por conciliar</label>{' '}
          <button className="btn btn-primary" disabled={!rows.every((r) => r.leaveId && Number(r.amount) > 0)} onClick={() => act(() => api.post(`/institutional-reimbursements/${id}/allocations`, { exact, allocations: rows.map((r) => ({ leaveId: r.leaveId, amount: Number(r.amount) })) }).then(() => setRows([{ leaveId: '', amount: '' }])), 'Reintegro distribuido')}>Asignar</button>
        </>
      )}
      {h.status !== 'ANULADO' && h.allocated === 0 && <p><button className="btn" onClick={() => { const reason = window.prompt('Motivo de la anulación'); if (reason) void act(() => api.post(`/institutional-reimbursements/${id}/annul`, { reason }), 'Reintegro anulado'); }}>Anular reintegro</button></p>}
      <h4>Historia</h4>
      <ul>{h.events.map((e) => <li key={e.id}><small>{new Date(e.performedAt).toLocaleString('es-CL')} · {e.action} · {e.performedBy ?? ''}{e.detail && 'total' in e.detail ? ` · ${clp(Number(e.detail.total))}` : ''}{e.detail && 'reason' in e.detail ? ` · ${String(e.detail.reason)}` : ''}</small></li>)}</ul>
    </div>
  );
}

function Bars({ nodes }: { nodes: Node[] }) {
  const top = nodes.slice(0, 12), max = Math.max(1, ...top.map((n) => n.measures.recovered + n.measures.pending));
  const W = 640, row = 22, label = 200;
  return (
    <svg viewBox={`0 0 ${W} ${top.length * row + 24}`} width="100%" role="img" aria-label="Recuperado y pendiente por grupo">
      {top.map((n, i) => {
        const rw = ((W - label - 90) * n.measures.recovered) / max, pw = ((W - label - 90) * n.measures.pending) / max;
        return (
          <g key={n.key} transform={`translate(0, ${i * row})`}>
            <text x={label - 6} y={15} textAnchor="end" fontSize="11" fill="currentColor">{n.label.slice(0, 30)}</text>
            <rect x={label} y={4} width={rw} height={14} fill="#2f7d4f" />
            <rect x={label + rw} y={4} width={pw} height={14} fill="#d08b2c" />
            <text x={label + rw + pw + 4} y={15} fontSize="10" fill="currentColor">{clp(n.measures.recovered + n.measures.pending)}</text>
          </g>
        );
      })}
      <g transform={`translate(${label}, ${top.length * row + 8})`}><rect width="10" height="10" fill="#2f7d4f" /><text x="14" y="9" fontSize="10" fill="currentColor">Recuperado</text><rect x="90" width="10" height="10" fill="#d08b2c" /><text x="104" y="9" fontSize="10" fill="currentColor">Pendiente</text></g>
    </svg>
  );
}

function CubeView({ entities }: { entities: LegalEntity[] }) {
  const [q, setQ] = useState({ dimensions: ['institution', 'period'], dateBasis: 'LICENCIA', granularity: 'month', from: '', to: '', compareFrom: '', compareTo: '', dueDays: '30', asOf: '', legalEntityId: '', institutionType: '', financialStatus: '', sort: 'label', dir: 'asc' });
  const [cube, setCube] = useState<Cube | null>(null), [err, setErr] = useState<string | null>(null), [open, setOpen] = useState<Set<string>>(new Set(['']));
  const [account, setAccount] = useState<string | null>(null), [showAging, setShowAging] = useState(true);
  const params = () => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(q)) if (k === 'dimensions') p.set(k, (v as string[]).join(',')); else if (v) p.set(k, String(v)); return p; };
  const run = () => api.get<Cube>(`/institutional-reimbursements/cube?${params().toString()}`).then((c) => { setCube(c); setErr(null); }).catch((e) => setErr(msgOf(e, 'No se pudo calcular el cubo')));
  useEffect(() => { void run(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const toggleDim = (d: string) => setQ({ ...q, dimensions: q.dimensions.includes(d) ? q.dimensions.filter((x) => x !== d) : [...q.dimensions, d] });
  const exportAs = (format: 'xlsx' | 'csv') => { const p = params(); p.set('format', format); fetchFile(`/institutional-reimbursements/cube?${p.toString()}`, `reintegros_institucionales.${format}`).catch((e) => setErr(msgOf(e, 'No se pudo exportar'))); };
  const comparing = !!(cube?.compareFrom || cube?.compareTo);
  const rowsOf = (n: Node, path: string): ReactElement[] => {
    const isOpen = open.has(path), has = !!n.children?.length;
    const row = (
      <tr key={path || 'total'} className={n.level === 0 ? 'row-total' : has ? 'row-subtotal' : ''}>
        <td style={{ paddingLeft: `${n.level * 16 + 4}px` }}>
          {has && <button className="btn-link" onClick={() => setOpen((s) => { const x = new Set(s); if (x.has(path)) x.delete(path); else x.add(path); return x; })}>{isOpen ? '▾' : '▸'}</button>}{' '}
          {n.dimension === 'leave' ? <button className="btn-link" onClick={() => setAccount(n.key)}>{n.label}</button> : n.level === 0 ? <strong>{n.label}</strong> : n.label}
        </td>
        <td>{n.measures.licences}</td><td>{n.measures.employees}</td><td>{n.measures.days}</td>
        {MEASURES.map(([k]) => <td key={k}>{clp(n.measures[k])}{comparing && n.delta ? <><br /><small>Δ {clp(n.delta[k])}</small></> : null}</td>)}
        <td>{n.measures.recoveryPct === null ? '—' : `${n.measures.recoveryPct} %`}</td>
        {showAging && AGING.map(([k]) => <td key={k}>{clp(n.measures.aging[k])}</td>)}
      </tr>
    );
    return [row, ...(isOpen ? (n.children ?? []).flatMap((c) => rowsOf(c, `${path}/${c.dimension}:${c.key}`)) : [])];
  };
  return (
    <div className="card">
      <h3>Cubo de reintegros</h3>
      {err && <div className="alert alert-error">{err}</div>}
      <p>Dimensiones (en orden de anidación): {Object.entries(DIMS).map(([k, v]) => <label key={k} style={{ marginRight: 8 }}><input type="checkbox" checked={q.dimensions.includes(k)} onChange={() => toggleDim(k)} /> {v}{q.dimensions.includes(k) ? ` (${q.dimensions.indexOf(k) + 1})` : ''}</label>)}</p>
      <div className="form-grid">
        <label>Base de fecha<select value={q.dateBasis} onChange={(e) => setQ({ ...q, dateBasis: e.target.value })}><option value="LICENCIA">Inicio de la licencia</option><option value="RECONOCIMIENTO">Reconocimiento de la entidad</option><option value="RECEPCION">Recepción del dinero</option></select></label>
        <label>Granularidad<select value={q.granularity} onChange={(e) => setQ({ ...q, granularity: e.target.value })}><option value="month">Mes</option><option value="quarter">Trimestre</option><option value="year">Año</option></select></label>
        <label>Desde<input type="date" value={q.from} onChange={(e) => setQ({ ...q, from: e.target.value })} /></label>
        <label>Hasta<input type="date" value={q.to} onChange={(e) => setQ({ ...q, to: e.target.value })} /></label>
        <label>Comparar desde<input type="date" value={q.compareFrom} onChange={(e) => setQ({ ...q, compareFrom: e.target.value })} /></label>
        <label>Comparar hasta<input type="date" value={q.compareTo} onChange={(e) => setQ({ ...q, compareTo: e.target.value })} /></label>
        <label>Vencimiento (días)<input type="number" min="0" value={q.dueDays} onChange={(e) => setQ({ ...q, dueDays: e.target.value })} /></label>
        <label>Corte antigüedad<input type="date" value={q.asOf} onChange={(e) => setQ({ ...q, asOf: e.target.value })} /></label>
        <label>Empresa<select value={q.legalEntityId} onChange={(e) => setQ({ ...q, legalEntityId: e.target.value })}><option value="">Todas</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label>Tipo de institución<select value={q.institutionType} onChange={(e) => setQ({ ...q, institutionType: e.target.value })}><option value="">Todas</option>{TYPES.map((t) => <option key={t}>{t}</option>)}</select></label>
        <label>Ordenar por<select value={q.sort} onChange={(e) => setQ({ ...q, sort: e.target.value })}><option value="label">Nombre / período</option>{MEASURES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}<option value="days">Días</option><option value="licences">Licencias</option></select></label>
        <label>Sentido<select value={q.dir} onChange={(e) => setQ({ ...q, dir: e.target.value })}><option value="asc">Ascendente</option><option value="desc">Descendente</option></select></label>
        <div><button className="btn btn-primary" onClick={run}>Consultar</button> <button className="btn" onClick={() => exportAs('xlsx')}>Excel</button> <button className="btn" onClick={() => exportAs('csv')}>CSV</button></div>
      </div>
      {cube && (
        <>
          <p><small>Reintegros: {cube.reimbursements.count} · recibido {clp(cube.reimbursements.received)} · asignado {clp(cube.reimbursements.allocated)} · por conciliar {clp(cube.reimbursements.unallocated)} ({cube.reimbursements.inReconciliation} en conciliación) · conciliación detalle = subtotales = total: <strong>{cube.reconciled ? 'cuadra' : 'NO CUADRA'}</strong></small></p>
          {cube.root.children?.length ? <Bars nodes={cube.root.children} /> : null}
          <label><input type="checkbox" checked={showAging} onChange={(e) => setShowAging(e.target.checked)} /> Mostrar antigüedad del pendiente</label>
          <div style={{ overflowX: 'auto' }}>
            <table className="table">
              <thead><tr><th>{cube.dimensions.map((d) => DIMS[d]).join(' › ') || 'Total'}</th><th>Licencias</th><th>Colab.</th><th>Días</th>{MEASURES.map(([k, l]) => <th key={k}>{l}</th>)}<th>% recup.</th>{showAging && AGING.map(([k, l]) => <th key={k}>{l}</th>)}</tr></thead>
              <tbody>{rowsOf(cube.root, '').map((r, i) => <Fragment key={i}>{r}</Fragment>)}</tbody>
            </table>
          </div>
        </>
      )}
      {account && <LeaveAccount leaveId={account} onClose={() => setAccount(null)} />}
    </div>
  );
}

export function InstitutionalReimbursementsPanel({ entities }: { entities: LegalEntity[] }) {
  const [list, setList] = useState<Header[]>([]), [err, setErr] = useState<string | null>(null), [sel, setSel] = useState<string | null>(null);
  const [f, setF] = useState({ legalEntityId: '', institutionType: '', status: '' });
  const [n, setN] = useState({ legalEntityId: '', institutionType: 'ISAPRE', institutionName: '', receiptDate: '', amount: '', reference: '', notes: '' });
  const load = () => { const p = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]); return api.get<Header[]>(`/institutional-reimbursements?${p.toString()}`).then((d) => { setList(d); setErr(null); }).catch((e) => setErr(msgOf(e, 'Sin acceso a reintegros'))); };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const create = () => api.post<Header>('/institutional-reimbursements', { ...n, amount: Number(n.amount), notes: n.notes || undefined }).then((h) => { setSel(h.id); void load(); setN({ ...n, institutionName: '', receiptDate: '', amount: '', reference: '', notes: '' }); }).catch((e) => setErr(msgOf(e, 'No se pudo registrar el reintegro')));
  return (
    <div className="card">
      <h2>Reintegros institucionales</h2>
      {err && <div className="alert alert-error">{err}</div>}
      <h3>Registrar ingreso</h3>
      <div className="form-grid">
        <label>Empresa<select value={n.legalEntityId} onChange={(e) => setN({ ...n, legalEntityId: e.target.value })}><option value="">—</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label>Tipo<select value={n.institutionType} onChange={(e) => setN({ ...n, institutionType: e.target.value })}>{TYPES.map((t) => <option key={t}>{t}</option>)}</select></label>
        <label>Institución<input value={n.institutionName} maxLength={200} onChange={(e) => setN({ ...n, institutionName: e.target.value })} /></label>
        <label>Fecha de recepción<input type="date" value={n.receiptDate} onChange={(e) => setN({ ...n, receiptDate: e.target.value })} /></label>
        <label>Monto<input type="number" min="0" value={n.amount} onChange={(e) => setN({ ...n, amount: e.target.value })} /></label>
        <label>Referencia (transferencia / depósito)<input value={n.reference} maxLength={120} onChange={(e) => setN({ ...n, reference: e.target.value })} /></label>
        <div><button className="btn btn-primary" disabled={!n.legalEntityId || !n.institutionName || !n.receiptDate || !(Number(n.amount) > 0) || !n.reference} onClick={create}>Registrar</button></div>
      </div>
      <h3>Ingresos registrados</h3>
      <div className="form-grid">
        <label>Empresa<select value={f.legalEntityId} onChange={(e) => setF({ ...f, legalEntityId: e.target.value })}><option value="">Todas</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label>Tipo<select value={f.institutionType} onChange={(e) => setF({ ...f, institutionType: e.target.value })}><option value="">Todos</option>{TYPES.map((t) => <option key={t}>{t}</option>)}</select></label>
        <label>Estado<select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">Todos</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <div><button className="btn" onClick={load}>Filtrar</button></div>
      </div>
      <table className="table">
        <thead><tr><th>Recepción</th><th>Institución</th><th>Referencia</th><th>Monto</th><th>Asignado</th><th>Por conciliar</th><th>Estado</th><th>Comprobantes</th></tr></thead>
        <tbody>{list.map((h) => <tr key={h.id} onClick={() => setSel(h.id)} style={{ cursor: 'pointer' }}><td>{day(h.receiptDate)}</td><td>{h.institutionName} ({h.institutionType})</td><td>{h.reference}</td><td>{clp(h.amount)}</td><td>{clp(h.allocated)}</td><td>{clp(h.unallocated)}</td><td>{STATUS[h.status] ?? h.status}</td><td>{h.documents}</td></tr>)}</tbody>
      </table>
      {sel && <HeaderPanel id={sel} onChanged={load} />}
      <CubeView entities={entities} />
    </div>
  );
}
