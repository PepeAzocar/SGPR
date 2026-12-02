import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ApiError, api } from '../api/client';
import { authInit } from '../api/session';
import { SearchSelect } from '../components/SearchSelect';
import { todayCivil } from '../lib/datetime';

/**
 * PREV-01 · Nómina → Previred. Empresa y período → nómina previsional consolidada → validación previa →
 * cuadratura → generación → autorización por otra persona → descarga → registro de carga, declaración y pago
 * con evidencia → rectificaciones sin sobrescribir. GPR no se conecta con Previred.
 */
const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api';
const BASE = '/previred';
const msg = (e: unknown) => (e as { message?: string })?.message ?? 'No fue posible completar la operación';
const clp = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n.toLocaleString('es-CL'));
const pad2 = (n: number) => String(n).padStart(2, '0');

type Incident = { level: 'ERROR' | 'ADVERTENCIA'; field: number | null; message: string; origin: string; employee?: string; rut?: string | null };
type Row = { employeeId: string; name: string; rut: string | null; lineType: string; costCenter: string | null; fields: Record<number, string | number>; issues: Incident[] };
type Payroll = { meta: { legalEntity: { name: string; rut: string | null }; period: string; format: { id: string; label: string; unverified: string[]; sources: Array<{ doc: string; url: string; sha256: string }> }; ccafCode: string | null; mutualCode: string | null; caps: { afp: number | null; afc: number | null; uf: number | null; ufDate: string } }; rows: Row[]; issues: Incident[]; status: string; totals: { workers: number; lines: number } };
type Check = { name: string; gpr: number; file: number; difference: number; ok: boolean };
type Recon = { status: string; workers: number; lines: number; checks: Check[]; byInstitution: Record<string, unknown>; law21735: { cuentaIndividual: number; expectativaVida: number; rentabilidadProtegida: number; nota: string }; individual: Array<{ worker: string; rut: string | null; concept: string; amount: number; cause: string; origin: string }>; planillas: { emission: { number: number } | null; fileTotal: number; differences: Array<{ status: string; folio: string | null; total: number; difference: number }> }; monthOverMonth: null | Record<string, unknown> & { period: string } };
type Event = { id: string; status: string; occurredOn: string; folio: string | null; amounts: Record<string, number> | null; notes: string; evidenceName: string; registeredBy: string };
type Emission = { id: string; number: number; year: number; month: number; layout: string; status: string; workerCount: number; lineCount: number; fileName: string | null; sha256: string; rectifies: string | null; rectificationReason: string | null; createdBy: string; createdAt: string; authorizedBy: string | null; authorizedAt: string | null; events: Event[] };
const EVENTS: Array<[string, string]> = [['CARGADO', 'Cargado en Previred'], ['ACEPTADO', 'Aceptado por Previred'], ['OBSERVADO', 'Observado'], ['RECHAZADO', 'Rechazado'], ['DECLARADO', 'Declarado (planillas emitidas)'], ['PAGADO', 'Pagado'], ['RECTIFICADO', 'Rectificado']];
const lifecycle = (e: Emission) => (e.status === 'BLOQUEADO' ? 'Bloqueado por errores' : e.events.length ? EVENTS.find(([k]) => k === e.events[e.events.length - 1].status)?.[1] ?? e.events[e.events.length - 1].status : e.authorizedAt ? 'Autorizado (no cargado)' : 'Generado (pendiente de autorización)');

const Err = ({ text }: { text: string | null }) => (text ? <p className="error" role="alert">{text}</p> : null);
const Card = ({ title, children }: { title: string; children: ReactNode }) => <div className="card" style={{ marginTop: 12 }}><h3>{title}</h3>{children}</div>;
async function upload(path: string, fd: FormData) {
  const init = authInit();
  const r = await fetch(`${API_URL}${BASE}${path}`, { method: 'POST', ...init, body: fd });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, Array.isArray(j.message) ? j.message.join(', ') : j.message ?? `Error ${r.status}`);
  return j;
}
async function download(path: string) {
  const r = await fetch(`${API_URL}${BASE}${path}`, authInit());
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new ApiError(r.status, j.message ?? `Error ${r.status}`); }
  const name = decodeURIComponent(/filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') ?? '')?.[1] ?? 'previred.txt');
  const url = URL.createObjectURL(await r.blob()); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
function Issues({ list, max = 40 }: { list: Incident[]; max?: number }) {
  if (!list.length) return <p>Sin incidencias.</p>;
  return <details open={list.some((i) => i.level === 'ERROR')}><summary>{list.filter((i) => i.level === 'ERROR').length} error(es) · {list.filter((i) => i.level === 'ADVERTENCIA').length} advertencia(s)</summary>
    <table className="table"><thead><tr><th>Nivel</th><th>Trabajador</th><th>Campo</th><th>Incidencia</th><th>Corregir en</th></tr></thead><tbody>{list.slice(0, max).map((i, n) => <tr key={n}><td style={{ color: i.level === 'ERROR' ? '#b91c1c' : '#92400e' }}>{i.level}</td><td>{i.employee ? `${i.employee} (${i.rut ?? '—'})` : 'Empresa / general'}</td><td>{i.field ?? ''}</td><td style={{ whiteSpace: 'normal' }}>{i.message}</td><td>{i.origin}</td></tr>)}</tbody></table>
    {list.length > max && <p className="hint">… y {list.length - max} más.</p>}</details>;
}

const WORKER_TYPES: Array<[string, string]> = [['0', 'Activo (no pensionado)'], ['1', 'Pensionado y cotiza'], ['2', 'Pensionado y no cotiza o invalidez total'], ['3', 'Activo desde los 65 años (nunca pensionado)'], ['8', 'Exento de cotizar'], ['9', 'Pensionado por invalidez parcial']];
type WorkerData = { employeeId: string; rut: string | null; name: string; history: Array<{ id: string; funNumber: string | null; workerType: string | null; validFrom: string; basis: string; createdBy: string; createdAt: string }> };
/** CT-02: antecedentes Previred que la ficha no registra (N° de FUN de la Isapre y tipo de trabajador). Versionados e inalterables. */
function WorkersCard({ le }: { le: string }) {
  const [rows, setRows] = useState<WorkerData[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { if (le) api.get<WorkerData[]>(`${BASE}/workers?legalEntityId=${le}`).then(setRows).catch((e) => setError(msg(e))); }, [le]);
  useEffect(load, [load]);
  return <Card title="Antecedentes del trabajador para Previred (N° de FUN y tipo de trabajador)">
    <p className="hint">Solo lo que GPR no registra en otra parte: el N° de FUN del contrato Isapre (campo 76) y el tipo de trabajador de la Tabla N°5 (campo 12, p. ej. pensionado o exento). Cada registro exige respaldo, rige desde su fecha y no se modifica: un cambio es un registro nuevo. Sin registro, el trabajador se informa como activo (tipo 0).</p>
    <Err text={error} />
    <form className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }} onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); const form = e.currentTarget; setBusy(true); setError(null);
      api.post(`${BASE}/workers`, { legalEntityId: le, employeeId: f.get('employeeId'), funNumber: String(f.get('funNumber') ?? '').trim() || undefined, workerType: String(f.get('workerType') ?? '') || undefined, validFrom: f.get('validFrom'), basis: f.get('basis') })
        .then(() => { form.reset(); load(); }).catch((x) => setError(msg(x))).finally(() => setBusy(false)); }}>
      <label>Trabajador <select name="employeeId" required>{rows.map((r) => <option key={r.employeeId} value={r.employeeId}>{r.name} ({r.rut ?? 'sin RUT'})</option>)}</select></label>
      <label>N° de FUN <input name="funNumber" maxLength={16} pattern="[A-Za-z0-9-]{1,16}" /></label>
      <label>Tipo de trabajador <select name="workerType"><option value="">(sin cambio)</option>{WORKER_TYPES.map(([k, l]) => <option key={k} value={k}>{k} · {l}</option>)}</select></label>
      <label>Rige desde <input type="date" name="validFrom" required /></label>
      <label style={{ flex: '1 1 300px' }}>Respaldo (contrato de salud, resolución de pensión…) <input name="basis" required minLength={10} maxLength={1000} /></label>
      <button className="btn btn-primary" disabled={busy || !le}>Registrar</button>
    </form>
    {rows.some((r) => r.history.length) && <table className="table"><thead><tr><th>Trabajador</th><th>Rige desde</th><th>N° FUN</th><th>Tipo</th><th>Respaldo</th><th>Registró</th></tr></thead>
      <tbody>{rows.flatMap((r) => r.history.map((h) => <tr key={h.id}><td>{r.name}</td><td>{h.validFrom.slice(0, 10)}</td><td>{h.funNumber ?? '—'}</td><td>{h.workerType ? `${h.workerType} · ${WORKER_TYPES.find(([k]) => k === h.workerType)?.[1] ?? ''}` : '—'}</td><td style={{ whiteSpace: 'normal' }}>{h.basis}</td><td>{h.createdBy}<br /><small>{new Date(h.createdAt).toLocaleString('es-CL')}</small></td></tr>))}</tbody></table>}
  </Card>;
}

export function PreviredPage() {
  const [opts, setOpts] = useState<{ entities: Array<{ id: string; name: string; rut: string | null }>; periods: Array<{ year: number; month: number; code: string | null }> } | null>(null);
  const [le, setLe] = useState('');
  const [period, setPeriod] = useState('');
  const [payroll, setPayroll] = useState<Payroll | null>(null);
  const [recon, setRecon] = useState<Recon | null>(null);
  const [list, setList] = useState<Emission[]>([]);
  const [layout, setLayout] = useState<'FIJO' | 'VARIABLE'>('FIJO');
  const [reason, setReason] = useState('');
  const [result, setResult] = useState<null | { number: number; status: string; fileName?: string; issues: Incident[]; authorization?: string }>(null);
  const [target, setTarget] = useState<Emission | null>(null);
  const [check, setCheck] = useState<null | { fileName: string; lines: number; ok: boolean; structure: string[]; content: Array<{ message: string }>; contentCount: number }>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.get<NonNullable<typeof opts>>(`${BASE}/options`).then((o) => { setOpts(o); if (o.entities[0]) setLe(o.entities[0].id); const p = o.periods[0]; if (p) setPeriod(p.code ?? `${p.year}-${pad2(p.month)}`); }).catch((e) => setError(msg(e))); }, []);
  const [y, m] = period.split('-').map(Number);
  const q = le && y && m ? `legalEntityId=${le}&year=${y}&month=${m}` : '';
  const reload = useCallback(() => { if (le) api.get<Emission[]>(`${BASE}/emissions?legalEntityId=${le}`).then(setList).catch((e) => setError(msg(e))); }, [le]);
  useEffect(reload, [reload]);
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); setError(null); try { await fn(); reload(); } catch (e) { setError(msg(e)); } finally { setBusy(false); } };

  return <div>
    <div className="page-header"><h1>Archivo Previred</h1></div>
    <p className="hint">Nómina → Previred. Cotizaciones desde las nóminas definitivas (regular más correcciones cerradas), sin recálculo. Formato oficial de 105 campos ({payroll?.meta.format.label ?? 'versión 101, noviembre 2026'}). Generar el archivo no significa que Previred lo haya aceptado: cada etapa se registra con su comprobante.</p>
    <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
      <label>Empresa <SearchSelect value={le} onChange={(e) => setLe(e.target.value)}>{(opts?.entities ?? []).map((e) => <option key={e.id} value={e.id}>{e.name}{e.rut ? ` (${e.rut})` : ''}</option>)}</SearchSelect></label>
      <label>Período <select value={period} onChange={(e) => setPeriod(e.target.value)}>{(opts?.periods ?? []).map((p) => { const c = p.code ?? `${p.year}-${pad2(p.month)}`; return <option key={c} value={c}>{c}</option>; })}</select></label>
      <button className="btn btn-primary" disabled={busy || !q} onClick={() => act(async () => { setPayroll(await api.get(`${BASE}/payroll?${q}`)); setRecon(null); })}>1 · Nómina previsional y validación</button>
      <button className="btn" disabled={busy || !q} onClick={() => act(async () => setRecon(await api.get(`${BASE}/reconciliation?${q}`)))}>2 · Cuadratura</button>
      <label className="btn">Verificar un archivo<input type="file" accept=".txt,.csv" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) { const fd = new FormData(); fd.append('file', f); void act(async () => setCheck(await upload('/verify', fd))); } e.target.value = ''; }} /></label>
    </div>
    <Err text={error} />

    {payroll && <Card title={`Nómina previsional ${payroll.meta.period} · ${payroll.meta.legalEntity.name} · ${payroll.totals.workers} trabajador(es), ${payroll.totals.lines} línea(s) · ${payroll.status === 'VALIDADO' ? 'validada' : 'con errores'}`}>
      <p className="hint">CCAF {payroll.meta.ccafCode ?? 'sin dato'} · Mutual {payroll.meta.mutualCode ?? 'sin dato'} · Tope AFP/salud {clp(payroll.meta.caps.afp)} · Tope AFC {clp(payroll.meta.caps.afc)} (UF {clp(payroll.meta.caps.uf)} del {payroll.meta.caps.ufDate})</p>
      <Issues list={payroll.issues} />
      {!!payroll.rows.length && <div style={{ overflow: 'auto', maxHeight: '50vh' }}><table className="table"><thead><tr><th>Trabajador</th><th>Línea</th><th>Mov.</th><th className="num">Días</th><th className="num">Renta imp.</th><th className="num">AFP (28)</th><th className="num">SIS (29)</th><th className="num">Exp. vida (94)</th><th className="num">Rent. prot. (95)</th><th className="num">Salud</th><th className="num">AFC T/E</th><th className="num">Mutual/ISL</th><th>Estado</th></tr></thead>
        <tbody>{payroll.rows.map((r, i) => { const f = r.fields; return <tr key={i}><td>{r.name}<br /><small>{r.rut}</small></td><td>{r.lineType}</td><td>{f[15]}{f[16] ? ` ${f[16]}` : ''}</td><td className="num">{f[13]}</td><td className="num">{clp(Number(f[27]) || Number(f[64]))}</td><td className="num">{clp(Number(f[28]))}</td><td className="num">{clp(Number(f[29]))}</td><td className="num">{clp(Number(f[94]))}</td><td className="num">{clp(Number(f[95]))}</td><td className="num">{clp(Number(f[70]) + Number(f[80]) + Number(f[90]))}</td><td className="num">{clp(Number(f[101]))} / {clp(Number(f[102]))}</td><td className="num">{clp(Number(f[98]) + Number(f[71]))}</td><td>{r.issues.some((x) => x.level === 'ERROR') ? '⚠ con errores' : 'OK'}</td></tr>; })}</tbody></table></div>}
      {!!payroll.meta.format.unverified.length && <p className="hint">Por confirmar en la primera carga de prueba: {payroll.meta.format.unverified.join(' ')}</p>}
    </Card>}

    {recon && <Card title={`Cuadratura GPR → archivo Previred → planillas · ${recon.workers} trabajador(es)`}>
      <table className="table"><thead><tr><th>Concepto</th><th className="num">GPR (nómina)</th><th className="num">Archivo</th><th className="num">Diferencia</th><th>Resultado</th></tr></thead><tbody>{recon.checks.map((c) => <tr key={c.name}><td>{c.name}</td><td className="num">{clp(c.gpr)}</td><td className="num">{clp(c.file)}</td><td className="num">{clp(c.difference)}</td><td>{c.ok ? 'Cuadra' : 'DIFERENCIA'}</td></tr>)}</tbody></table>
      <p><b>Ley 21.735 (separada):</b> cuenta individual {clp(recon.law21735.cuentaIndividual)} · expectativa de vida {clp(recon.law21735.expectativaVida)} · rentabilidad protegida {clp(recon.law21735.rentabilidadProtegida)}. <span className="hint">{recon.law21735.nota}</span></p>
      <details><summary>Totales por institución</summary><pre style={{ whiteSpace: 'pre-wrap', fontSize: '0.8125rem' }}>{JSON.stringify(recon.byInstitution, null, 2)}</pre></details>
      {!!recon.individual.length && <><h4>Diferencias individuales</h4><table className="table"><thead><tr><th>Trabajador</th><th>Concepto</th><th className="num">Monto</th><th>Causa probable</th><th>Origen</th></tr></thead><tbody>{recon.individual.map((d, i) => <tr key={i}><td>{d.worker} ({d.rut})</td><td>{d.concept}</td><td className="num">{clp(d.amount)}</td><td style={{ whiteSpace: 'normal' }}>{d.cause}</td><td>{d.origin}</td></tr>)}</tbody></table></>}
      <h4>Planillas registradas</h4>{recon.planillas.differences.length ? <table className="table"><thead><tr><th>Estado</th><th>Folio</th><th className="num">Total planilla</th><th className="num">Diferencia vs archivo</th></tr></thead><tbody>{recon.planillas.differences.map((p, i) => <tr key={i}><td>{p.status}</td><td>{p.folio}</td><td className="num">{clp(p.total)}</td><td className="num">{clp(p.difference)}</td></tr>)}</tbody></table> : <p className="hint">Aún no hay planillas declaradas o pagadas registradas para el período.</p>}
      <h4>Comparación con el mes anterior</h4>{recon.monthOverMonth ? <pre style={{ whiteSpace: 'pre-wrap', fontSize: '0.8125rem' }}>{JSON.stringify(recon.monthOverMonth, null, 2)}</pre> : <p className="hint">El mes anterior no tiene nómina definitiva para comparar.</p>}
    </Card>}

    <Card title="3 · Generar el archivo">
      <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
        <label>Formato <select value={layout} onChange={(e) => setLayout(e.target.value as 'FIJO' | 'VARIABLE')}><option value="FIJO">Largo fijo por posición (105 campos)</option><option value="VARIABLE">Largo variable por separador «;»</option></select></label>
        <button className="btn btn-primary" disabled={busy || !q} onClick={() => act(async () => setResult(await api.post(`${BASE}/generate`, { legalEntityId: le, year: y, month: m, format: layout, ...(reason.trim() ? { rectificationReason: reason.trim() } : {}) })))}>Validar y generar</button>
      </div>
      <label style={{ display: 'block' }}>Motivo de rectificación (solo si el período ya fue declarado o pagado)<textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} style={{ width: '100%' }} /></label>
      {result && <><p><b>Emisión N°{result.number}: {result.status === 'GENERADO' ? `archivo ${result.fileName}. ${result.authorization ?? ''}` : 'BLOQUEADA — corrija las incidencias en su módulo de origen'}</b></p><Issues list={result.issues} /></>}
    </Card>

    {check && <Card title={`Verificación local de ${check.fileName}: ${check.ok ? 'sin errores' : 'con observaciones'}`}><p>{check.lines} línea(s). Nada se envió a Previred.</p><ul>{check.structure.slice(0, 20).map((s, i) => <li key={i}>{s}</li>)}{check.content.slice(0, 20).map((s, i) => <li key={`c${i}`}>{s.message}</li>)}</ul></Card>}

    {target && <form className="card" style={{ marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); const raw = String(fd.get('amountsText') ?? ''); fd.delete('amountsText'); const amounts = Object.fromEntries(raw.split(/\n/).map((l) => l.split(/[:=;]/)).filter((p) => p.length === 2 && p[0].trim()).map(([k, v]) => [k.trim(), Number(v.replace(/[^\d-]/g, ''))])); if (Object.keys(amounts).length) fd.append('amounts', JSON.stringify(amounts)); void act(async () => { await upload(`/emissions/${target.id}/events`, fd); setTarget(null); }); }}>
      <h3>Resultado en Previred de la emisión N°{target.number}</h3>
      <label>Estado <select name="status">{EVENTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>{' '}
      <label>Fecha <input type="date" name="occurredOn" required defaultValue={todayCivil()} /></label>{' '}
      <label>Folio o comprobante <input name="folio" maxLength={100} /></label>
      <label style={{ display: 'block' }}>Montos de la planilla por institución (uno por línea, «Institución: monto»; obligatorio para Declarado y Pagado)<textarea name="amountsText" rows={3} style={{ width: '100%' }} placeholder={'AFP Habitat: 1234567\nFonasa: 345678'} /></label>
      <label style={{ display: 'block' }}>Observaciones<textarea name="notes" required minLength={10} rows={2} style={{ width: '100%' }} /></label>
      <label>Evidencia (comprobante, planilla o informe) <input type="file" name="file" accept=".pdf,.png,.jpg,.jpeg" required /></label>
      <div className="toolbar"><button className="btn btn-primary" disabled={busy}>Registrar</button><button type="button" className="btn" onClick={() => setTarget(null)}>Cancelar</button></div>
    </form>}

    <WorkersCard le={le} />

    <Card title="4 · Historial: autorización, descarga, carga, declaración, pago y rectificaciones">
      <table className="table"><thead><tr><th>N°</th><th>Período</th><th>Formato</th><th>Estado</th><th>Trabajadores</th><th>Generó</th><th>Autorizó</th><th>Etapas registradas</th><th /></tr></thead>
        <tbody>{list.map((e) => <tr key={e.id}><td>{e.number}</td><td>{e.year}-{pad2(e.month)}</td><td>{e.layout}</td><td>{lifecycle(e)}{e.rectifies ? <><br /><small title={e.rectificationReason ?? ''}>rectifica · {e.rectificationReason?.slice(0, 40)}</small></> : null}</td><td>{e.workerCount}</td><td>{e.createdBy}<br /><small>{new Date(e.createdAt).toLocaleString('es-CL')}</small></td><td>{e.authorizedBy ?? '—'}</td><td>{e.events.map((v) => <div key={v.id}>{EVENTS.find(([k]) => k === v.status)?.[1] ?? v.status} · {v.occurredOn.slice(0, 10)}{v.folio ? ` · folio ${v.folio}` : ''}</div>)}</td>
          <td>{e.status === 'GENERADO' && <>{!e.authorizedAt && <button className="btn" disabled={busy} onClick={() => { const n = window.prompt('Autorizar la descarga: indique lo revisado (mínimo 10 caracteres)'); if (n) void act(() => api.post(`${BASE}/emissions/${e.id}/authorize`, { notes: n })); }}>Autorizar</button>}{e.authorizedAt && <button className="btn" disabled={busy} onClick={() => act(() => download(`/emissions/${e.id}/file`))}>Descargar</button>}{e.authorizedAt && <button className="btn" disabled={busy} onClick={() => setTarget(e)}>Registrar resultado</button>}</>}</td></tr>)}</tbody></table>
    </Card>
  </div>;
}
