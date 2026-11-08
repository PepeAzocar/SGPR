import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import type { AfpEntity, ContributionMode, PensionProductType } from '../api/types';
import { civil } from './AfpTab';
import { MaintainerAuditPanel, type AuditRow } from './MaintainerAuditPanel';
import { LockButton, PayrollLockPanel, type PayrollLock } from './PayrollLockPanel';

type Status = 'ACTIVE' | 'SUSPENDED' | 'FINISHED' | 'ANNULLED' | 'REGULARIZED';
interface Row {
  id: string; productType: PensionProductType; institutionId: string; institution: { id: string; name: string } | null; taxRegime: string | null; contributionMode: ContributionMode;
  amount: number | null; percentage: number | null; currency: string | null; fundType: string | null; effectiveFrom: string; effectiveTo: string | null; status: Status;
  payrollDeduction: boolean; contractNumber: string | null; notes: string | null; protectedPeriods: string[]; approvedIn: string[]; usedMonths: string[]; removable: boolean; auditCount: number; payrollLocks: PayrollLock[]; regularizationHold: number | null;
}
interface Scenario { baseTributable: number; impuestoUnico: number; liquido: number; apvA: number; apvB: number; blocks: string[] }
interface Official { tipo: string; estado: string; proceso: string | null; baseTributable: number; liquido: number; impuestoUnico: number; apv: number }
interface Simulation { period: string; product: { regimenVigente: string; regimenSimulado: string }; oficial: { regular: Official | null; correccion: Official | null }; vigente: Scenario; simulado: Scenario; diferencia: { baseTributable: number; impuestoUnico: number; liquido: number } }

const PRODUCTS: PensionProductType[] = ['APV', 'CAV', 'COTIZACION_VOLUNTARIA', 'DEPOSITO_CONVENIDO'];
const STATUS: Record<Status, string> = { ACTIVE: 'Vigente', SUSPENDED: 'Suspendido', FINISHED: 'Finalizado', ANNULLED: 'Anulado', REGULARIZED: 'Regularizado' };
const FIELDS: Record<string, string> = { institutionId: 'Institución', taxRegime: 'Régimen', contributionMode: 'Modalidad', amount: 'Monto', percentage: 'Porcentaje', currency: 'Moneda', fundType: 'Fondo', effectiveFrom: 'Vigente desde', effectiveTo: 'Vigente hasta', status: 'Estado', payrollDeduction: 'Descuento por planilla', contractNumber: 'N° contrato', notes: 'Observaciones', baseTributable: 'Base tributable', impuestoUnico: 'Impuesto Único', liquido: 'Líquido' };
const msg = (e: unknown, fb: string) => (e instanceof ApiError ? e.message : fb);
const clp = (n: number) => `$${Math.round(n).toLocaleString('es-CL')}`;
const hasRegime = (t: PensionProductType) => t === 'APV' || t === 'COTIZACION_VOLUNTARIA';
const value = (p: Row) => (p.contributionMode === 'MONTO' ? (p.currency === 'UF' ? `${p.amount} UF` : clp(p.amount ?? 0)) : `${p.percentage}%`);
const empty = { productType: 'APV' as PensionProductType, institutionId: '', taxRegime: '', contributionMode: 'MONTO' as ContributionMode, amount: '', percentage: '', currency: 'CLP', fundType: '', effectiveFrom: '', contractNumber: '', notes: '' };
type Terms = typeof empty;

function TermsFields({ f, set, afps, locked = false, fixedProduct = false }: { f: Terms; set: (t: Terms) => void; afps: AfpEntity[]; locked?: boolean; fixedProduct?: boolean }) {
  return (
    <>
      <label>Tipo de producto<select disabled={locked || fixedProduct} value={f.productType} onChange={(e) => set({ ...f, productType: e.target.value as PensionProductType })}>{PRODUCTS.map((t) => <option key={t} value={t}>{t}</option>)}</select></label>
      <label>Institución<select disabled={locked} value={f.institutionId} onChange={(e) => set({ ...f, institutionId: e.target.value })} required><option value="">Seleccionar...</option>{afps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
      {hasRegime(f.productType) && <label>Régimen tributario<select disabled={locked} required value={f.taxRegime} onChange={(e) => set({ ...f, taxRegime: e.target.value })}><option value="">Seleccionar...</option><option value="A">A</option><option value="B">B</option></select></label>}
      <label>Modalidad de aporte<select disabled={locked} value={f.contributionMode} onChange={(e) => set({ ...f, contributionMode: e.target.value as ContributionMode })}><option value="MONTO">Monto</option><option value="PORCENTAJE">Porcentaje</option></select></label>
      {f.contributionMode === 'MONTO' ? <>
        <label>Monto<input type="number" step="any" min="0" required disabled={locked} value={f.amount} onChange={(e) => set({ ...f, amount: e.target.value })} /></label>
        <label>Moneda<select disabled={locked} value={f.currency} onChange={(e) => set({ ...f, currency: e.target.value })}><option value="CLP">Pesos</option><option value="UF">UF</option></select></label>
      </> : <label>Porcentaje (%)<input type="number" step="0.0001" min="0" max="100" required disabled={locked} value={f.percentage} onChange={(e) => set({ ...f, percentage: e.target.value })} /></label>}
      <label>Tipo de fondo<select disabled={locked} value={f.fundType} onChange={(e) => set({ ...f, fundType: e.target.value })}><option value="">-</option>{['A', 'B', 'C', 'D', 'E'].map((x) => <option key={x} value={x}>{x}</option>)}</select></label>
      <label>N° de contrato/convenio<input maxLength={50} value={f.contractNumber} onChange={(e) => set({ ...f, contractNumber: e.target.value })} /></label>
      <label>Observaciones<input maxLength={500} value={f.notes} onChange={(e) => set({ ...f, notes: e.target.value })} /></label>
    </>
  );
}

/** Ficha Persona → Ahorro: alta, edición, suspensión, reactivación, baja, historial y simulación de régimen. */
export function PensionSavingsTab({ employeeId, onChange }: { employeeId: string; onChange: () => Promise<void> }) {
  const [afps, setAfps] = useState<AfpEntity[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [form, setForm] = useState(empty);
  const [mode, setMode] = useState<'none' | 'new' | { edit: Row } | { remove: Row } | { status: Row; target: 'suspend' | 'reactivate' } | { simulate: Row } | { detail: Row } | { lock: Row }>('none');
  const [filter, setFilter] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [audit, setAudit] = useState<{ row: Row; items: AuditRow[] } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => { setRows(await api.get<Row[]>(`/employee-pension-savings?employeeId=${employeeId}`)); }, [employeeId]);
  useEffect(() => { api.get<AfpEntity[]>('/afp-entities').then(setAfps).catch(() => setAfps([])); load().catch((e) => setError(msg(e, 'No se pudo cargar el ahorro previsional'))); }, [load]);
  const names = useMemo(() => Object.fromEntries(afps.map((a) => [a.id, a.name])), [afps]);
  const visible = rows.filter((r) => !filter || r.status === filter);
  const done = async (text: string) => { setNotice(text); setMode('none'); setForm(empty); await load(); await onChange(); };

  async function create(e: FormEvent) {
    e.preventDefault(); setError(null); setNotice(null); setBusy(true);
    try {
      const r = await api.post<{ closedPrevious: { effectiveTo: string } | null }>('/employee-pension-savings', {
        employeeId, productType: form.productType, institutionId: form.institutionId, taxRegime: hasRegime(form.productType) ? form.taxRegime : undefined, contributionMode: form.contributionMode,
        amount: form.contributionMode === 'MONTO' ? Number(form.amount) : undefined, percentage: form.contributionMode === 'PORCENTAJE' ? Number(form.percentage) : undefined, currency: form.currency,
        fundType: form.fundType || undefined, effectiveFrom: form.effectiveFrom, contractNumber: form.contractNumber || undefined, notes: form.notes || undefined,
      });
      await done(`Producto registrado desde el ${civil(form.effectiveFrom)}.${r.closedPrevious ? ` El anterior se cerró el ${civil(r.closedPrevious.effectiveTo)}.` : ''}`);
    } catch (err) { setError(msg(err, 'No se pudo registrar el producto de ahorro')); } finally { setBusy(false); }
  }

  const close = () => setMode('none');
  const newValidity = (r: Row) => (r.status === 'ACTIVE' && !r.effectiveTo ? (day: string) => { setForm({ ...empty, productType: r.productType, institutionId: r.institutionId, taxRegime: r.taxRegime ?? '', contributionMode: r.contributionMode, amount: r.amount?.toString() ?? '', percentage: r.percentage?.toString() ?? '', currency: r.currency ?? 'CLP', fundType: r.fundType ?? '', effectiveFrom: day, contractNumber: r.contractNumber ?? '' }); setError(null); setMode('new'); } : undefined);
  const simulator = (r: Row) => (hasRegime(r.productType) && r.status !== 'ANNULLED' ? () => { setError(null); setMode({ simulate: r }); } : undefined);
  return (
    <div>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="success" role="status">{notice}</p>}
      <div className="page-header">
        <p className="hint">APV, Cuenta 2, cotización voluntaria y depósito convenido. Un colaborador puede tener varios tipos a la vez. Los cambios exigen motivo y quedan en el historial.</p>
        <div className="row-actions">
          <label>Estado <select aria-label="Filtrar por estado" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="">Todos</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <button onClick={() => { setMode(mode === 'new' ? 'none' : 'new'); setError(null); }}>{mode === 'new' ? 'Cancelar' : 'Agregar producto'}</button>
        </div>
      </div>

      {mode === 'new' && (
        <form className="card form-grid" onSubmit={create}>
          <TermsFields f={form} set={setForm} afps={afps.filter((a) => a.isActive)} />
          <label>Vigente desde<input type="date" min="1900-01-01" max="2200-12-31" value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} required /></label>
          <div className="form-actions"><button type="submit" disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button></div>
        </form>
      )}
      {typeof mode === 'object' && 'edit' in mode && <EditForm key={mode.edit.id} row={mode.edit} afps={afps} onCancel={close} onDone={(t) => void done(t)} onError={setError} onSimulate={simulator(mode.edit)} onNewValidity={newValidity(mode.edit)} />}
      {typeof mode === 'object' && 'lock' in mode && <PayrollLockPanel subject={`${mode.lock.productType} desde ${civil(mode.lock.effectiveFrom)}`} locks={mode.lock.payrollLocks} regularize={hasRegime(mode.lock.productType) ? { type: 'PENSION_SAVING', id: mode.lock.id } : undefined} onSimulate={simulator(mode.lock)} onNewValidity={newValidity(mode.lock)} onClose={close} />}
      {typeof mode === 'object' && 'remove' in mode && <RemoveForm row={mode.remove} onCancel={close} onDone={(t) => void done(t)} onError={setError} />}
      {typeof mode === 'object' && 'status' in mode && <StatusForm row={mode.status} target={mode.target} onCancel={close} onDone={(t) => void done(t)} onError={setError} />}
      {typeof mode === 'object' && 'simulate' in mode && <SimulationPanel key={mode.simulate.id} row={mode.simulate} onClose={close} onError={setError} afterRun={load} />}
      {typeof mode === 'object' && 'detail' in mode && (
        <div className="card"><div className="page-header"><h3>Detalle del producto</h3><button className="secondary" onClick={close}>Cerrar</button></div>
          <dl className="compact"><dt>Producto</dt><dd>{mode.detail.productType}</dd><dt>Institución</dt><dd>{mode.detail.institution?.name}</dd><dt>Régimen</dt><dd>{mode.detail.taxRegime ?? '—'}</dd><dt>Aporte</dt><dd>{value(mode.detail)}</dd><dt>Fondo</dt><dd>{mode.detail.fundType ?? '—'}</dd><dt>Vigencia</dt><dd>{civil(mode.detail.effectiveFrom)} – {mode.detail.effectiveTo ? civil(mode.detail.effectiveTo) : 'Vigente'}</dd><dt>N° contrato</dt><dd>{mode.detail.contractNumber ?? '—'}</dd><dt>Usado en nómina</dt><dd>{mode.detail.usedMonths.join(', ') || 'Nunca'}</dd><dt>Observaciones</dt><dd>{mode.detail.notes ?? '—'}</dd></dl></div>
      )}

      <table className="table">
        <thead><tr><th>Producto</th><th>Institución</th><th>Régimen</th><th>Monto / %</th><th>Vigente desde</th><th>Vigente hasta</th><th>Estado</th><th>Acciones</th></tr></thead>
        <tbody>
          {visible.map((p) => {
            const frozen = p.protectedPeriods.length > 0 || p.approvedIn.length > 0;
            const held = p.regularizationHold !== null;
            const open = !p.effectiveTo;
            return (
              <tr key={p.id} className={p.status === 'ANNULLED' ? 'muted' : ''}>
                <td>{p.productType}</td><td>{p.institution?.name}</td><td>{p.taxRegime ?? '—'}</td><td>{value(p)}</td><td>{civil(p.effectiveFrom)}</td><td>{p.effectiveTo ? civil(p.effectiveTo) : p.status === 'ANNULLED' || p.status === 'REGULARIZED' ? '—' : 'Vigente'}</td>
                <td><span className={`badge ${p.status.toLowerCase()}`}>{STATUS[p.status] ?? p.status}</span> <LockButton locks={p.payrollLocks} onOpen={() => { setMode({ lock: p }); setError(null); }} />{held && <span className="hint"> Regularización N° {p.regularizationHold} en curso</span>}</td>
                <td className="actions">
                  <button type="button" className="secondary" onClick={() => setMode({ detail: p })}>Ver</button>
                  {p.status !== 'ANNULLED' && p.status !== 'REGULARIZED' && !held && <button type="button" className="secondary" onClick={() => { setMode({ edit: p }); setError(null); }}>Editar</button>}
                  {p.status === 'ACTIVE' && open && !held && <button type="button" className="secondary" onClick={() => { setMode({ status: p, target: 'suspend' }); setError(null); }}>Suspender</button>}
                  {p.status === 'SUSPENDED' && open && !held && <button type="button" className="secondary" onClick={() => { setMode({ status: p, target: 'reactivate' }); setError(null); }}>Reactivar</button>}
                  {hasRegime(p.productType) && p.status !== 'ANNULLED' && p.status !== 'REGULARIZED' && <button type="button" className="secondary" onClick={() => { setMode({ simulate: p }); setError(null); }}>Simular régimen</button>}
                  {p.status !== 'ANNULLED' && p.status !== 'REGULARIZED' && !frozen && !held && <button type="button" className="secondary" onClick={() => { setMode({ remove: p }); setError(null); }}>{p.removable ? 'Eliminar' : 'Anular'}</button>}
                  <button type="button" className="secondary" onClick={() => api.get<AuditRow[]>(`/employee-pension-savings/${p.id}/audit`).then((items) => setAudit({ row: p, items })).catch((e) => setError(msg(e, 'No se pudo cargar el historial')))}>Historial ({p.auditCount})</button>
                </td>
              </tr>
            );
          })}
          {visible.length === 0 && <tr><td colSpan={8} className="empty">Sin productos de ahorro previsional registrados.</td></tr>}
        </tbody>
      </table>
      {audit && <MaintainerAuditPanel title={`${audit.row.productType} desde ${civil(audit.row.effectiveFrom)}`} items={audit.items} fields={FIELDS} names={names} onClose={() => setAudit(null)} />}
    </div>
  );
}

function EditForm({ row, afps, onCancel, onDone, onError, onSimulate, onNewValidity }: { row: Row; afps: AfpEntity[]; onCancel: () => void; onDone: (t: string) => void; onError: (e: string | null) => void; onSimulate?: () => void; onNewValidity?: (day: string) => void }) {
  const locked = row.protectedPeriods.length > 0 || row.approvedIn.length > 0;
  const [f, setF] = useState<Terms>({ productType: row.productType, institutionId: row.institutionId, taxRegime: row.taxRegime ?? '', contributionMode: row.contributionMode, amount: row.amount?.toString() ?? '', percentage: row.percentage?.toString() ?? '', currency: row.currency ?? 'CLP', fundType: row.fundType ?? '', effectiveFrom: row.effectiveFrom, contractNumber: row.contractNumber ?? '', notes: row.notes ?? '' });
  const [to, setTo] = useState(row.effectiveTo ?? '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault(); onError(null); setBusy(true);
    const body: Record<string, unknown> = { reason, notes: f.notes || null, contractNumber: f.contractNumber || null };
    if (!locked) Object.assign(body, { institutionId: f.institutionId, taxRegime: hasRegime(f.productType) ? f.taxRegime : null, contributionMode: f.contributionMode, amount: f.contributionMode === 'MONTO' ? Number(f.amount) : null, percentage: f.contributionMode === 'PORCENTAJE' ? Number(f.percentage) : null, currency: f.currency, fundType: f.fundType || null, effectiveFrom: f.effectiveFrom, effectiveTo: to || null });
    try { await api.patch(`/employee-pension-savings/${row.id}`, body); onDone('Cambios guardados y registrados en el historial.'); }
    catch (err) { onError(msg(err, 'No se pudo editar el producto')); } finally { setBusy(false); }
  }
  return (
    <form className="card form-grid" onSubmit={submit}>
      <h3 style={{ gridColumn: '1 / -1' }}>Editar {row.productType} desde {civil(row.effectiveFrom)}</h3>
      {locked && <PayrollLockPanel subject={`${row.productType} desde ${civil(row.effectiveFrom)}`} locks={row.payrollLocks} regularize={hasRegime(row.productType) ? { type: 'PENSION_SAVING', id: row.id } : undefined} onSimulate={onSimulate} onNewValidity={onNewValidity} />}
      <TermsFields f={f} set={setF} afps={afps} locked={locked} fixedProduct />
      <label>Vigente desde<input type="date" disabled={locked} value={f.effectiveFrom} onChange={(e) => setF({ ...f, effectiveFrom: e.target.value })} required /></label>
      <label>Vigente hasta (vacío = sigue vigente)<input type="date" disabled={locked} value={to} onChange={(e) => setTo(e.target.value)} /></label>
      <label style={{ gridColumn: '1 / -1' }}>Motivo del cambio (obligatorio)<input minLength={10} maxLength={500} required value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <div className="form-actions"><button type="button" className="secondary" onClick={onCancel}>Cancelar</button><button type="submit" disabled={busy}>{busy ? 'Guardando…' : 'Guardar cambios'}</button></div>
    </form>
  );
}

function StatusForm({ row, target, onCancel, onDone, onError }: { row: Row; target: 'suspend' | 'reactivate'; onCancel: () => void; onDone: (t: string) => void; onError: (e: string | null) => void }) {
  const [from, setFrom] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const verb = target === 'suspend' ? 'Suspender' : 'Reactivar';
  async function submit(e: FormEvent) {
    e.preventDefault(); onError(null); setBusy(true);
    try { await api.post(`/employee-pension-savings/${row.id}/${target}`, { from, reason }); onDone(`${row.productType} ${target === 'suspend' ? 'suspendido' : 'reactivado'} desde el ${civil(from)}.`); }
    catch (err) { onError(msg(err, `No se pudo ${verb.toLowerCase()} el producto`)); } finally { setBusy(false); }
  }
  return (
    <form className="card form-grid" onSubmit={submit}>
      <h3 style={{ gridColumn: '1 / -1' }}>{verb} {row.productType}</h3>
      <p className="hint" style={{ gridColumn: '1 / -1' }}>Los períodos anteriores conservan su tramo; el nuevo estado rige desde la fecha indicada.</p>
      <label>{verb} desde<input type="date" required min={row.effectiveFrom} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label style={{ gridColumn: '1 / -1' }}>Motivo (obligatorio)<input minLength={10} maxLength={500} required value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <div className="form-actions"><button type="button" className="secondary" onClick={onCancel}>Cancelar</button><button type="submit" disabled={busy}>{busy ? 'Procesando…' : `Confirmar: ${verb.toLowerCase()}`}</button></div>
    </form>
  );
}

function RemoveForm({ row, onCancel, onDone, onError }: { row: Row; onCancel: () => void; onDone: (t: string) => void; onError: (e: string | null) => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const verb = row.removable ? 'Eliminar' : 'Anular';
  async function submit(e: FormEvent) {
    e.preventDefault(); onError(null); setBusy(true);
    try {
      const r = await api.delete<{ mode: string; reopenedPrevious: string | null }>(`/employee-pension-savings/${row.id}`, { reason });
      onDone(`${r.mode === 'ELIMINADO' ? 'Producto eliminado (sus valores quedan en la bitácora).' : 'Producto anulado (se conserva en el historial).'}${r.reopenedPrevious ? ' El producto anterior se reabrió.' : ''}`);
    } catch (err) { onError(msg(err, `No se pudo ${verb.toLowerCase()} el producto`)); } finally { setBusy(false); }
  }
  return (
    <form className="card form-grid" onSubmit={submit}>
      <h3 style={{ gridColumn: '1 / -1' }}>{verb} {row.productType} desde {civil(row.effectiveFrom)}</h3>
      <p className="hint" style={{ gridColumn: '1 / -1' }}>{row.removable ? 'Nunca se usó en nómina: se eliminará definitivamente y sus valores quedarán en la bitácora.' : 'Se usó en un cálculo abierto: se anulará y seguirá visible en el historial.'}</p>
      <label style={{ gridColumn: '1 / -1' }}>Motivo (obligatorio)<input minLength={10} maxLength={500} required value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <div className="form-actions"><button type="button" className="secondary" onClick={onCancel}>Cancelar</button><button type="submit" disabled={busy}>{busy ? 'Procesando…' : `Confirmar: ${verb.toLowerCase()}`}</button></div>
    </form>
  );
}

function SimulationPanel({ row, onClose, onError, afterRun }: { row: Row; onClose: () => void; onError: (e: string | null) => void; afterRun: () => Promise<void> }) {
  const [period, setPeriod] = useState(row.usedMonths[0] ?? row.effectiveFrom.slice(0, 7));
  const [regime, setRegime] = useState(row.taxRegime === 'A' ? 'B' : 'A');
  const [res, setRes] = useState<Simulation | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(e: FormEvent) {
    e.preventDefault(); onError(null); setBusy(true); setRes(null);
    try { setRes(await api.post<Simulation>(`/employee-pension-savings/${row.id}/simulate-regime`, { period, taxRegime: regime })); await afterRun(); }
    catch (err) { onError(msg(err, 'No se pudo simular el escenario')); } finally { setBusy(false); }
  }
  const line = (label: string, s: { baseTributable: number; impuestoUnico: number; liquido: number }, extra?: string) => <tr><td>{label}</td><td>{clp(s.baseTributable)}</td><td>{clp(s.impuestoUnico)}</td><td>{clp(s.liquido)}</td><td>{extra ?? '—'}</td></tr>;
  return (
    <div className="card">
      <div className="page-header"><h3>Simulación aislada de régimen · {row.productType}</h3><button type="button" className="secondary" onClick={onClose}>Cerrar</button></div>
      <p className="hint">Usa el motor real pero no guarda nada: no cambia este producto, la nómina regular ni las correcciones.</p>
      <form className="form-grid" onSubmit={run}>
        <label>Período<input type="month" required value={period} onChange={(e) => setPeriod(e.target.value)} /></label>
        <label>Régimen a simular<select value={regime} onChange={(e) => setRegime(e.target.value)}><option value="A">A</option><option value="B">B</option></select></label>
        <div className="form-actions"><button type="submit" disabled={busy}>{busy ? 'Calculando…' : 'Simular'}</button></div>
      </form>
      {res && (
        <>
          <table className="table">
            <thead><tr><th>Escenario</th><th>Base tributable</th><th>Impuesto Único</th><th>Líquido</th><th>APV</th></tr></thead>
            <tbody>
              {res.oficial.regular && line(`Nómina regular oficial (${res.oficial.regular.estado})`, res.oficial.regular, clp(res.oficial.regular.apv))}
              {line(`Mes completo, régimen vigente ${res.product.regimenVigente}`, res.vigente, clp(res.vigente.apvA + res.vigente.apvB))}
              {line(`Mes completo, régimen simulado ${res.product.regimenSimulado}`, res.simulado, clp(res.simulado.apvA + res.simulado.apvB))}
              {line('Diferencia (simulado − vigente)', res.diferencia)}
            </tbody>
          </table>
          {res.oficial.correccion && <p className="hint">Corrección oficial sin cambios: {res.oficial.correccion.estado}, proceso {res.oficial.correccion.proceso}, APV {clp(res.oficial.correccion.apv)}, líquido {clp(res.oficial.correccion.liquido)}.</p>}
          {res.simulado.blocks.length > 0 && <p className="error">{res.simulado.blocks.join(' · ')}</p>}
        </>
      )}
    </div>
  );
}
