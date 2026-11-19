import { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';

/**
 * CONTAB-01 — Plan de Cuentas en Tránsito de Nómina: cuentas, asociación de conceptos, plan financiero y mapeo por
 * empleador, y preasientos (sin contabilización definitiva). Las cuentas no se eliminan: se desactivan; las
 * asociaciones y mapeos se versionan (cerrar y registrar una nueva versión).
 */
interface Transit { id: string; code: string; name: string; description: string | null; nature: string; accountClass: string; imputation: string; economicClass: string | null; systemRole: string | null; validFrom: string; validTo: string | null; status: string; conceptCount: number; mappedEntities: string[] }
interface Entity { id: string; code: string; name: string }
interface Financial { id: string; legalEntityId: string; code: string; name: string; description: string | null; validFrom: string; validTo: string | null; status: string }
interface Mapping { id: string; legalEntityId: string; transitAccount: { code: string; name: string } | null; financialAccount: { code: string; name: string } | null; costCenter: { code: string; name: string } | null; laborRegime: { code: string; name: string } | null; validFrom: string; validTo: string | null; status: string; notes: string | null }
interface MapStatus { id: string; code: string; name: string; accountClass: string; imputation: string; systemRole: string | null; status: 'VINCULADA' | 'PARCIAL' | 'PENDIENTE'; general: { code: string; name: string } | null; dimensions: number }
interface ConceptRow { id: string; code: string; name: string; type: string; category: string; isActive: boolean; accountable: boolean; employerContribution: boolean; accountingStatus: 'CONFIGURADO' | 'PENDIENTE' | 'NO_CONTABILIZABLE' | 'INCOMPLETO' | 'CONDICIONADO'; pendingDecision: string | null; problems: string[]; coverage: { DEBE: number; HABER: number }; rules: Array<{ id: string; side: string; operationType: string | null; amountPercent: number; transitAccount: { code: string } | null; counterpartAccount: { code: string } | null }>; rule: { transitAccount: { code: string; name: string } | null; counterpartAccount: { code: string; name: string } | null; validFrom: string; validTo: string | null } | null }
interface Proc { id: string; type: string; status: string; correctionNumber: number | null; legalEntity: { code: string; name: string }; period: { code: string | null }; laborRegime: { code: string; name: string }; journal: { id: string; version: number; status: string; readyForPosting: boolean } | null; reversal: { id: string; version: number; status: string } | null }
interface Line { id: string; lineNo: number; side: 'DEBE' | 'HABER'; groupCode: string; operationType: string | null; resultIds: string[]; transitAccountCode: string | null; transitAccountName: string | null; financialAccountCode: string | null; costCenter: { code: string } | null; employee: { rut: string; firstName: string; lastName: string } | null; amount: string; conceptCodes: string[]; pendingReason: string | null }
interface Journal { id: string; version: number; status: string; processType: string; correctionNumber: number | null; referenceDate: string; totalDebit: string; totalCredit: string; netFromResults: string; netFromJournal: string | null; isBalanced: boolean; readyForPosting: boolean; pendingConcepts: number; pendingTransitLines: number; pendingFinancialLines: number; issues: Array<{ code: string; severity: string; message: string; concept?: string }>; generatedBy: string; generatedAt: string; reviewedBy: string | null; validatedBy: string | null; journalType: string; reversesDraftId: string | null; periodCode: string | null; legalEntity: { code: string; name: string } | null; resultCount: number; lines: Line[]; summary: Array<{ code: string | null; name: string | null; debit: number; credit: number; pending: boolean }> }

const NATURE: Record<string, string> = { DEUDORA: 'Deudora', ACREEDORA: 'Acreedora' };
const CLASS: Record<string, string> = { GASTO: 'Gasto', PASIVO: 'Pasivo', ACTIVO: 'Activo', PUENTE: 'Puente' };
const IMPUT: Record<string, string> = { CENTRO_COSTO: 'Por centro de costo', EMPLEADOR: 'Consolidada por empleador', TRABAJADOR: 'Por trabajador' };
const GROUP: Record<string, string> = { COBRO_TRABAJADOR: 'Pagado en exceso por recuperar', HABER_IMPONIBLE: 'Haberes imponibles', HABER_NO_IMPONIBLE: 'Haberes no imponibles', DESCUENTO_LEGAL: 'Descuentos legales', DESCUENTO_VOLUNTARIO: 'Descuentos voluntarios', RETENCION_JUDICIAL: 'Retenciones judiciales', APORTE_EMPLEADOR: 'Aportes del empleador', LIQUIDO_POR_PAGAR: 'Remuneraciones líquidas por pagar' };
const PENDING: Record<string, string> = { SIN_REGLA: 'Sin regla', COBERTURA_INCOMPLETA: 'Cobertura incompleta', CLASIFICACION_ECONOMICA: 'Clasificación incorrecta', SIN_CUENTA_FINANCIERA: 'Sin cuenta financiera', SIN_CUENTA_LIQUIDO: 'Sin cuenta de líquidos', SIN_CENTRO_COSTO: 'Sin centro de costo' };
const ECON: Record<string, string> = { REMUNERACION: 'Remuneración', INDEMNIZACION: 'Indemnización', AJUSTE: 'Ajuste / regularización', APORTE_PATRONAL: 'Aporte patronal', OBLIGACION_PREVISIONAL: 'Obligación previsional', OBLIGACION_TRIBUTARIA: 'Obligación tributaria', OBLIGACION_TERCEROS: 'Obligación con terceros', RETENCION_JUDICIAL: 'Retención judicial', LIQUIDO_POR_PAGAR: 'Líquido por pagar', ANTICIPO: 'Anticipo', COMPENSACION: 'Compensación / recuperación' };
const OPERATION: Record<string, string> = { DEVENGO: 'Devengo', AJUSTE_REGULARIZACION: 'Ajuste', COMPENSACION: 'Compensación', DESCUENTO_LEGAL: 'Descuento legal', RETENCION_VOLUNTARIA: 'Retención voluntaria', DESCUENTO_JUDICIAL: 'Descuento judicial', APORTE_EMPLEADOR: 'Aporte del empleador', ANTICIPO: 'Anticipo', OBLIGACION_POR_PAGAR: 'Obligación por pagar' };
const JSTATUS: Record<string, string> = { BORRADOR: 'Borrador', REVISADO: 'Revisado', VALIDADO: 'Validado (listo para contabilizar)', REEMPLAZADO: 'Reemplazado', REVERSADO: 'Reversado' };
const ACC_STATUS: Record<string, { label: string; cls: string }> = { CONFIGURADO: { label: 'Configurado', cls: 'active' }, INCOMPLETO: { label: 'Reglas incompletas', cls: 'cancelled' }, CONDICIONADO: { label: 'Solo reglas condicionadas', cls: 'open' }, PENDIENTE: { label: 'Pendiente de configuración contable', cls: 'open' }, NO_CONTABILIZABLE: { label: 'No contabilizable', cls: 'inactive' }, VINCULADA: { label: 'Vinculada', cls: 'active' }, PARCIAL: { label: 'Solo por dimensión', cls: 'open' }, PENDIENTE_MAP: { label: 'Pendiente de asociación', cls: 'open' } };
const money = (v: string | number | null | undefined) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 }));
const dmy = (v: string | null | undefined) => (v ? v.slice(0, 10).split('-').reverse().join('-') : 'Sin término');
const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : 'Error inesperado');
const Badge = ({ k }: { k: string }) => <span className={`badge ${ACC_STATUS[k]?.cls ?? ''}`}>{ACC_STATUS[k]?.label ?? k}</span>;
const emptyTransit = { code: '', name: '', description: '', nature: 'DEUDORA', accountClass: 'GASTO', imputation: 'CENTRO_COSTO', economicClass: 'REMUNERACION', systemRole: '', validFrom: '2026-01-01', validTo: '9999-12-31', status: 'ACTIVE', reason: '' };
type Tab = 'cuentas' | 'conceptos' | 'financiero' | 'preasientos';

export function PayrollAccountingPage() {
  const { user } = useAuth();
  const has = (p: string) => user?.role === 'ADMIN' || (user?.permissions ?? []).includes(p);
  const canTransit = has('accounting.transit.manage');
  const canMap = has('accounting.mapping.manage');
  const canPrepare = has('accounting.journal.prepare');
  const canValidate = (user?.permissions ?? []).includes('accounting.journal.validate');
  const canReview = (user?.permissions ?? []).includes('accounting.journal.review');
  const [tab, setTab] = useState<Tab>('cuentas');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<Transit[]>([]);
  const [entities, setEntities] = useState<Entity[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ACTIVE');
  const [form, setForm] = useState(emptyTransit);
  const [editing, setEditing] = useState<Transit | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [history, setHistory] = useState<{ title: string; rows: Array<{ id: string; action: string; performedBy: string; performedAt: string; reason: string | null }> } | null>(null);

  const loadAccounts = () => api.get<Transit[]>(`/payroll-accounting/transit-accounts?${new URLSearchParams({ ...(search ? { q: search } : {}), ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}) })}`).then(setAccounts).catch((e) => setError(errMsg(e)));
  useEffect(() => { loadAccounts(); }, [statusFilter]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { api.get<Entity[]>('/legal-entities').then(setEntities).catch(() => setEntities([])); }, []);
  const run = async (fn: () => Promise<unknown>, ok: string) => { setError(null); setInfo(null); try { await fn(); setInfo(ok); return true; } catch (e) { setError(errMsg(e)); return false; } };

  function edit(a: Transit) { setEditing(a); setShowForm(true); setForm({ code: a.code, name: a.name, description: a.description ?? '', nature: a.nature, accountClass: a.accountClass, imputation: a.imputation, economicClass: a.economicClass ?? '', systemRole: a.systemRole ?? '', validFrom: a.validFrom, validTo: a.validTo ?? '', status: a.status, reason: '' }); }
  async function saveAccount() {
    const body = { ...form, systemRole: form.systemRole || null, validTo: form.validTo || null, description: form.description || null };
    const done = await run(() => (editing ? api.patch(`/payroll-accounting/transit-accounts/${editing.id}`, { ...body, code: undefined }) : api.post('/payroll-accounting/transit-accounts', body)), editing ? `Cuenta ${form.code} actualizada.` : `Cuenta ${form.code.toUpperCase()} creada.`);
    if (done) { setShowForm(false); setEditing(null); setForm(emptyTransit); loadAccounts(); }
  }
  async function showHistory(entity: string, id: string, title: string) {
    try { setHistory({ title, rows: await api.get(`/payroll-accounting/history/${entity}/${id}`) }); } catch (e) { setError(errMsg(e)); }
  }

  return (
    <div>
      <div className="page-header"><h1>Plan de cuentas en tránsito</h1></div>
      <p className="hint">Cuentas técnicas internas de Nómina (no son cuentas del libro mayor), independientes del plan de cuentas financiero. Los conceptos de pago, descuento y aporte se asocian a estas cuentas para construir preasientos; cada empleador las vincula después a su cuenta financiera. Los cambios contables no recalculan ni modifican liquidaciones.</p>
      <div className="form-actions row-actions" role="tablist">
        {([['cuentas', 'Cuentas en tránsito'], ['conceptos', 'Conceptos de nómina'], ['financiero', 'Cuenta financiera por empleador'], ['preasientos', 'Preasientos']] as Array<[Tab, string]>).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? '' : 'secondary'} onClick={() => { setTab(k); setError(null); setInfo(null); }}>{l}</button>
        ))}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {info && <p className="hint" role="status">{info}</p>}

      {tab === 'cuentas' && <>
        <div className="card form-grid">
          <label>Buscar<input value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') loadAccounts(); }} placeholder="Código, denominación o descripción" /></label>
          <label>Estado<select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}><option value="ACTIVE">Activas</option><option value="INACTIVE">Inactivas</option><option value="ALL">Todas</option></select></label>
          <div className="form-actions"><button type="button" onClick={loadAccounts}>Buscar</button>{canTransit && <button type="button" onClick={() => { setEditing(null); setForm(emptyTransit); setShowForm(true); }}>Nueva cuenta</button>}</div>
        </div>
        {showForm && (
          <div className="card">
            <h3 className="section-title">{editing ? `Modificar ${editing.code}` : 'Nueva cuenta en tránsito'}</h3>
            <div className="form-grid">
              <label>Código<input value={form.code} disabled={!!editing} maxLength={30} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} placeholder="Ej. TR-GASTO-REM" /></label>
              <label>Denominación<input value={form.name} maxLength={150} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
              <label style={{ gridColumn: '1/-1' }}>Descripción<input value={form.description} maxLength={500} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
              <label>Naturaleza contable<select value={form.nature} onChange={(e) => setForm({ ...form, nature: e.target.value })}>{Object.entries(NATURE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
              <label>Tipo de cuenta<select value={form.accountClass} onChange={(e) => setForm({ ...form, accountClass: e.target.value })}>{Object.entries(CLASS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
              <label>Comportamiento de imputación<select value={form.imputation} onChange={(e) => setForm({ ...form, imputation: e.target.value })}>{Object.entries(IMPUT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
              <label>Rol en el preasiento<select value={form.systemRole} onChange={(e) => setForm({ ...form, systemRole: e.target.value })}><option value="">Ninguno</option><option value="LIQUIDO_POR_PAGAR">Remuneraciones líquidas por pagar (una línea por liquidación)</option><option value="COBRO_TRABAJADOR">Remuneraciones pagadas en exceso por recuperar</option></select></label>
              <label>Clasificación económica<select value={form.economicClass} onChange={(e) => setForm({ ...form, economicClass: e.target.value })}>{Object.entries(ECON).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
              <label>Vigente desde<input type="date" value={form.validFrom} onChange={(e) => setForm({ ...form, validFrom: e.target.value })} /></label>
              <label>Vigente hasta<input type="date" value={form.validTo} onChange={(e) => setForm({ ...form, validTo: e.target.value })} /></label>
              <label>Estado<select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}><option value="ACTIVE">Activo</option><option value="INACTIVE">Inactivo</option></select></label>
              <label style={{ gridColumn: '1/-1' }}>Motivo del cambio (auditoría)<input value={form.reason} maxLength={300} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></label>
            </div>
            {editing && <p className="hint">El código no se modifica. Si la cuenta ya tiene asociaciones, mapeos o preasientos, su naturaleza, tipo e imputación tampoco: desactívela y cree una nueva.</p>}
            <div className="form-actions"><button type="button" onClick={saveAccount}>Guardar</button><button type="button" className="secondary" onClick={() => { setShowForm(false); setEditing(null); }}>Cancelar</button></div>
          </div>
        )}
        <p className="hint">{accounts.length} cuenta(s).</p>
        <table className="table" data-testid="transit-accounts">
          <thead><tr><th>Código</th><th>Denominación</th><th>Naturaleza</th><th>Tipo</th><th>Clasificación económica</th><th>Imputación</th><th>Vigencia</th><th>Estado</th><th>Conceptos</th><th>Empleadores vinculados</th><th /></tr></thead>
          <tbody>{accounts.map((a) => (
            <tr key={a.id}>
              <td><strong>{a.code}</strong></td>
              <td>{a.name}{a.systemRole && <small style={{ display: 'block' }}>Contrapartida por defecto (líquidos por pagar)</small>}{a.description && <small style={{ display: 'block' }}>{a.description}</small>}</td>
              <td>{NATURE[a.nature]}</td><td>{CLASS[a.accountClass]}</td><td>{a.economicClass ? ECON[a.economicClass] : <span className="badge open">Sin clasificar</span>}</td><td>{IMPUT[a.imputation]}</td>
              <td>{dmy(a.validFrom)} → {dmy(a.validTo)}</td>
              <td><span className={`badge ${a.status === 'ACTIVE' ? 'active' : 'inactive'}`}>{a.status === 'ACTIVE' ? 'Activo' : 'Inactivo'}</span></td>
              <td>{a.conceptCount}</td>
              <td>{a.mappedEntities.length ? a.mappedEntities.map((id) => entities.find((e) => e.id === id)?.code ?? id).join(', ') : <Badge k="PENDIENTE_MAP" />}</td>
              <td className="row-actions">
                {canTransit && <button type="button" onClick={() => edit(a)}>Modificar</button>}
                {canTransit && a.status === 'ACTIVE' && <button type="button" className="secondary" onClick={async () => { const reason = window.prompt(`Motivo de la desactivación de ${a.code}`); if (reason !== null && (await run(() => api.post(`/payroll-accounting/transit-accounts/${a.id}/deactivate`, { reason }), `${a.code} desactivada.`))) loadAccounts(); }}>Desactivar</button>}
                <button type="button" className="secondary" onClick={() => showHistory('TransitAccount', a.id, a.code)}>Historial</button>
              </td>
            </tr>
          ))}</tbody>
        </table>
      </>}

      {tab === 'conceptos' && <ConceptsTab accounts={accounts.filter((a) => a.status === "ACTIVE")} canEdit={canTransit} />}
      {tab === 'financiero' && <FinancialTab entities={entities} accounts={accounts.filter((a) => a.status === 'ACTIVE')} canEdit={canMap} run={run} showHistory={showHistory} />}
      {tab === 'preasientos' && <JournalsTab canPrepare={canPrepare} canReview={canReview} canValidate={canValidate} run={run} />}

      {history && (
        <div className="card" data-testid="history">
          <h3 className="section-title">Historial · {history.title}</h3>
          <table className="table nested"><thead><tr><th>Fecha</th><th>Acción</th><th>Usuario</th><th>Motivo</th></tr></thead>
            <tbody>{history.rows.map((h) => <tr key={h.id}><td>{new Date(h.performedAt).toLocaleString('es-CL')}</td><td>{h.action}</td><td>{h.performedBy}</td><td>{h.reason ?? '—'}</td></tr>)}</tbody></table>
          <div className="form-actions"><button type="button" className="secondary" onClick={() => setHistory(null)}>Cerrar</button></div>
        </div>
      )}
    </div>
  );
}

type Run = (fn: () => Promise<unknown>, ok: string) => Promise<boolean>;

function ConceptsTab({ accounts, canEdit }: { accounts: Transit[]; canEdit: boolean }) {
  const [rows, setRows] = useState<ConceptRow[]>([]);
  const [filter, setFilter] = useState('ALL');
  const [q, setQ] = useState('');
  const load = () => api.get<ConceptRow[]>('/payroll-accounting/concepts').then(setRows).catch(() => setRows([]));
  useEffect(() => { load(); }, []);
  const shown = useMemo(() => rows.filter((r) => (filter === 'ALL' || r.accountingStatus === filter) && (!q || `${r.code} ${r.name}`.toLowerCase().includes(q.toLowerCase()))), [rows, filter, q]);
  const count = (k: string) => rows.filter((r) => r.accountingStatus === k).length;
  return <>
    <p className="hint">Estado contable de cada concepto a la fecha: <strong>{count('CONFIGURADO')}</strong> configurados, <strong>{count('PENDIENTE')}</strong> pendientes de configuración contable, {count('INCOMPLETO')} con reglas incompletas y {count('NO_CONTABILIZABLE')} no contabilizables (líneas informativas y modelos de la biblioteca). Un concepto pendiente sigue calculándose normalmente; solo su línea de preasiento queda pendiente e impide aprobarlo.</p>
    <div className="card form-grid">
      <label>Buscar<input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Código o nombre" /></label>
      <label>Estado contable<select value={filter} onChange={(e) => setFilter(e.target.value)}><option value="ALL">Todos</option><option value="CONFIGURADO">Configurados</option><option value="PENDIENTE">Pendientes</option><option value="INCOMPLETO">Reglas incompletas</option><option value="NO_CONTABILIZABLE">No contabilizables</option></select></label>
    </div>
    <table className="table" data-testid="concept-accounting">
      <thead><tr><th>Concepto</th><th>Naturaleza</th><th>Estado contable</th><th>Reglas vigentes (lado · cuenta)</th><th>Cobertura</th><th>Observación</th></tr></thead>
      <tbody>{shown.map((r) => (
        <tr key={r.id}>
          <td><strong>{r.code}</strong><small style={{ display: 'block' }}>{r.name}</small></td>
          <td>{r.employerContribution ? 'Aporte del empleador' : r.type === 'EARNING' ? 'Haber' : 'Descuento'}</td>
          <td><Badge k={r.accountingStatus} /></td>
          <td>{r.rules.length ? r.rules.map((x) => <div key={x.id}>{x.side === 'SEGUN_OPERACION' ? 'Según op.' : x.side === 'DEBE' ? 'Debe' : 'Haber'} · {x.transitAccount?.code}{x.counterpartAccount ? ` / ${x.counterpartAccount.code}` : ''}{x.amountPercent !== 100 ? ` (${x.amountPercent}%)` : ''}</div>) : '—'}</td>
          <td>{r.accountable && r.rules.length ? `Debe ${r.coverage.DEBE}% · Haber ${r.coverage.HABER}%` : '—'}</td>
          <td><small>{r.pendingDecision ?? r.problems.join('; ')}</small></td>
        </tr>
      ))}</tbody>
    </table>
    {canEdit && <p className="hint">La asociación se registra desde <strong>Nómina → Maestro de conceptos de nómina</strong>, sección «Contabilización» del concepto ({accounts.length} cuentas activas disponibles).</p>}
  </>;
}

function FinancialTab({ entities, accounts, canEdit, run, showHistory }: { entities: Entity[]; accounts: Transit[]; canEdit: boolean; run: Run; showHistory: (e: string, id: string, t: string) => void }) {
  const [le, setLe] = useState('');
  const [fins, setFins] = useState<Financial[]>([]);
  const [maps, setMaps] = useState<Mapping[]>([]);
  const [status, setStatus] = useState<MapStatus[]>([]);
  const [costCenters, setCostCenters] = useState<Array<{ id: string; code: string; name: string; legalEntityId: string | null }>>([]);
  const [regimes, setRegimes] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [fa, setFa] = useState({ code: '', name: '', description: '', validFrom: '2026-01-01', validTo: '9999-12-31' });
  const [mp, setMp] = useState({ transitAccountId: '', financialAccountId: '', costCenterId: '', laborRegimeId: '', validFrom: '2026-01-01', validTo: '9999-12-31', notes: '' });
  useEffect(() => { if (!le && entities.length) setLe(entities[0].id); }, [entities, le]);
  useEffect(() => {
    api.get<typeof costCenters>('/cost-centers').then(setCostCenters).catch(() => setCostCenters([]));
    api.get<typeof regimes>('/labor-regimes').then(setRegimes).catch(() => setRegimes([]));
  }, []);
  const load = () => { if (!le) return; Promise.all([
    api.get<Financial[]>(`/payroll-accounting/financial-accounts?legalEntityId=${le}`).then(setFins),
    api.get<Mapping[]>(`/payroll-accounting/mappings?legalEntityId=${le}`).then(setMaps),
    api.get<MapStatus[]>(`/payroll-accounting/mapping-status?legalEntityId=${le}`).then(setStatus),
  ]).catch(() => { setFins([]); setMaps([]); setStatus([]); }); };
  useEffect(() => { load(); }, [le]); // eslint-disable-line react-hooks/exhaustive-deps
  const selected = accounts.find((a) => a.id === mp.transitAccountId);
  const pend = status.filter((s) => s.status !== 'VINCULADA').length;
  return <>
    <div className="card form-grid">
      <label>Empleador<select value={le} onChange={(e) => setLe(e.target.value)} data-testid="entity-select">{entities.map((e) => <option key={e.id} value={e.id}>{e.code} · {e.name}</option>)}</select></label>
      <p className="hint" style={{ gridColumn: '1/-1' }}>Cada empleador tiene su propio plan financiero: una misma cuenta en tránsito puede vincularse a cuentas financieras distintas según el empleador y, si corresponde, según el centro de costo o el régimen. GPR no trae cuentas financieras precargadas: se registran aquí. Mapeo de este empleador: <strong>{status.length - pend}</strong> vinculadas, <strong>{pend}</strong> pendientes.</p>
    </div>
    <h3 className="section-title">Estado de asociación de las cuentas en tránsito</h3>
    <table className="table" data-testid="mapping-status">
      <thead><tr><th>Cuenta en tránsito</th><th>Tipo</th><th>Imputación</th><th>Estado</th><th>Cuenta financiera (general)</th><th>Por dimensión</th></tr></thead>
      <tbody>{status.map((s) => <tr key={s.id}><td><strong>{s.code}</strong><small style={{ display: 'block' }}>{s.name}</small></td><td>{CLASS[s.accountClass]}</td><td>{IMPUT[s.imputation]}</td><td><Badge k={s.status === 'PENDIENTE' ? 'PENDIENTE_MAP' : s.status} /></td><td>{s.general ? `${s.general.code} · ${s.general.name}` : '—'}</td><td>{s.dimensions || '—'}</td></tr>)}</tbody>
    </table>

    <h3 className="section-title">Cuentas financieras del empleador</h3>
    {canEdit && <div className="card form-grid">
      <label>Código<input value={fa.code} maxLength={40} onChange={(e) => setFa({ ...fa, code: e.target.value.toUpperCase() })} placeholder="Según el plan financiero del empleador" /></label>
      <label>Denominación<input value={fa.name} maxLength={150} onChange={(e) => setFa({ ...fa, name: e.target.value })} /></label>
      <label>Vigente desde<input type="date" value={fa.validFrom} onChange={(e) => setFa({ ...fa, validFrom: e.target.value })} /></label>
      <label>Vigente hasta<input type="date" value={fa.validTo} onChange={(e) => setFa({ ...fa, validTo: e.target.value })} /></label>
      <div className="form-actions"><button type="button" onClick={async () => { if (await run(() => api.post('/payroll-accounting/financial-accounts', { ...fa, legalEntityId: le, validTo: fa.validTo || null }), `Cuenta financiera ${fa.code} registrada.`)) { setFa({ ...fa, code: '', name: '' }); load(); } }}>Registrar cuenta financiera</button></div>
    </div>}
    <table className="table" data-testid="financial-accounts">
      <thead><tr><th>Código</th><th>Denominación</th><th>Vigencia</th><th>Estado</th><th /></tr></thead>
      <tbody>{fins.length ? fins.map((f) => <tr key={f.id}><td><strong>{f.code}</strong></td><td>{f.name}</td><td>{dmy(f.validFrom)} → {dmy(f.validTo)}</td><td><span className={`badge ${f.status === 'ACTIVE' ? 'active' : 'inactive'}`}>{f.status === 'ACTIVE' ? 'Activo' : 'Inactivo'}</span></td>
        <td className="row-actions">{canEdit && f.status === 'ACTIVE' && <button type="button" className="secondary" onClick={async () => { if (await run(() => api.patch(`/payroll-accounting/financial-accounts/${f.id}`, { status: 'INACTIVE' }), `${f.code} desactivada.`)) load(); }}>Desactivar</button>}<button type="button" className="secondary" onClick={() => showHistory('FinancialAccount', f.id, f.code)}>Historial</button></td></tr>)
        : <tr><td colSpan={5} className="empty">El empleador aún no registra cuentas financieras.</td></tr>}</tbody>
    </table>

    <h3 className="section-title">Mapeo cuenta en tránsito → cuenta financiera</h3>
    {canEdit && <div className="card form-grid">
      <label>Cuenta en tránsito<select value={mp.transitAccountId} onChange={(e) => setMp({ ...mp, transitAccountId: e.target.value, costCenterId: '' })}><option value="">Seleccionar…</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}</select></label>
      <label>Cuenta contable financiera<select value={mp.financialAccountId} onChange={(e) => setMp({ ...mp, financialAccountId: e.target.value })}><option value="">Seleccionar…</option>{fins.filter((f) => f.status === 'ACTIVE').map((f) => <option key={f.id} value={f.id}>{f.code} · {f.name}</option>)}</select></label>
      <label>Centro de costo (opcional)<select value={mp.costCenterId} disabled={selected?.imputation !== 'CENTRO_COSTO'} onChange={(e) => setMp({ ...mp, costCenterId: e.target.value })}><option value="">Todos</option>{costCenters.filter((c) => !c.legalEntityId || c.legalEntityId === le).map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}</select></label>
      <label>Régimen (opcional)<select value={mp.laborRegimeId} onChange={(e) => setMp({ ...mp, laborRegimeId: e.target.value })}><option value="">Todos</option>{regimes.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
      <label>Vigente desde<input type="date" value={mp.validFrom} onChange={(e) => setMp({ ...mp, validFrom: e.target.value })} /></label>
      <label>Vigente hasta<input type="date" value={mp.validTo} onChange={(e) => setMp({ ...mp, validTo: e.target.value })} /></label>
      <div className="form-actions"><button type="button" onClick={async () => { if (await run(() => api.post('/payroll-accounting/mappings', { ...mp, legalEntityId: le, costCenterId: mp.costCenterId || null, laborRegimeId: mp.laborRegimeId || null, validTo: mp.validTo || null }), 'Mapeo registrado.')) load(); }}>Registrar mapeo</button></div>
      <p className="hint" style={{ gridColumn: '1/-1' }}>Una nueva versión desde una fecha cierra la anterior el día previo. Un mapeo no se modifica: se cierra y se registra otro.</p>
    </div>}
    <table className="table" data-testid="mappings">
      <thead><tr><th>Cuenta en tránsito</th><th>Cuenta financiera</th><th>Centro de costo</th><th>Régimen</th><th>Vigencia</th><th>Estado</th><th /></tr></thead>
      <tbody>{maps.length ? maps.map((m) => <tr key={m.id}><td>{m.transitAccount?.code}</td><td>{m.financialAccount ? `${m.financialAccount.code} · ${m.financialAccount.name}` : '—'}</td><td>{m.costCenter?.code ?? 'Todos'}</td><td>{m.laborRegime?.name ?? 'Todos'}</td><td>{dmy(m.validFrom)} → {dmy(m.validTo)}</td>
        <td><span className={`badge ${m.status === 'ACTIVE' ? 'active' : 'inactive'}`}>{m.status === 'ACTIVE' ? 'Activo' : 'Inactivo'}</span></td>
        <td className="row-actions">{canEdit && m.status === 'ACTIVE' && <button type="button" className="secondary" onClick={async () => { const to = window.prompt('Cerrar la vigencia al (AAAA-MM-DD)'); if (to && (await run(() => api.patch(`/payroll-accounting/mappings/${m.id}`, { validTo: to }), 'Vigencia cerrada.'))) load(); }}>Cerrar vigencia</button>}<button type="button" className="secondary" onClick={() => showHistory('TransitAccountMapping', m.id, `${m.transitAccount?.code} → ${m.financialAccount?.code}`)}>Historial</button></td></tr>)
        : <tr><td colSpan={7} className="empty">Sin mapeos para este empleador.</td></tr>}</tbody>
    </table>
  </>;
}

function JournalsTab({ canPrepare, canReview, canValidate, run }: { canPrepare: boolean; canReview: boolean; canValidate: boolean; run: Run }) {
  const [procs, setProcs] = useState<Proc[]>([]);
  const [journal, setJournal] = useState<Journal | null>(null);
  const [view, setView] = useState<'resumen' | 'detalle'>('resumen');
  const load = () => api.get<Proc[]>('/payroll-accounting/processes').then(setProcs).catch(() => setProcs([]));
  useEffect(() => { load(); }, []);
  const open = async (id: string) => { try { setJournal(await api.get<Journal>(`/payroll-accounting/journals/${id}`)); } catch (e) { void e; } };
  return <>
    <p className="hint">El preasiento se construye desde las liquidaciones vigentes del proceso: cada línea de liquidación genera Debe y Haber (cuenta del concepto y contrapartida). Las correcciones contabilizan solo la diferencia. Es un borrador: <strong>no es una contabilización definitiva</strong>, y no se declara «listo para contabilizar» sin cuadratura o con líneas sin cuenta financiera.</p>
    <table className="table" data-testid="journal-processes">
      <thead><tr><th>Empleador</th><th>Período</th><th>Régimen</th><th>Proceso</th><th>Estado del proceso</th><th>Preasiento</th><th /></tr></thead>
      <tbody>{procs.map((p) => (
        <tr key={p.id}>
          <td>{p.legalEntity.code}</td><td>{p.period.code}</td><td>{p.laborRegime.name}</td>
          <td>{p.type === 'CORRECTION' ? `Corrección N°${p.correctionNumber}` : 'Regular'}</td><td>{p.status}</td>
          <td>{p.reversal && <div>Reversa v{p.reversal.version} · {JSTATUS[p.reversal.status] ?? p.reversal.status}</div>}{p.journal ? <>v{p.journal.version} · {JSTATUS[p.journal.status] ?? p.journal.status}{p.journal.readyForPosting ? '' : ' · con pendientes'}</> : 'Sin preasiento'}</td>
          <td className="row-actions">
            {canPrepare && <button type="button" onClick={async () => { let id = ''; if (await run(async () => { const out = await api.post<{ draft: { id: string; version: number }; unchanged: boolean }>(`/payroll-accounting/processes/${p.id}/journal`, {}); id = out.draft.id; }, 'Preasiento preparado.')) { await load(); await open(id); } }}>Preparar preasiento</button>}
            {p.journal && <button type="button" className="secondary" onClick={() => open(p.journal!.id)}>Ver</button>}{p.reversal && <button type="button" className="secondary" onClick={() => open(p.reversal!.id)}>Ver reversa</button>}
          </td>
        </tr>
      ))}</tbody>
    </table>
    {journal && (
      <div className="card" data-testid="journal">
        <h3 className="section-title">{journal.journalType === 'REVERSA' ? 'Reversa' : 'Preasiento'} v{journal.version} · {journal.legalEntity?.code} · período {journal.periodCode} (al {dmy(journal.referenceDate)}) · {journal.processType === 'CORRECTION' ? `Corrección N°${journal.correctionNumber}` : 'Regular'} · {JSTATUS[journal.status] ?? journal.status}</h3>
        <div className="form-grid">
          <p><strong>Total Debe</strong><br />{money(journal.totalDebit)}</p>
          <p><strong>Total Haber</strong><br />{money(journal.totalCredit)}</p>
          <p><strong>Cuadratura</strong><br /><span className={`badge ${journal.isBalanced ? 'active' : 'cancelled'}`}>{journal.isBalanced ? 'Cuadrado' : 'Descuadrado'}</span></p>
          <p><strong>Líquidos por pagar</strong><br />{money(journal.netFromJournal)} (liquidaciones: {money(journal.netFromResults)})</p>
          <p><strong>Pendientes</strong><br />{journal.pendingConcepts} concepto(s) sin cuenta · {journal.pendingFinancialLines} línea(s) sin cuenta financiera</p>
          <p><strong>Estado</strong><br /><span className={`badge ${journal.readyForPosting ? 'active' : 'open'}`}>{journal.readyForPosting ? 'Listo para contabilizar' : 'Con pendientes'}</span></p>
        </div>
        {journal.issues.length > 0 && <div data-testid="journal-issues"><strong>{journal.readyForPosting ? 'Observaciones' : 'Por qué no se puede aprobar'}</strong><ul className={journal.issues.some((i) => i.severity === 'BLOQUEA') ? 'error' : 'hint'}>{journal.issues.map((i) => <li key={`${i.code}${i.concept ?? ''}${i.message}`}>[{i.severity === 'BLOQUEA' ? 'Bloquea' : 'Advierte'} · {i.code}] {i.message}</li>)}</ul></div>}
        <p className="hint">Preparado por {journal.generatedBy} el {new Date(journal.generatedAt).toLocaleString('es-CL')} · {journal.resultCount} liquidación(es){journal.reviewedBy ? ` · revisado por ${journal.reviewedBy}` : ''}{journal.validatedBy ? ` · validado por ${journal.validatedBy}` : ''}. Es un preasiento: no constituye contabilización definitiva.</p>
        <div className="form-actions row-actions">
          <button type="button" className={view === 'resumen' ? '' : 'secondary'} onClick={() => setView('resumen')}>Resumen por cuenta</button>
          <button type="button" className={view === 'detalle' ? '' : 'secondary'} onClick={() => setView('detalle')}>Líneas agrupadas</button>
          {canReview && journal.status === 'BORRADOR' && <button type="button" disabled={!journal.readyForPosting} onClick={async () => { if (await run(() => api.post(`/payroll-accounting/journals/${journal.id}/review`, {}), 'Preasiento revisado.')) { await open(journal.id); load(); } }}>Revisar</button>}
          {canValidate && journal.status === 'REVISADO' && <button type="button" onClick={async () => { if (await run(() => api.post(`/payroll-accounting/journals/${journal.id}/validate`, {}), 'Preasiento validado como listo para contabilizar.')) { await open(journal.id); load(); } }}>Validar (listo para contabilizar)</button>}
          {canPrepare && journal.status === 'VALIDADO' && journal.journalType === 'NORMAL' && <button type="button" className="secondary" onClick={async () => { const reason = window.prompt('Motivo de la reversa'); let id = ''; if (reason && (await run(async () => { const out = await api.post<{ draft: { id: string } }>(`/payroll-accounting/journals/${journal.id}/reverse`, { reason }); id = out.draft.id; }, 'Reversa preparada: requiere revisión y validación.'))) { await open(id); load(); } }}>Preparar reversa</button>}
        </div>
        {view === 'resumen' ? (
          <table className="table nested" data-testid="journal-summary">
            <thead><tr><th>Cuenta en tránsito</th><th>Debe</th><th>Haber</th><th>Estado</th></tr></thead>
            <tbody>{journal.summary.map((s, i) => <tr key={i}><td>{s.code ?? 'Pendiente de mapeo'}<small style={{ display: 'block' }}>{s.name}</small></td><td>{money(s.debit)}</td><td>{money(s.credit)}</td><td>{s.pending ? <Badge k="PENDIENTE_MAP" /> : <Badge k="VINCULADA" />}</td></tr>)}
              <tr><td><strong>Totales</strong></td><td><strong>{money(journal.totalDebit)}</strong></td><td><strong>{money(journal.totalCredit)}</strong></td><td /></tr></tbody>
          </table>
        ) : (
          <table className="table nested" data-testid="journal-lines">
            <thead><tr><th>N°</th><th>Grupo</th><th>Operación</th><th>Cuenta en tránsito</th><th>Cuenta financiera</th><th>Centro de costo</th><th>Trabajador</th><th>Conceptos</th><th>Debe</th><th>Haber</th></tr></thead>
            <tbody>{journal.lines.map((l) => (
              <tr key={l.id}>
                <td>{l.lineNo}</td><td>{GROUP[l.groupCode] ?? l.groupCode}</td><td>{OPERATION[l.operationType ?? ''] ?? '—'}</td>
                <td>{l.transitAccountCode ?? <Badge k="PENDIENTE_MAP" />}</td>
                <td>{l.pendingReason ? <span className="badge open">{PENDING[l.pendingReason] ?? l.pendingReason}</span> : l.financialAccountCode}</td>
                <td>{l.costCenter?.code ?? '—'}</td><td>{l.employee ? `${l.employee.firstName} ${l.employee.lastName}` : '—'}</td>
                <td><small title={`Liquidaciones: ${l.resultIds.join(', ')}`}>{l.conceptCodes.join(', ')} · {l.resultIds.length} liq.</small></td>
                <td>{l.side === 'DEBE' ? money(l.amount) : ''}</td><td>{l.side === 'HABER' ? money(l.amount) : ''}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
    )}
  </>;
}
