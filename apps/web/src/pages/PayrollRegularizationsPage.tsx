import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import { civil } from '../components/AfpTab';

const STATUS: Record<string, string> = { BORRADOR: 'Borrador', PENDIENTE_N1: 'Pendiente nivel 1', PENDIENTE_N2: 'Pendiente nivel 2', APROBADA: 'Aprobada', APLICADA: 'Aplicada', EN_CORRECCION: 'En corrección', EN_CONCILIACION: 'En conciliación', CONCILIADA: 'Conciliada', RECHAZADA: 'Rechazada', ANULADA: 'Anulada' };
const IMPACT: Record<string, string> = { DECLARACION_PREVISIONAL: 'Declaración previsional', DECLARACION_TRIBUTARIA: 'Declaración tributaria', INSTITUCION_APV: 'Institución del APV', DOCUMENTO_EMITIDO: 'Documento emitido' };
const FIELD: Record<string, string> = { afpId: 'AFP', fundType: 'Fondo', additionalContributionPct: 'Cotización adicional', healthInstitutionId: 'Institución de salud', planUfValue: 'Plan (UF)', institutionId: 'Institución', taxRegime: 'Régimen tributario', contributionMode: 'Modalidad', amount: 'Monto', percentage: 'Porcentaje', currency: 'Moneda' };
const msg = (e: unknown, fb: string) => (e instanceof ApiError ? e.message : fb);
const clp = (n: number) => `$${Math.round(n).toLocaleString('es-CL')}`;
const lastDay = (p: string) => { const [y, m] = p.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };

interface Period { period: string; oficial: { liquido: number; impuestoUnico: number }; vigente: { baseTributable: number; impuestoUnico: number; liquido: number }; propuesto: { baseTributable: number; impuestoUnico: number; liquido: number }; diferenciaRemuneracion: number; pagosRegistrados: number; diferenciaPendienteEstimada: number; lineas: Array<{ concepto: string; oficial: number; propuesto: number; diferencia: number }> }
interface Corr { id: string; period: string; correctionProcessId: string; status: string | null; correctionNumber: number | null }
interface Cut { id: string; period: string; diferenciaRemuneracion: string; pagado: string; enProceso: string; pendientePago: string; pendienteRecuperacion: string; excedente: string }
interface Impact { id: string; period: string; kind: string; reference: string; status: string; note: string | null }
interface State {
  id: string; number: number; status: string; category: string; sourceType: string; employeeId: string; employee: string; rut: string | null; period: { from: string; to: string | null };
  before: Record<string, unknown>; proposed: Record<string, unknown>; reason: string; antiquityMonths: number; antiquityAck: boolean; policy: { warnMonths: number; blockMonths: number | null; legalReference: string | null; validated: boolean } | null;
  support: { number: string; title: string } | null; simulation: { periods: Period[] } | null; simulatedAt: string | null; requestedBy: string; levels: Array<{ level: number; label: string }>; approvals: Array<{ id: string; level: number; decision: string; userEmail: string; comment: string | null; decidedAt: string }>; blockers: string[];
  corrections: Corr[]; conciliacion: Cut[]; impacts: Impact[]; audit: Array<{ id: string; action: string; performedBy: string; performedAt: string; reason: string | null }>; newRecordIds: string[]; retroactivityIds: string[];
  can: { edit: boolean; submit: boolean; decide: boolean; decideReasons: string[]; apply: boolean; corrections: boolean; reconcile: boolean; resolveImpact: boolean; cancel: boolean };
}

export function PayrollRegularizationsPage() {
  const { id } = useParams<{ id: string }>();
  if (id === 'new') return <NewRegularization />;
  return id ? <Detail id={id} /> : <List />;
}

function List() {
  const [rows, setRows] = useState<Array<{ id: string; number: number; status: string; category: string; period: { from: string; to: string | null }; employee: string; rut: string | null; requestedBy: string }>>([]);
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.get<typeof rows>(`/payroll-regularizations${status ? `?status=${status}` : ''}`).then(setRows).catch((e) => setError(msg(e, 'No se pudo cargar'))); }, [status]);
  return (
    <div>
      <div className="page-header"><h1>Regularizaciones</h1><label>Estado <select aria-label="Filtrar por estado" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Todos</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label></div>
      <p className="hint">Una regularización se inicia desde el candado del antecedente, en la Ficha Persona.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <table className="table"><thead><tr><th>N°</th><th>Colaborador</th><th>Tipo</th><th>Desde</th><th>Estado</th><th>Solicitó</th><th></th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td>{r.number}</td><td>{r.employee}</td><td>{r.category}</td><td>{civil(r.period.from)}</td><td>{STATUS[r.status]}</td><td>{r.requestedBy}</td><td><Link to={`/payroll-regularizations/${r.id}`}>Abrir</Link></td></tr>)}{!rows.length && <tr><td colSpan={7} className="empty">Sin regularizaciones.</td></tr>}</tbody></table>
    </div>
  );
}

function NewRegularization() {
  const [q] = useSearchParams();
  const nav = useNavigate();
  const type = q.get('type') ?? '', sourceId = q.get('id') ?? '', period = q.get('period') ?? '';
  const [afps, setAfps] = useState<Array<{ id: string; name: string }>>([]);
  const [inst, setInst] = useState<Array<{ id: string; name: string }>>([]);
  const [f, setF] = useState<Record<string, string>>({});
  const [from, setFrom] = useState(period ? `${period}-01` : '');
  const [to, setTo] = useState(period ? lastDay(period) : '');
  const [reason, setReason] = useState('');
  const [ack, setAck] = useState(false);
  const [needsAck, setNeedsAck] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.get<typeof afps>('/afp-entities').then(setAfps).catch(() => setAfps([])); api.get<typeof inst>('/health-institutions').then(setInst).catch(() => setInst([])); }, []);
  const set = (k: string, v: string) => setF({ ...f, [k]: v });
  const opt = (k: string, list: Array<[string, string]>) => <select value={f[k] ?? ''} onChange={(e) => set(k, e.target.value)}><option value="">Sin cambio</option>{list.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>;
  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null);
    const proposed: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(f)) if (v !== '') proposed[k] = ['amount', 'percentage', 'planUfValue', 'additionalContributionPct'].includes(k) ? Number(v) : v;
    if (f.contributionMode === 'PORCENTAJE') proposed.amount = null;
    if (f.contributionMode === 'MONTO') proposed.percentage = null;
    try { const r = await api.post<{ id: string }>('/payroll-regularizations', { sourceType: type, sourceId, periodFrom: from, periodTo: to || null, proposed, reason, acknowledgeAntiquity: ack }); nav(`/payroll-regularizations/${r.id}`); }
    catch (err) { const t = msg(err, 'No se pudo crear la solicitud'); if (/antigüedad/.test(t) && /confirme/.test(t)) setNeedsAck(true); setError(t); }
  }
  if (!type || !sourceId) return <p className="error">Abra la regularización desde el candado del antecedente en la Ficha Persona.</p>;
  return (
    <div>
      <div className="page-header"><h1>Nueva regularización</h1><Link to="/payroll-regularizations">Volver</Link></div>
      {error && <p className="error" role="alert">{error}</p>}
      <form className="card form-grid" onSubmit={submit}>
        <label>Desde (primer día del mes)<input type="date" required value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>Hasta (último día del mes; vacío = hasta el fin de la vigencia)<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        {type === 'EMPLOYEE_AFP' && <><label>AFP{opt('afpId', afps.map((a) => [a.id, a.name]))}</label><label>Fondo{opt('fundType', ['A', 'B', 'C', 'D', 'E'].map((x) => [x, x]))}</label></>}
        {type === 'HEALTH_AFFILIATION' && <><label>Institución{opt('healthInstitutionId', inst.map((a) => [a.id, a.name]))}</label><label>Plan (UF)<input type="number" step="0.0001" min="0" value={f.planUfValue ?? ''} onChange={(e) => set('planUfValue', e.target.value)} /></label></>}
        {type === 'PENSION_SAVING' && <>
          <label>Régimen tributario{opt('taxRegime', [['A', 'A'], ['B', 'B']])}</label>
          <label>Modalidad{opt('contributionMode', [['MONTO', 'Monto'], ['PORCENTAJE', 'Porcentaje']])}</label>
          <label>Monto<input type="number" step="any" min="0" value={f.amount ?? ''} onChange={(e) => set('amount', e.target.value)} /></label>
          <label>Porcentaje (%)<input type="number" step="0.0001" min="0" max="100" value={f.percentage ?? ''} onChange={(e) => set('percentage', e.target.value)} /></label>
        </>}
        <label style={{ gridColumn: '1 / -1' }}>Motivo (obligatorio)<input minLength={10} maxLength={500} required value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        {needsAck && <label style={{ gridColumn: '1 / -1' }}><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> Confirmo que revisé el plazo aplicable a este período antiguo</label>}
        <div className="form-actions"><button type="submit">Crear solicitud</button></div>
      </form>
    </div>
  );
}

function Detail({ id }: { id: string }) {
  const [s, setS] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [docs, setDocs] = useState<Array<{ id: string; number: string; title: string }>>([]);
  const [doc, setDoc] = useState('');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api.get<State>(`/payroll-regularizations/${id}`).then(setS).catch((e) => setError(msg(e, 'No se pudo cargar'))), [id]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (s?.can.edit) api.get<typeof docs>(`/payroll-regularizations/${id}/support-options`).then(setDocs).catch(() => setDocs([])); }, [id, s?.can.edit]);
  const act = async (fn: () => Promise<unknown>, ok: string) => { setBusy(true); setError(null); setNotice(null); try { await fn(); setNotice(ok); await load(); } catch (e) { setError(msg(e, 'No se pudo completar la operación')); } finally { setBusy(false); } };
  const post = (p: string, b?: unknown) => api.post(`/payroll-regularizations/${id}/${p}`, b ?? {});
  if (!s) return error ? <p className="error" role="alert">{error}</p> : <p className="hint">Cargando…</p>;
  const nextLevel = s.status === 'PENDIENTE_N1' ? 1 : s.status === 'PENDIENTE_N2' ? 2 : null;
  return (
    <div>
      <div className="page-header"><h1>Regularización N° {s.number} · <span className="badge pending">{STATUS[s.status]}</span></h1><Link to="/payroll-regularizations">Volver</Link></div>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="success" role="status">{notice}</p>}
      <section className="card">
        <p><strong>{s.employee}</strong> · {s.rut} · {s.category} · desde {civil(s.period.from)} hasta {s.period.to ? civil(s.period.to) : 'fin de la vigencia'}</p>
        <table className="table"><thead><tr><th>Dato</th><th>Actual</th><th>Propuesto</th></tr></thead><tbody>{Object.keys(s.proposed).map((k) => <tr key={k}><td>{FIELD[k] ?? k}</td><td>{String(s.before[k] ?? '—')}</td><td><strong>{String(s.proposed[k] ?? '—')}</strong></td></tr>)}</tbody></table>
        <p>Motivo: {s.reason}</p><p className="hint">Solicitó {s.requestedBy}. Antigüedad: {s.antiquityMonths} meses{s.antiquityAck ? ' (advertencia reconocida)' : ''}.{s.policy && !s.policy.validated ? ' La política de antigüedad aún no tiene validación normativa.' : ''}</p>
      </section>

      <section className="card"><h3>Respaldo documental</h3>
        {s.support ? <p>{s.support.number} · {s.support.title}</p> : <p className="hint">Sin respaldo. Es obligatorio para enviar.</p>}
        {s.can.edit && <div className="row-actions"><select aria-label="Documento de respaldo" value={doc} onChange={(e) => setDoc(e.target.value)}><option value="">Elegir del Expediente Digital…</option>{docs.map((d) => <option key={d.id} value={d.id}>{d.number} · {d.title}</option>)}</select><button disabled={!doc || busy} onClick={() => act(() => post('support', { documentId: doc }), 'Respaldo adjuntado.')}>Adjuntar</button></div>}
      </section>

      <section className="card"><h3>Simulación</h3>
        {s.can.edit && <button disabled={busy} onClick={() => act(() => post('simulate'), 'Simulación registrada. No modifica la nómina.')}>{s.simulation ? 'Simular de nuevo' : 'Simular'}</button>}
        {s.simulation?.periods.map((p) => (
          <div key={p.period}>
            <h4>{p.period}</h4>
            <table className="table"><thead><tr><th>Escenario</th><th>Base tributable</th><th>Impuesto Único</th><th>Líquido</th></tr></thead><tbody>
              <tr><td>Antecedente vigente</td><td>{clp(p.vigente.baseTributable)}</td><td>{clp(p.vigente.impuestoUnico)}</td><td>{clp(p.vigente.liquido)}</td></tr>
              <tr><td>Propuesto</td><td>{clp(p.propuesto.baseTributable)}</td><td>{clp(p.propuesto.impuestoUnico)}</td><td>{clp(p.propuesto.liquido)}</td></tr>
              <tr><td>Oficial (nóminas registradas)</td><td>—</td><td>{clp(p.oficial.impuestoUnico)}</td><td>{clp(p.oficial.liquido)}</td></tr>
            </tbody></table>
            <p><strong>Diferencia de remuneración: {clp(p.diferenciaRemuneracion)}</strong> · Pagos registrados en GPR: {clp(p.pagosRegistrados)}</p>
            <ul className="compact">{p.lineas.map((l) => <li key={l.concepto}>{l.concepto}: {clp(l.oficial)} → {clp(l.propuesto)} ({clp(l.diferencia)})</li>)}</ul>
          </div>
        ))}
      </section>

      <section className="card"><h3>Aprobación en dos niveles</h3>
        <table className="table"><thead><tr><th>Nivel</th><th>Decisión</th><th>Responsable</th><th>Comentario</th></tr></thead><tbody>{s.levels.map((l) => { const a = s.approvals.find((x) => x.level === l.level); return <tr key={l.level}><td>{l.level} · {l.label}</td><td>{a?.decision ?? 'Pendiente'}</td><td>{a?.userEmail ?? '—'}</td><td>{a?.comment ?? '—'}</td></tr>; })}</tbody></table>
        {nextLevel && (s.can.decide ? <div className="row-actions"><input aria-label="Comentario" placeholder="Comentario (obligatorio para rechazar)" value={comment} onChange={(e) => setComment(e.target.value)} /><button disabled={busy} onClick={() => act(() => post('decision', { decision: 'APROBAR', comment }), `Nivel ${nextLevel} aprobado.`)}>Aprobar nivel {nextLevel}</button><button className="secondary" disabled={busy} onClick={() => act(() => post('decision', { decision: 'RECHAZAR', comment }), 'Solicitud rechazada.')}>Rechazar</button></div> : <p className="hint">No puede decidir este nivel: {s.can.decideReasons.join('; ')}.</p>)}
      </section>

      {s.status === 'APROBADA' && s.blockers.length > 0 && <p className="error">No se puede aplicar todavía: {s.blockers.join('; ')}.</p>}
      <div className="row-actions">
        {s.can.submit && <button disabled={busy} onClick={() => act(() => post('submit'), 'Solicitud enviada a aprobación.')}>Enviar a aprobación</button>}
        {s.can.apply && <button disabled={busy} onClick={() => act(() => post('apply'), 'Regularización aplicada: se creó la versión nueva del antecedente.')}>Aplicar regularización</button>}
        {s.can.corrections && <button disabled={busy} onClick={() => act(() => post('corrections'), 'Etapa de corrección registrada.')}>Generar nómina de corrección</button>}
        {s.can.reconcile && <button disabled={busy} onClick={() => act(() => post('reconcile'), 'Corte de conciliación registrado.')}>Conciliar</button>}
        {s.can.cancel && <button className="secondary" disabled={busy} onClick={() => { const r = window.prompt('Motivo de la anulación (mínimo 10 caracteres):'); if (r?.trim()) void act(() => post('cancel', { reason: r.trim() }), 'Solicitud anulada.'); }}>Anular solicitud</button>}
      </div>

      {s.corrections.length > 0 && <section className="card"><h3>Nómina de corrección</h3><ul className="compact">{s.corrections.map((c) => <li key={c.id}>{c.period}: <Link to={`/payroll-corrections/${c.correctionProcessId}`}>Corrección N° {c.correctionNumber}</Link> · {c.status}</li>)}</ul></section>}

      {s.conciliacion.length > 0 && <section className="card"><h3>Conciliación</h3><table className="table"><thead><tr><th>Período</th><th>Diferencia de remuneración</th><th>Pagado</th><th>En proceso</th><th>Pendiente de pago</th><th>Pendiente de recuperación</th><th>Excedente</th></tr></thead><tbody>{s.conciliacion.map((c) => <tr key={c.id}><td>{c.period}</td><td>{clp(+c.diferenciaRemuneracion)}</td><td>{clp(+c.pagado)}</td><td>{clp(+c.enProceso)}</td><td>{clp(+c.pendientePago)}</td><td>{clp(+c.pendienteRecuperacion)}</td><td>{clp(+c.excedente)}</td></tr>)}</tbody></table></section>}

      {s.impacts.length > 0 && <section className="card"><h3>Impacto en declaraciones y documentos</h3><p className="hint">GPR no presenta estas declaraciones: aquí se controla que cada una se revise.</p><table className="table"><thead><tr><th>Período</th><th>Tipo</th><th>Referencia</th><th>Estado</th><th>Nota</th><th></th></tr></thead><tbody>{s.impacts.map((i) => <tr key={i.id}><td>{i.period}</td><td>{IMPACT[i.kind]}</td><td>{i.reference}</td><td>{i.status}</td><td>{i.note ?? '—'}</td><td>{s.can.resolveImpact && i.status === 'PENDIENTE' && <span className="row-actions">{(['ATENDIDO', 'NO_APLICA'] as const).map((st) => <button key={st} className="secondary" disabled={busy} onClick={() => { const n = window.prompt('Detalle (mínimo 5 caracteres):'); if (n?.trim()) void act(() => post(`impacts/${i.id}`, { status: st, note: n.trim() }), 'Impacto actualizado.'); }}>{st === 'ATENDIDO' ? 'Atendido' : 'No aplica'}</button>)}</span>}</td></tr>)}</tbody></table></section>}

      <section className="card"><h3>Bitácora</h3><ul className="compact">{s.audit.map((a) => <li key={a.id}>{new Date(a.performedAt).toLocaleString('es-CL')} · {a.action} · {a.performedBy}{a.reason ? ` · ${a.reason}` : ''}</li>)}</ul></section>
    </div>
  );
}
