import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, api } from '../api/client';
import { authInit } from '../api/session';
import { PersonSearch, type PersonHit } from '../components/PersonSearch';
import { SearchSelect } from '../components/SearchSelect';
import { todayCivil } from '../lib/datetime';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api';
const BASE = '/payroll-books';
const msg = (e: unknown) => (e as { message?: string })?.message ?? 'No fue posible completar la operación';
const clp = (n: number | undefined) => (n ? n.toLocaleString('es-CL') : '');
const GROUPS: Array<[string, string]> = [['HABERES', 'Haberes'], ['APORTES', 'Aportes del empleador'], ['DESCUENTOS', 'Descuentos'], ['TOTALES', 'Totales']];
const SUB: Record<string, string> = { IMPONIBLE_TRIBUTABLE: 'Imponibles y tributables', IMPONIBLE_NO_TRIBUTABLE: 'Imponibles no tributables', NO_IMPONIBLE_NO_TRIBUTABLE: 'No imponibles ni tributables', NO_IMPONIBLE_TRIBUTABLE: 'No imponibles, tributables' };

type Opt = { id: string; name: string };
type Options = { entities: Array<Opt & { rut: string | null }>; periods: Array<{ year: number; month: number; code: string | null }>; regimes: Array<Opt & { engineRegime: string | null }>; departments: Opt[]; establishments: Opt[]; costCenters: Opt[] };
type Col = { code: number; name: string; group: string; subgroup: string | null };
type Issue = { level: 'ERROR' | 'ADVERTENCIA'; code: number | null; message: string; employee?: string; rut?: string | null };
type Grp = { key: string; label: string; count: number; values: Record<number, number> };
type Row = { key: string; employeeId: string; name: string; rut: string | null; period: string; area: string; establishment: string; costCenter: string; regime: string; values: Record<number, number>; issues: Issue[]; gpr: { net: number } };
type Book = { meta: { legalEntity: { name: string; rut: string | null }; from: string; to: string; scope: 'OFICIAL' | 'PARCIAL'; dataStatus: string; catalog: { id: string; label: string }; mapping: { version: number; status: string }; employerConfig: { version: number } | null }; columns: Col[]; rows: Row[]; total: Grp; subtotals: { area: Grp[]; establishment: Grp[]; costCenter: Grp[] }; unmapped: Incident[]; issues: Issue[]; page: number; pageSize: number; totalRows: number; mode: string };
type Incident = { concept: string; type: 'SIN_CODIGO_OFICIAL' | 'RUT_SINDICAL_INVALIDO' | 'SIN_MAPEO'; amount: number; count: number; employerCost: boolean; blocking: boolean; effect: string; detail?: string };
const INC: Record<Incident['type'], string> = { SIN_CODIGO_OFICIAL: 'Sin código oficial DT', RUT_SINDICAL_INVALIDO: 'RUT sindical inválido', SIN_MAPEO: 'Sin mapeo' };
function Incidents({ list }: { list: Incident[] }) {
  if (!list.length) return null;
  return <details open style={{ margin: '6px 0' }}><summary>{list.length} concepto(s) que no se informan en el LRE · {list.filter((x) => x.blocking).length} bloquean la exportación</summary><table className="table"><thead><tr><th>Concepto</th><th>Incidencia</th><th className="num">Monto</th><th className="num">Líneas</th><th>Efecto en la exportación</th></tr></thead><tbody>{list.map((x) => <tr key={x.concept}><td>{x.concept}{x.employerCost ? ' (aporte del empleador)' : ''}</td><td>{INC[x.type]}{x.detail ? <><br /><small>{x.detail}</small></> : null}</td><td className="num">{clp(x.amount)}</td><td className="num">{x.count}</td><td style={{ whiteSpace: 'normal' }}>{x.blocking ? <b>Bloquea. </b> : null}{x.effect}</td></tr>)}</tbody></table></details>;
}
type Filters = { legalEntityId: string; period: string; toPeriod: string; laborRegimeId: string; departmentId: string; establishmentId: string; costCenterId: string; dataStatus: 'DEFINITIVA' | 'CALCULADA'; mode: 'RESUMEN' | 'DETALLE' };

const Err = ({ text }: { text: string | null }) => (text ? <p className="error" role="alert">{text}</p> : null);
const Page = ({ title, hint, children }: { title: string; hint: string; children: ReactNode }) => <div><div className="page-header"><h1>{title}</h1></div><p className="hint">{hint}</p>{children}</div>;
const STYLE = `
.lre-filters{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:8px 12px;align-items:end;margin:8px 0 12px}
.lre-filters label{display:flex;flex-direction:column;gap:3px;font-size:.85rem}
.lre-grid{overflow:auto;max-height:68vh;border:1px solid var(--border,#d0d7de);border-radius:6px}
.lre-grid table{border-collapse:separate;border-spacing:0;font-size:.8rem;min-width:100%}
.lre-grid th,.lre-grid td{padding:4px 6px;border-bottom:1px solid var(--border,#e2e8f0);border-right:1px solid var(--border,#eef2f6);white-space:nowrap;background:var(--surface,#fff)}
.lre-grid thead th{position:sticky;z-index:2;background:var(--surface-2,#eef3f8);font-weight:600}
.lre-grid thead tr:nth-child(1) th{top:0}.lre-grid thead tr:nth-child(2) th{top:26px}.lre-grid thead tr:nth-child(3) th{top:52px}
.lre-grid .fix{position:sticky;z-index:1}.lre-grid thead .fix{z-index:3}
.lre-grid .f0{left:0;min-width:210px}.lre-grid .f1{left:210px;min-width:100px}.lre-grid .f2{left:310px;min-width:70px}
.lre-grid .num{text-align:right;font-variant-numeric:tabular-nums}
.lre-grid tr.sub td{background:var(--surface-2,#f5f8fb);font-weight:600}.lre-grid tr.grand td{background:#1f3a5f;color:#fff;font-weight:700}
.lre-badge{display:inline-block;padding:2px 8px;border-radius:10px;font-size:.75rem;font-weight:600}
.lre-badge.of{background:#dcfce7;color:#166534}.lre-badge.pa{background:#ffedd5;color:#9a3412}.lre-badge.dr{background:#fef9c3;color:#854d0e}
.lre-issues li.ERROR{color:#b91c1c}.lre-issues li.ADVERTENCIA{color:#92400e}
`;

function query(f: Filters, extra: Record<string, string | number> = {}) {
  const [y, m] = f.period.split('-').map(Number);
  const [ty, tm] = (f.toPeriod || f.period).split('-').map(Number);
  const q: Record<string, string | number> = { legalEntityId: f.legalEntityId, year: y, month: m, dataStatus: f.dataStatus, mode: f.mode, ...extra };
  if (f.toPeriod && f.toPeriod !== f.period) { q.toYear = ty; q.toMonth = tm; }
  for (const k of ['laborRegimeId', 'departmentId', 'establishmentId', 'costCenterId'] as const) if (f[k]) q[k] = f[k];
  return q;
}
const qs = (q: Record<string, string | number>) => new URLSearchParams(Object.entries(q).map(([k, v]) => [k, String(v)])).toString();

async function postBinary(path: string, body: unknown) {
  const init = authInit();
  const res = await fetch(`${API_URL}${path}`, { method: 'POST', ...init, headers: { ...init.headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) { let m = `Error ${res.status}`; try { const j = await res.json(); m = Array.isArray(j.message) ? j.message.join(', ') : j.message ?? m; } catch { /* sin cuerpo */ } throw new ApiError(res.status, m); }
  const name = decodeURIComponent(/filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'documento');
  return { blob: await res.blob(), name };
}
async function getBinary(path: string) {
  const res = await fetch(`${API_URL}${path}`, authInit());
  if (!res.ok) { let m = `Error ${res.status}`; try { const j = await res.json(); m = j.message ?? m; } catch { /* */ } throw new ApiError(res.status, m); }
  const name = decodeURIComponent(/filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'archivo');
  return { blob: await res.blob(), name };
}
function save({ blob, name }: { blob: Blob; name: string }) { const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60_000); }

function useOptions() {
  const [o, setO] = useState<Options | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.get<Options>(`${BASE}/options`).then(setO).catch((e) => setError(msg(e))); }, []);
  return { o, error };
}

function FiltersBar({ o, f, set, person, setPerson }: { o: Options; f: Filters; set: (p: Partial<Filters>) => void; person: PersonHit | null; setPerson: (p: PersonHit | null) => void }) {
  const periods = o.periods.map((p) => p.code ?? `${p.year}-${String(p.month).padStart(2, '0')}`);
  return <div className="lre-filters">
    <label>Empresa o empleador<SearchSelect value={f.legalEntityId} onChange={(e) => set({ legalEntityId: e.target.value })} required>{o.entities.map((e) => <option key={e.id} value={e.id}>{e.name}{e.rut ? ` (${e.rut})` : ''}</option>)}</SearchSelect></label>
    <label>Año y mes<select value={f.period} onChange={(e) => set({ period: e.target.value })}>{periods.map((p) => <option key={p} value={p}>{p}</option>)}</select></label>
    <label>Hasta (consulta interna)<select value={f.toPeriod} onChange={(e) => set({ toPeriod: e.target.value })}><option value="">— mismo mes —</option>{periods.filter((p) => p >= f.period).map((p) => <option key={p} value={p}>{p}</option>)}</select></label>
    <label>Régimen laboral<select value={f.laborRegimeId} onChange={(e) => set({ laborRegimeId: e.target.value })}><option value="">Todos</option>{o.regimes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
    <label>Área o unidad<SearchSelect value={f.departmentId} onChange={(e) => set({ departmentId: e.target.value })}><option value="">Todas</option>{o.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</SearchSelect></label>
    <label>Establecimiento<SearchSelect value={f.establishmentId} onChange={(e) => set({ establishmentId: e.target.value })}><option value="">Todos</option>{o.establishments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</SearchSelect></label>
    <label>Centro de costo<SearchSelect value={f.costCenterId} onChange={(e) => set({ costCenterId: e.target.value })}><option value="">Todos</option>{o.costCenters.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</SearchSelect></label>
    <label>Estado de nómina<select value={f.dataStatus} onChange={(e) => set({ dataStatus: e.target.value as Filters['dataStatus'] })}><option value="DEFINITIVA">Definitivas (libro oficial)</option><option value="CALCULADA">Incluir calculadas (interno)</option></select></label>
    <label>Presentación<select value={f.mode} onChange={(e) => set({ mode: e.target.value as Filters['mode'] })}><option value="RESUMEN">Resumida</option><option value="DETALLE">Detallada por colaborador</option></select></label>
    <PersonSearch label="Colaborador (opcional)" value={person} onChange={setPerson} legalEntityId={f.legalEntityId || undefined} />
  </div>;
}

function IssueList({ issues, max = 12 }: { issues: Issue[]; max?: number }) {
  if (!issues.length) return null;
  return <details open={issues.some((i) => i.level === 'ERROR')}><summary>{issues.filter((i) => i.level === 'ERROR').length} error(es) · {issues.filter((i) => i.level === 'ADVERTENCIA').length} advertencia(s)</summary><ul className="lre-issues">{issues.slice(0, max).map((i, n) => <li key={n} className={i.level}>{i.employee ? `${i.employee}${i.rut ? ` (${i.rut})` : ''} — ` : ''}{i.code ? `[${i.code}] ` : ''}{i.message}</li>)}{issues.length > max && <li>… y {issues.length - max} más (descargue el informe)</li>}</ul></details>;
}

function Grid({ b, onPage }: { b: Book; onPage: (p: number) => void }) {
  const detail = b.mode === 'DETALLE';
  const groups = GROUPS.map(([g, label]) => ({ g, label, cols: b.columns.filter((c) => c.group === g) })).filter((x) => x.cols.length);
  const cols = groups.flatMap((x) => x.cols);
  const subs: Array<{ label: string; span: number; g: string }> = [];
  for (const c of cols) { const l = c.subgroup ? SUB[c.subgroup] ?? c.subgroup : ''; const last = subs[subs.length - 1]; if (last && last.label === l && last.g === c.group) last.span++; else subs.push({ label: l, span: 1, g: c.group }); }
  const idCols = detail ? 3 : 2;
  const totalRow = (g: Grp, cls: string, label?: string) => <tr key={`${cls}-${g.key}`} className={cls}><td className="fix f0" colSpan={detail ? 2 : 1}>{label ?? g.label}</td><td className={`fix ${detail ? 'f2' : 'f1'} num`}>{g.count}</td>{cols.map((c) => <td key={c.code} className="num">{clp(g.values[c.code])}</td>)}</tr>;
  const pages = Math.max(1, Math.ceil(b.totalRows / b.pageSize));
  return <>
    <div className="lre-grid"><table>
      <thead>
        <tr>{detail ? <><th className="fix f0" rowSpan={3}>Colaborador</th><th className="fix f1" rowSpan={3}>RUT</th><th className="fix f2" rowSpan={3}>Período</th></> : <><th className="fix f0" rowSpan={3}>Agrupación</th><th className="fix f1" rowSpan={3}>N°</th></>}{groups.map((x) => <th key={x.g} colSpan={x.cols.length}>{x.label}</th>)}</tr>
        <tr>{subs.map((s, i) => <th key={i} colSpan={s.span}>{s.label}</th>)}</tr>
        <tr>{cols.map((c) => <th key={c.code} className="num" title={c.name}>{c.code}<br /><small>{c.name.length > 26 ? `${c.name.slice(0, 25)}…` : c.name}</small></th>)}</tr>
      </thead>
      <tbody>
        {detail && b.rows.map((r) => <tr key={r.key}><td className="fix f0" title={`${r.area} · ${r.establishment} · ${r.costCenter}`}><Link to={`/payslip-lookup?employeeId=${r.employeeId}`}>{r.name}</Link>{r.issues.some((i) => i.level === 'ERROR') && <span title={r.issues.map((i) => i.message).join('\n')}> ⚠</span>}</td><td className="fix f1">{r.rut}</td><td className="fix f2">{r.period}</td>{cols.map((c) => <td key={c.code} className="num">{clp(r.values[c.code])}</td>)}</tr>)}
        {([['Por área', b.subtotals.area], ['Por establecimiento', b.subtotals.establishment], ['Por centro de costo', b.subtotals.costCenter]] as Array<[string, Grp[]]>).map(([t, gs]) => [<tr key={t} className="sub"><td className="fix f0" colSpan={idCols}>{t}</td>{cols.map((c) => <td key={c.code} />)}</tr>, ...gs.map((g) => totalRow(g, '', `  ${g.label}`))])}
        {totalRow(b.total, 'grand', 'TOTAL GENERAL')}
      </tbody>
    </table></div>
    {detail && pages > 1 && <div className="toolbar" style={{ marginTop: 6 }}><button className="btn" disabled={b.page <= 1} onClick={() => onPage(b.page - 1)}>Anterior</button><span> Página {b.page} de {pages} · {b.totalRows} filas </span><button className="btn" disabled={b.page >= pages} onClick={() => onPage(b.page + 1)}>Siguiente</button></div>}
  </>;
}

export function PayrollBookPage() {
  const { o, error: optErr } = useOptions();
  const [f, setF] = useState<Filters>({ legalEntityId: '', period: '', toPeriod: '', laborRegimeId: '', departmentId: '', establishmentId: '', costCenterId: '', dataStatus: 'DEFINITIVA', mode: 'RESUMEN' });
  const [person, setPerson] = useState<PersonHit | null>(null);
  const [book, setBook] = useState<Book | null>(null);
  const [conc, setConc] = useState<null | { checks: Array<{ name: string; book: number; gpr: number; difference: number; explainedByUnmapped: number; ok: boolean }>; corrections: Array<{ number: number; status: string; integrated: boolean }>; rowsWithErrors: number; rows: number }>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [, setPage] = useState(1);
  useEffect(() => { if (o && !f.legalEntityId && o.entities[0]) setF((x) => ({ ...x, legalEntityId: o.entities[0].id, period: o.periods[0] ? (o.periods[0].code ?? `${o.periods[0].year}-${String(o.periods[0].month).padStart(2, '0')}`) : '' })); }, [o, f.legalEntityId]);
  const q = useMemo(() => (f.legalEntityId && f.period ? query(f, person ? { employeeId: person.id } : {}) : null), [f, person]);
  const labels = useMemo(() => {
    if (!o) return [];
    const n = (list: Opt[], id: string) => list.find((x) => x.id === id)?.name;
    return [f.laborRegimeId && `Régimen: ${n(o.regimes, f.laborRegimeId)}`, f.departmentId && `Área: ${n(o.departments, f.departmentId)}`, f.establishmentId && `Establecimiento: ${n(o.establishments, f.establishmentId)}`, f.costCenterId && `Centro de costo: ${n(o.costCenters, f.costCenterId)}`, person && `Colaborador: ${person.fullName}`, f.toPeriod && f.toPeriod !== f.period && `Rango ${f.period} a ${f.toPeriod}`].filter(Boolean) as string[];
  }, [o, f, person]);
  const load = useCallback(async (p = 1) => {
    if (!q) return;
    setBusy(true); setError(null);
    try { setBook(await api.get<Book>(`${BASE}/remuneraciones?${qs({ ...q, page: p, pageSize: 100 })}`)); setPage(p); setConc(null); } catch (e) { setError(msg(e)); setBook(null); } finally { setBusy(false); }
  }, [q]);
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); setError(null); try { await fn(); } catch (e) { setError(msg(e)); } finally { setBusy(false); } };
  const print = () => act(async () => {
    const r = await api.post<{ html: string; emissionNumber: number }>(`${BASE}/remuneraciones/impresion`, { ...q, filterLabels: labels });
    const w = window.open('', '_blank');
    if (!w) throw new Error('El navegador bloqueó la ventana de impresión');
    w.document.open(); w.document.write(r.html); w.document.close(); w.focus(); setTimeout(() => w.print(), 400);
  });
  const pdf = () => act(async () => save(await postBinary(`${BASE}/remuneraciones/pdf`, { ...q, filterLabels: labels })));
  const reconcile = () => act(async () => setConc(await api.get(`${BASE}/remuneraciones/conciliacion?${qs(q!)}`)));
  if (optErr) return <Page title="Libro de Remuneraciones" hint=""><Err text={optErr} /></Page>;
  if (!o) return <p>Cargando…</p>;
  const m = book?.meta;
  return <Page title="Libro de Remuneraciones" hint="Nómina → Libros. Datos oficiales de las nóminas definitivas (regular más correcciones cerradas), sin recálculo, clasificados según el catálogo de la DT. El libro oficial es por empleador y mes completo; cualquier otro filtro produce un informe parcial.">
    <style>{STYLE}</style>
    <FiltersBar o={o} f={f} set={(p) => setF((x) => ({ ...x, ...p }))} person={person} setPerson={setPerson} />
    <div className="toolbar"><button className="btn btn-primary" disabled={busy || !q} onClick={() => void load(1)}>Consultar</button><button className="btn" disabled={busy || !book} onClick={print}>Imprimir</button><button className="btn" disabled={busy || !book} onClick={pdf}>Descargar PDF</button><button className="btn" disabled={busy || !book} onClick={reconcile}>Conciliar</button><Link className="btn" to="/payroll-books/lre">Exportar LRE para Mi DT</Link></div>
    <Err text={error} />
    {book && m && <>
      <p style={{ margin: '8px 0' }}><span className={`lre-badge ${m.scope === 'OFICIAL' ? 'of' : 'pa'}`}>{m.scope === 'OFICIAL' ? 'Libro oficial del empleador' : 'Informe parcial'}</span> {m.dataStatus !== 'DEFINITIVA' && <span className="lre-badge dr">Incluye nóminas calculadas</span>} {m.legalEntity.name} · RUT {m.legalEntity.rut ?? '—'} · {m.from === m.to ? m.from : `${m.from} a ${m.to}`} · {book.total.count} fila(s) · {m.catalog.label} · mapeo v{m.mapping.version} <b>{m.mapping.status}</b></p>
      <IssueList issues={book.issues} />
      <Incidents list={book.unmapped} />
      <Grid b={book} onPage={(p) => void load(p)} />
    </>}
    {conc && <div className="card" style={{ marginTop: 12 }}><h3>Conciliación</h3><table className="table"><thead><tr><th>Control</th><th className="num">Libro</th><th className="num">GPR</th><th className="num">Diferencia</th><th>Resultado</th></tr></thead><tbody>{conc.checks.map((c) => <tr key={c.name}><td>{c.name}</td><td className="num">{clp(c.book)}</td><td className="num">{clp(c.gpr)}</td><td className="num">{clp(c.difference) || '0'}</td><td>{c.ok ? (c.difference ? `Explicada por conceptos no informados (${clp(c.explainedByUnmapped)})` : 'Cuadra') : 'DIFERENCIA'}</td></tr>)}</tbody></table>
      <p>Correcciones del período: {conc.corrections.length ? conc.corrections.map((c) => `N°${c.number} ${c.status}${c.integrated ? ' (integrada)' : ' (no integra el libro)'}`).join(' · ') : 'ninguna'} · Filas con errores: {conc.rowsWithErrors} de {conc.rows}</p></div>}
  </Page>;
}

const SUBM: Array<[string, string]> = [['DECLARADO', 'Aceptado (declarado)'], ['DECLARADO_CON_OBSERVACIONES', 'Observado (declarado con observaciones)'], ['RECHAZADO', 'Rechazado'], ['RECTIFICADO', 'Rectificación aceptada'], ['RECTIFICADO_CON_OBSERVACIONES', 'Rectificación con observaciones'], ['FINALIZADO_CON_ERROR', 'Carga finalizada con error']];
type Emission = { id: string; number: number; kind: string; year: number; month: number; scope: string; status: string; rowCount: number; fileName: string | null; sha256: string; mappingStatus: string | null; rectifies: string | null; rectificationReason: string | null; createdBy: string; createdAt: string; submissions: Array<{ status: string; occurredOn: string; folio: string | null; notes: string; evidenceName: string | null; registeredBy: string }> };

export function LreExportPage() {
  const { o, error: optErr } = useOptions();
  const [le, setLe] = useState('');
  const [period, setPeriod] = useState('');
  const [result, setResult] = useState<null | { emissionId: string; number: number; status: string; fileName?: string; issues: Issue[]; rows?: number; rectifies?: string | null }>(null);
  const [list, setList] = useState<Emission[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [target, setTarget] = useState<Emission | null>(null);
  const [check, setCheck] = useState<null | { fileName: string; rows: number; ok: boolean; fileNameOk: boolean; structure: string[]; content: string[]; contentCount: number; unverified: string[] }>(null);
  useEffect(() => { if (o && !le && o.entities[0]) { setLe(o.entities[0].id); const p = o.periods[0]; if (p) setPeriod(p.code ?? `${p.year}-${String(p.month).padStart(2, '0')}`); } }, [o, le]);
  const reload = useCallback(() => { if (le) api.get<Emission[]>(`${BASE}/emissions?legalEntityId=${le}`).then(setList).catch((e) => setError(msg(e))); }, [le]);
  useEffect(reload, [reload]);
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); setError(null); try { await fn(); reload(); } catch (e) { setError(msg(e)); } finally { setBusy(false); } };
  const [y, mo] = period.split('-').map(Number);
  const upload = async (path: string, fd: FormData) => {
    const init = authInit();
    const r = await fetch(`${API_URL}${BASE}${path}`, { method: 'POST', ...init, body: fd });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new ApiError(r.status, Array.isArray(j.message) ? j.message.join(', ') : j.message ?? `Error ${r.status}`);
    return j;
  };
  const register = (form: HTMLFormElement) => act(async () => { await upload(`/emissions/${target!.id}/submissions`, new FormData(form)); setTarget(null); });
  const verify = (file: File) => act(async () => { const fd = new FormData(); fd.append('file', file); setCheck(await upload('/lre/verify', fd)); });
  if (optErr) return <Page title="Exportar LRE para Mi DT" hint=""><Err text={optErr} /></Page>;
  if (!o) return <p>Cargando…</p>;
  return <Page title="Exportar LRE para Mi DT" hint="Archivo oficial por empleador y mes completo, con las nóminas definitivas. GPR valida todos los campos contra el catálogo de la DT y genera el archivo CSV/TXT delimitado por punto y coma (ANSI). GPR no se conecta con la DT: la carga se realiza en Mi DT y su resultado se registra aquí con evidencia.">
    <style>{STYLE}</style>
    <div className="lre-filters">
      <label>Empresa o empleador<SearchSelect value={le} onChange={(e) => setLe(e.target.value)} required>{o.entities.map((e) => <option key={e.id} value={e.id}>{e.name}{e.rut ? ` (${e.rut})` : ''}</option>)}</SearchSelect></label>
      <label>Mes a declarar<select value={period} onChange={(e) => setPeriod(e.target.value)}>{o.periods.map((p) => { const c = p.code ?? `${p.year}-${String(p.month).padStart(2, '0')}`; return <option key={c} value={c}>{c}</option>; })}</select></label>
    </div>
    <div className="toolbar"><button className="btn btn-primary" disabled={busy || !le || !period} onClick={() => act(async () => setResult(await api.post(`${BASE}/lre/export`, { legalEntityId: le, year: y, month: mo, ext: 'csv', ...(reason.trim() ? { rectificationReason: reason.trim() } : {}) })))}>Validar y generar archivo</button><label className="btn">Verificar un archivo LRE<input type="file" accept=".csv,.txt" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void verify(f); e.target.value = ''; }} /></label><Link className="btn" to="/payroll-books/configuracion">Configuración LRE</Link></div>
    <label style={{ display: 'block', margin: '6px 0' }}>Motivo de rectificación (solo si el mes ya fue presentado en Mi DT)<textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} style={{ width: '100%' }} placeholder="Ej.: corrección N°2 cerrada que modifica haberes de 3 trabajadores" /></label>
    <Err text={error} />
    {check && <div className="card" style={{ marginTop: 10 }}><h3>Verificación local de {check.fileName}: {check.ok ? 'sin errores de estructura ni contenido' : 'con observaciones'}</h3><p>{check.rows} fila(s) · nombre del archivo {check.fileNameOk ? 'con formato RUT_AAAAMM' : 'NO sigue el formato RUT_AAAAMM'} · nada se envió a la DT.</p>{!!check.structure.length && <ul className="lre-issues">{check.structure.slice(0, 20).map((s, i) => <li key={i} className="ERROR">{s}</li>)}</ul>}{!!check.content.length && <ul className="lre-issues">{check.content.slice(0, 20).map((s, i) => <li key={i} className="ERROR">{s}</li>)}{check.contentCount > 20 && <li>… y {check.contentCount - 20} más</li>}</ul>}{!!check.unverified.length && <p className="hint">Pendiente de contrastar con la plantilla descargada de Mi DT: {check.unverified.join(' ')}</p>}</div>}
    {target && <form className="card lre-filters" style={{ marginTop: 10 }} onSubmit={(e) => { e.preventDefault(); void register(e.currentTarget); }}><h3 style={{ gridColumn: '1 / -1' }}>Resultado en Mi DT de la emisión N°{target.number} ({target.fileName})</h3><label>Resultado<select name="status" required>{SUBM.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label><label>Fecha<input type="date" name="occurredOn" required defaultValue={todayCivil()} /></label><label>Comprobante o folio de Mi DT<input name="folio" maxLength={100} /></label><label>Evidencia (PDF o imagen descargada de Mi DT)<input type="file" name="file" accept=".pdf,.png,.jpg,.jpeg" required /></label><label style={{ gridColumn: '1 / -1' }}>Observaciones<textarea name="notes" required minLength={10} rows={2} /></label><div className="toolbar"><button className="btn btn-primary" disabled={busy}>Registrar</button><button type="button" className="btn" onClick={() => setTarget(null)}>Cancelar</button></div></form>}
    {result && <div className="card" style={{ marginTop: 10 }}>
      <h3>Emisión N°{result.number}: {result.status === 'GENERADO' ? `archivo ${result.fileName} (${result.rows} trabajador(es))` : 'BLOQUEADA — corrija los errores'}</h3>
      {result.rectifies && <p className="hint">Reemplaza una exportación anterior del mismo mes: en Mi DT corresponde una rectificación.</p>}
      <IssueList issues={result.issues} max={30} />
      <div className="toolbar">{result.status === 'GENERADO' && <button className="btn" onClick={() => act(async () => save(await getBinary(`${BASE}/emissions/${result.emissionId}/file`)))}>Descargar archivo</button>}<button className="btn" onClick={() => act(async () => save(await getBinary(`${BASE}/emissions/${result.emissionId}/issues?legalEntityId=${le}`)))}>Informe de errores y advertencias</button></div>
    </div>}
    <h3 style={{ marginTop: 16 }}>Historial de emisiones (inalterable)</h3>
    <table className="table"><thead><tr><th>N°</th><th>Tipo</th><th>Período</th><th>Alcance</th><th>Estado</th><th>Filas</th><th>Mapeo</th><th>SHA-256</th><th>Emitido</th><th>Presentación en Mi DT</th><th /></tr></thead><tbody>{list.map((e) => <tr key={e.id}><td>{e.number}</td><td>{e.kind}</td><td>{e.year}-{String(e.month).padStart(2, '0')}</td><td>{e.scope}</td><td>{e.status}{e.rectifies ? <><br /><small title={e.rectificationReason ?? ''}>rectifica{e.rectificationReason ? `: ${e.rectificationReason.slice(0, 40)}` : ''}</small></> : null}</td><td>{e.rowCount}</td><td>{e.mappingStatus}</td><td title={e.sha256}>{e.sha256.slice(0, 10)}…</td><td>{e.createdBy}<br /><small>{new Date(e.createdAt).toLocaleString('es-CL')}</small></td><td>{e.submissions.length ? e.submissions.map((s, i) => <div key={i}>{SUBM.find(([k]) => k === s.status)?.[1] ?? s.status} · {s.occurredOn.slice(0, 10)}{s.folio ? ` · folio ${s.folio}` : ''} · {s.evidenceName}</div>) : (e.kind === 'EXPORTACION_LRE' && e.status === 'GENERADO' ? 'Generado, sin resultado registrado' : '')}</td><td>{e.kind === 'EXPORTACION_LRE' && e.status === 'GENERADO' && <><button className="btn" disabled={busy} onClick={() => act(async () => save(await getBinary(`${BASE}/emissions/${e.id}/file`)))}>Archivo</button><button className="btn" disabled={busy} onClick={() => setTarget(e)}>Registrar resultado</button></>}</td></tr>)}</tbody></table>
  </Page>;
}

type Mapping = { id: string; version: number; status: string; entries: Array<{ concept: string; treatment: string; lreCode?: number; basis: string }>; notes: string | null; createdBy: string; approvedBy: string | null; approvedAt: string | null; preparedBy: string | null; preparedAt: string | null; events: Array<{ event: string; notes: string | null; userEmail: string; createdAt: string }> };
type Suggest = { code: number | null; source: string };
type Suggestions = { employer: { name: string; rut: string | null; rutValid: boolean; address: string | null; city: string | null }; ccaf: Suggest; mutual: Suggest; commune: Suggest; taxType: Suggest; regimesPresent: string[] };
type Location = { id: string; scope: string; establishmentId: string | null; employeeId: string | null; regionCode: number; communeCode: number; validFrom: string; basis: string; createdBy: string };
type Catalog = { id: string; label: string; sha256: string; fields: Array<{ code: number; name: string; group: string }>; tables: Record<string, Record<string, string>>; format: { unverified?: string[] }; sources: Array<{ doc: string; url: string; sha256?: string }> };
type EmployerCfg = { version: number; regionCode: number | null; communeCode: number | null; ccafCode: number; mutualCode: number; taxType: number; regimes: Record<string, string>; basis: string; createdBy: string; createdAt: string } | null;
const REGIMES: Array<[string, string]> = [['CODIGO_TRABAJO', 'Código del Trabajo'], ['ESTATUTO_DOCENTE', 'Estatuto Docente (Ley 19.070)'], ['ASISTENTES_EDUCACION', 'Asistentes de la Educación'], ['APS_19378', 'Atención Primaria de Salud (Ley 19.378)']];

export function LreConfigPage() {
  const { o } = useOptions();
  const [cat, setCat] = useState<Catalog | null>(null);
  const [maps, setMaps] = useState<Mapping[]>([]);
  const [le, setLe] = useState('');
  const [cfg, setCfg] = useState<EmployerCfg>(null);
  const [draft, setDraft] = useState<Mapping['entries']>([]);
  const [commune, setCommune] = useState('');
  const [sug, setSug] = useState<Suggestions | null>(null);
  const [locs, setLocs] = useState<Location[]>([]);
  const [locPerson, setLocPerson] = useState<PersonHit | null>(null);
  const [locScope, setLocScope] = useState<'ESTABLECIMIENTO' | 'COLABORADOR'>('ESTABLECIMIENTO');
  const [locCommune, setLocCommune] = useState('');
  useEffect(() => setCommune(cfg?.communeCode ? String(cfg.communeCode) : sug?.commune.code ? String(sug.commune.code) : ''), [cfg, sug]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = useCallback(() => {
    api.get<Catalog>(`${BASE}/catalog`).then(setCat).catch((e) => setError(msg(e)));
    api.get<Mapping[]>(`${BASE}/mappings`).then((m) => { setMaps(m); setDraft((m.find((x) => x.status === 'BORRADOR') ?? m[0])?.entries ?? []); }).catch((e) => setError(msg(e)));
    if (le) {
      api.get<EmployerCfg>(`${BASE}/employer-config?legalEntityId=${le}`).then(setCfg).catch((e) => setError(msg(e)));
      api.get<Suggestions>(`${BASE}/employer-config/suggestions?legalEntityId=${le}`).then(setSug).catch((e) => setError(msg(e)));
      api.get<Location[]>(`${BASE}/service-locations?legalEntityId=${le}`).then(setLocs).catch((e) => setError(msg(e)));
    }
  }, [le]);
  useEffect(reload, [reload]);
  useEffect(() => { if (o && !le && o.entities[0]) setLe(o.entities[0].id); }, [o, le]);
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); setError(null); try { await fn(); reload(); } catch (e) { setError(msg(e)); } finally { setBusy(false); } };
  const amountCodes = (cat?.fields ?? []).filter((f) => ['HABERES', 'DESCUENTOS', 'APORTES'].includes(f.group));
  const draftRow = maps.find((m) => m.status === 'BORRADOR');
  const tables = cat?.tables ?? {};
  const saveCfg = (form: HTMLFormElement) => act(async () => {
    const d = Object.fromEntries(new FormData(form)) as Record<string, string>;
    await api.post(`${BASE}/employer-config`, { legalEntityId: le, regionCode: d.regionCode ? Number(d.regionCode) : null, communeCode: d.communeCode ? Number(d.communeCode) : null, ccafCode: Number(d.ccafCode), mutualCode: Number(d.mutualCode), taxType: Number(d.taxType), basis: d.basis, regimes: Object.fromEntries(REGIMES.filter(([k]) => d[`r_${k}`]).map(([k]) => [k, d[`r_${k}`]])) });
  });
  const regionOf = (c: number) => ([1201, 1202, 1301, 1302].includes(c) || Math.floor(c / 1000) === 15 ? 15 : c >= 10501 && c <= 10599 ? 14 : c >= 8401 && c <= 8499 ? 16 : Math.floor(c / 1000));
  const saveLoc = (form: HTMLFormElement) => act(async () => {
    const d = Object.fromEntries(new FormData(form)) as Record<string, string>;
    const c = Number(locCommune);
    await api.post(`${BASE}/service-locations`, { legalEntityId: le, scope: locScope, ...(locScope === 'ESTABLECIMIENTO' ? { establishmentId: d.establishmentId } : { employeeId: locPerson?.id }), communeCode: c, regionCode: regionOf(c), validFrom: d.validFrom, basis: d.basis });
  });
  const flow = (path: string, body: unknown = {}) => act(() => api.post(`${BASE}/mappings/${draftRow!.id}/${path}`, body));
  const present = sug?.regimesPresent ?? [];
  const def = (s: Suggest | undefined, cur: number | undefined | null) => (cur ?? s?.code ?? '');
  return <Page title="Configuración del LRE" hint="Catálogo oficial versionado de la DT, mapeo de conceptos GPR → códigos LRE (versionado; lo aprueba una persona distinta de su autor) y ficha LRE de cada empleador, incluida la decisión documentada sobre la inclusión de cada régimen laboral.">
    <style>{STYLE}</style><Err text={error} />
    {cat && <div className="card"><h3>Catálogo vigente: {cat.label}</h3><p className="hint">Id {cat.id} · {cat.fields.length} campos · SHA-256 {cat.sha256.slice(0, 16)}…</p><ul>{cat.sources.map((s) => <li key={s.url}><a href={s.url} target="_blank" rel="noreferrer">{s.doc}</a>{s.sha256 ? ` · SHA-256 ${s.sha256.slice(0, 12)}…` : ''}</li>)}</ul>{!!cat.format.unverified?.length && <p className="hint">Por verificar contra la plantilla de Mi DT: {cat.format.unverified.join(' ')}</p>}</div>}
    <h3>Ficha LRE del empleador</h3>
    {o && <label>Empleador <select value={le} onChange={(e) => setLe(e.target.value)}>{o.entities.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></label>}
    <p className="hint">{cfg ? `Versión ${cfg.version} registrada por ${cfg.createdBy} el ${new Date(cfg.createdAt).toLocaleString('es-CL')}. Cada cambio crea una versión nueva.` : 'Sin ficha: la exportación está bloqueada. Los valores propuestos provienen de GPR y deben confirmarse.'}</p>
    {sug && <div className="card"><b>Antecedentes que GPR ya registra</b><ul>
      <li>Empleador: {sug.employer.name} · RUT {sug.employer.rut ?? '—'} {sug.employer.rutValid ? '(válido)' : <b style={{ color: '#b91c1c' }}>(RUT no válido para el LRE)</b>} · {sug.employer.address ?? 'sin dirección'}{sug.employer.city ? `, ${sug.employer.city}` : ''}</li>
      <li>CCAF: {sug.ccaf.source}</li><li>Ley 16.744: {sug.mutual.source}</li><li>Comuna: {sug.commune.source}</li><li>Tipo de impuesto: {sug.taxType.source}</li>
      <li>Regímenes con contratos vigentes: {present.length ? present.map((r) => REGIMES.find(([k]) => k === r)?.[1] ?? r).join(', ') : 'ninguno'}. Solo ellos requieren decisión; los demás no participan y no bloquean.</li></ul></div>}
    <form key={`${le}-${cfg?.version ?? 0}`} className="lre-filters" onSubmit={(e) => { e.preventDefault(); void saveCfg(e.currentTarget); }}>
      <label>Región de prestación (1105)<select name="regionCode" key={commune} defaultValue={cfg?.regionCode ?? (commune ? regionOf(Number(commune)) : '')}><option value="">—</option>{Object.entries(tables.REGION ?? {}).map(([c, g]) => <option key={c} value={c}>{c} · {g}</option>)}</select></label>
      <label>Comuna de prestación (1106)<SearchSelect name="communeCode" value={commune} onChange={(e) => setCommune(e.target.value)}><option value="">—</option>{Object.entries(tables.COMUNA ?? {}).map(([c, g]) => <option key={c} value={c}>{g} ({c})</option>)}</SearchSelect></label>
      <label>CCAF (1110)<select name="ccafCode" defaultValue={def(sug?.ccaf, cfg?.ccafCode)} required><option value="">—</option>{Object.entries(tables.CCAF ?? {}).map(([c, g]) => <option key={c} value={c}>{g}</option>)}</select></label>
      <label>Organismo Ley 16.744 (1152)<select name="mutualCode" defaultValue={def(sug?.mutual, cfg?.mutualCode)} required><option value="">—</option>{Object.entries(tables.MUTUAL ?? {}).map(([c, g]) => <option key={c} value={c}>{g}</option>)}</select></label>
      <label>Tipo de impuesto (1170)<select name="taxType" defaultValue={cfg?.taxType ?? ''} required><option value="">—</option>{Object.entries(tables.TIPO_IMPUESTO ?? {}).map(([c, g]) => <option key={c} value={c}>{g}</option>)}</select></label>
      {REGIMES.filter(([k]) => present.includes(k) || (cfg?.regimes?.[k] && cfg.regimes[k] !== 'POR_DEFINIR')).map(([k, l]) => <label key={k}>{l}<select name={`r_${k}`} defaultValue={cfg?.regimes?.[k] ?? (k === 'CODIGO_TRABAJO' ? 'INCLUIR' : 'POR_DEFINIR')}><option value="INCLUIR">Incluir en el LRE</option><option value="EXCLUIR">Excluir del LRE</option><option value="POR_DEFINIR">Por definir (bloquea)</option></select></label>)}
      <label style={{ gridColumn: '1 / -1' }}>Fundamento (decisión jurídica, dictamen o documento de respaldo)<textarea name="basis" defaultValue="" required minLength={20} rows={2} /></label>
      <button className="btn btn-primary" disabled={busy || !le}>Registrar nueva versión</button>
    </form>
    <h3>Región y comuna de prestación por establecimiento o colaborador</h3>
    <p className="hint">Prevalecen sobre la ficha del empleador (primero el colaborador, luego su establecimiento). GPR no registra la dirección de los establecimientos: ingrese cada una con su respaldo.</p>
    <table className="table"><thead><tr><th>Alcance</th><th>Destino</th><th>Región</th><th>Comuna</th><th>Desde</th><th>Respaldo</th><th>Registró</th></tr></thead><tbody>{locs.length ? locs.map((l) => <tr key={l.id}><td>{l.scope}</td><td>{l.scope === 'ESTABLECIMIENTO' ? (o?.establishments.find((e) => e.id === l.establishmentId)?.name ?? l.establishmentId) : l.employeeId}</td><td>{tables.REGION?.[l.regionCode]}</td><td>{tables.COMUNA?.[l.communeCode]} ({l.communeCode})</td><td>{l.validFrom.slice(0, 10)}</td><td>{l.basis}</td><td>{l.createdBy}</td></tr>) : <tr><td colSpan={7}>Sin registros: se usa la ficha del empleador.</td></tr>}</tbody></table>
    <form className="lre-filters" onSubmit={(e) => { e.preventDefault(); void saveLoc(e.currentTarget); }}>
      <label>Alcance<select value={locScope} onChange={(e) => setLocScope(e.target.value as 'ESTABLECIMIENTO' | 'COLABORADOR')}><option value="ESTABLECIMIENTO">Establecimiento</option><option value="COLABORADOR">Colaborador</option></select></label>
      {locScope === 'ESTABLECIMIENTO' ? <label>Establecimiento<select name="establishmentId" required><option value="">—</option>{(o?.establishments ?? []).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></label> : <PersonSearch label="Colaborador" value={locPerson} onChange={setLocPerson} legalEntityId={le || undefined} />}
      <label>Comuna (la región se deduce)<SearchSelect value={locCommune} onChange={(e) => setLocCommune(e.target.value)} required><option value="">—</option>{Object.entries(tables.COMUNA ?? {}).map(([c, g]) => <option key={c} value={c}>{g} ({c})</option>)}</SearchSelect></label>
      <label>Vigente desde<input type="date" name="validFrom" required /></label>
      <label style={{ gridColumn: '1 / -1' }}>Respaldo (contrato, anexo o dirección del establecimiento)<input name="basis" required minLength={10} /></label>
      <button className="btn" disabled={busy || !le || !locCommune || (locScope === 'COLABORADOR' && !locPerson)}>Registrar prestación</button>
    </form>
    <h3>Mapeo de conceptos GPR → LRE</h3>
    <p className="hint">{maps.map((m) => `v${m.version} ${m.status}${m.status === 'BORRADOR' ? (m.preparedAt ? ` · presentado por ${m.preparedBy}` : ' · en preparación') : ''}${m.approvedBy ? ` (aprobó ${m.approvedBy})` : ''}`).join(' · ')}. Circuito: preparar y guardar → presentar a aprobación → revisión (opcional) → aprobación por otra persona (se compara por RUN). Ningún mapeo se aprueba automáticamente.</p>
    <table className="table"><thead><tr><th>Concepto GPR</th><th>Tratamiento</th><th>Código LRE</th><th>Fundamento</th></tr></thead><tbody>{draft.map((e, i) => <tr key={e.concept}><td>{e.concept}</td><td><select value={e.treatment} onChange={(ev) => setDraft(draft.map((x, j) => (j === i ? { ...x, treatment: ev.target.value } : x)))}><option value="CODIGO">Código LRE</option><option value="CUOTA_SINDICAL">Cuota sindical (3171–3180)</option><option value="INFORMATIVO">Informativo (no se informa)</option><option value="PENDIENTE">Pendiente</option></select></td><td>{e.treatment === 'CODIGO' && <select value={e.lreCode ?? ''} onChange={(ev) => setDraft(draft.map((x, j) => (j === i ? { ...x, lreCode: Number(ev.target.value) } : x)))}><option value="">—</option>{amountCodes.map((f) => <option key={f.code} value={f.code}>{f.code} · {f.name}</option>)}</select>}</td><td><input value={e.basis} onChange={(ev) => setDraft(draft.map((x, j) => (j === i ? { ...x, basis: ev.target.value } : x)))} style={{ width: '100%' }} /></td></tr>)}</tbody></table>
    <div className="toolbar"><button className="btn" disabled={busy} title="Agrega al borrador los conceptos activos del maestro que aún no tienen línea, con el código LRE que propone cada uno (o pendiente)" onClick={() => act(() => api.post(`${BASE}/mappings/propose-from-concepts`, {}))}>Proponer conceptos nuevos del maestro</button><button className="btn" disabled={busy} onClick={() => act(() => api.post(`${BASE}/mappings`, { entries: draft.map((e) => ({ concept: e.concept, treatment: e.treatment, ...(e.treatment === 'CODIGO' ? { lreCode: e.lreCode } : {}), basis: e.basis })), notes: 'Ajuste del borrador' }))}>Guardar borrador</button>{draftRow && !draftRow.preparedAt && <button className="btn" disabled={busy} onClick={() => flow('present', { notes: 'Presentado a aprobación' })}>Presentar v{draftRow.version} a aprobación</button>}{draftRow?.preparedAt && <><button className="btn" disabled={busy} onClick={() => { const n = window.prompt('Observación (mínimo 10 caracteres)'); if (n) void flow('review', { action: 'OBSERVAR', notes: n }); }}>Observar</button><button className="btn" disabled={busy} onClick={() => { const n = window.prompt('Motivo de la devolución (mínimo 10 caracteres)'); if (n) void flow('review', { action: 'DEVOLVER', notes: n }); }}>Devolver</button><button className="btn btn-primary" disabled={busy} onClick={() => flow('approve')}>Aprobar v{draftRow.version}</button></>}</div>
    {draftRow && <details><summary>Bitácora del mapeo v{draftRow.version} ({draftRow.events.length} evento(s))</summary><ul>{draftRow.events.map((ev, i) => <li key={i}>{new Date(ev.createdAt).toLocaleString('es-CL')} · {ev.event} · {ev.userEmail}{ev.notes ? ` — ${ev.notes}` : ''}</li>)}</ul></details>}
  </Page>;
}

export function HonorariosBookPage() {
  const [info, setInfo] = useState<{ message: string } | null>(null);
  useEffect(() => { api.get<{ message: string }>(`${BASE}/honorarios`).then(setInfo).catch(() => setInfo(null)); }, []);
  return <Page title="Libro de Honorarios" hint="Pendiente de habilitación."><div className="card"><p><span className="lre-badge dr">Pendiente de habilitación</span></p><p>{info?.message ?? 'Esta opción aún no tiene procesos activos.'}</p></div></Page>;
}
