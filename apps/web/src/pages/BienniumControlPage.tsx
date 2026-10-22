import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { ApsLaborInstitution, Employee } from '../api/types';

type RecordStatus = 'REGISTERED' | 'CERTIFIED' | 'APPROVED' | 'REJECTED';
interface ExperienceDocument { id: string; documentType: string; name: string; number: string | null; issueDate: string | null; reference: string | null; createdBy: string | null }
interface ExperienceRecord {
  id: string; institutionId: string; institution: { id: string; name: string }; positionName: string | null; startDate: string; endDate: string; days: number;
  status: RecordStatus; certifiedBy: string | null; approvedBy: string | null; resolutionNumber: string | null; notes: string | null; approvalDocumentId: string | null; approvalReason: string | null;
  deletedAt: string | null; deletedBy: string | null; deleteReason: string | null; documents: ExperienceDocument[];
}
interface Completion { biennium: number; date: string; days: number }
interface PeriodRef { source: 'CONTRATO' | 'ANTECEDENTE'; ref: string; label: string; from: string; to: string | null }
interface Conflict { a: PeriodRef; b: PeriodRef; from: string; to: string | null; days: number; counted: boolean }
interface Review { id: string; action: string; decision: string | null; reason: string | null; performedBy: string | null; performedAt: string; document: { documentType: string; name: string; number: string | null } | null; previousState: Record<string, unknown> | null; newState: Record<string, unknown> | null }
interface Overview {
  asOf: string;
  policy: { id: string | null; scope: string; maxBienniums: number; daysPerBiennium: number };
  records: ExperienceRecord[];
  contracts: Array<{ id: string; contractNumber: string; legalEntity: string; startDate: string; endDate: string | null }>;
  consolidation: { consolidatedDays: number; grossDays: number; overlappingDays: number; bienniums: number; lastCompletion: Completion | null; next: Completion | null; completions: Completion[]; maxReached: boolean; merged: Array<{ from: string; to: string | null }>; gaps: Array<{ from: string; to: string; days: number }> };
  conflicts: Conflict[]; issues: string[];
  integrated: Array<{ itemCode: string; validFrom: string; validTo: string | null; value: string | null }>;
}
interface Policy { id: string; laborRegimeId: string | null; maxBienniums: number; daysPerBiennium: number; notes: string | null; updatedBy: string | null; laborRegime: { code: string; name: string } | null }

const STATUS: Record<RecordStatus, string> = { REGISTERED: 'Registrado', CERTIFIED: 'Certificado', APPROVED: 'Aprobado', REJECTED: 'Rechazado' };
const ACTIONS: Record<string, string> = { REGISTER: 'Registro', CORRECT: 'Corrección', DOCUMENT: 'Documento agregado', CERTIFY: 'Certificación', APPROVE: 'Aprobación', REJECT: 'Rechazo', ANNUL: 'Anulación' };
const DOC_TYPES = [['CERTIFICADO', 'Certificado de servicios'], ['CONTRATO', 'Contrato'], ['RESOLUCION', 'Resolución'], ['FINIQUITO', 'Finiquito'], ['OTRO', 'Otro']];
const day = (v: string | null | undefined) => (v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : 'vigente');
const emptyForm = () => ({ institutionId: '', positionName: '', startDate: '', endDate: '', resolutionNumber: '', notes: '' });
const emptyDoc = () => ({ documentType: 'CERTIFICADO', name: '', number: '', issueDate: '', reference: '' });

/**
 * BIE-002 — Control de Bienios. Antecedentes de experiencia en otras instituciones o empleadores
 * (registrado → certificado → aprobado), contratos de la empresa incorporados automáticamente y
 * consolidación sin duplicar días superpuestos. Nómina recibe solo los bienios integrados en la
 * Clase de Datos BIE.
 */
export function BienniumControlPage() {
  const [tab, setTab] = useState<'employee' | 'policies'>('employee');
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [institutions, setInstitutions] = useState<ApsLaborInstitution[]>([]);
  const [employeeId, setEmployeeId] = useState('');
  const [data, setData] = useState<Overview | null>(null);
  const [form, setForm] = useState(emptyForm());
  const [editing, setEditing] = useState<string | null>(null);
  const [docFor, setDocFor] = useState<string | null>(null);
  const [doc, setDoc] = useState(emptyDoc());
  const [showDeleted, setShowDeleted] = useState(false);
  const [review, setReview] = useState<{ id: string; documentId: string; reason: string; resolutionNumber: string } | null>(null);
  const [history, setHistory] = useState<{ id: string; rows: Review[] } | null>(null);
  const [policies, setPolicies] = useState<Policy[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const fail = (err: unknown, msg: string) => setError(err instanceof ApiError ? err.message : msg);

  useEffect(() => {
    Promise.all([api.get<Employee[]>('/employees'), api.get<ApsLaborInstitution[]>('/aps-labor-institutions'), api.get<Policy[]>('/employee-experience/policies')])
      .then(([e, i, p]) => { setEmployees(e); setInstitutions(i); setPolicies(p); })
      .catch((err) => fail(err, 'No se pudieron cargar los catálogos'));
  }, []);

  async function load(id = employeeId) {
    if (!id) { setData(null); return; }
    setData(await api.get<Overview>(`/employee-experience?employeeId=${id}`));
  }
  useEffect(() => { setForm(emptyForm()); setEditing(null); setDocFor(null); void load().catch((err) => fail(err, 'No se pudo cargar el colaborador')); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [employeeId]);

  async function run(action: () => Promise<unknown>, ok: string) {
    setError(null); setInfo(null);
    try { await action(); setInfo(ok); await load(); } catch (err) { fail(err, 'Acción no permitida'); }
  }

  const save = () => run(async () => {
    const reason = editing ? window.prompt('Motivo de la corrección (queda en la bitácora con el estado anterior):') : null;
    if (editing && !reason) throw new ApiError(400, 'La corrección requiere un motivo');
    const body = { institutionId: form.institutionId, positionName: form.positionName, startDate: form.startDate, endDate: form.endDate, resolutionNumber: form.resolutionNumber, notes: form.notes };
    if (editing) await api.patch(`/employee-experience/${editing}`, { ...body, reason });
    else await api.post('/employee-experience', { ...body, employeeId });
    setForm(emptyForm()); setEditing(null);
  }, editing ? 'Antecedente actualizado: vuelve a «Registrado» y debe certificarse y aprobarse de nuevo.' : 'Antecedente registrado. Adjunte su respaldo, certifíquelo y apruébelo para que cuente.');

  const addDoc = (id: string) => run(async () => {
    await api.post(`/employee-experience/${id}/documents`, { ...doc, issueDate: doc.issueDate || undefined, number: doc.number || undefined, reference: doc.reference || undefined });
    setDoc(emptyDoc()); setDocFor(null);
  }, 'Documento agregado.');

  function edit(r: ExperienceRecord) {
    setEditing(r.id);
    setForm({ institutionId: r.institutionId, positionName: r.positionName ?? '', startDate: r.startDate.slice(0, 10), endDate: r.endDate.slice(0, 10), resolutionNumber: r.resolutionNumber ?? '', notes: r.notes ?? '' });
  }
  function remove(r: ExperienceRecord) {
    const reason = window.prompt('Motivo de la eliminación (queda registrado):');
    if (reason) void run(() => api.post(`/employee-experience/${r.id}/delete`, { reason }), 'Antecedente eliminado (lógicamente).');
  }
  const decide = (decision: 'approve' | 'reject') => review && run(async () => {
    const body = decision === 'approve'
      ? { documentId: review.documentId, reason: review.reason, resolutionNumber: review.resolutionNumber || undefined }
      : { documentId: review.documentId || undefined, reason: review.reason };
    const r = await api.post<{ overlaps?: Conflict[] }>(`/employee-experience/${review.id}/${decision}`, body);
    setReview(null);
    if (r.overlaps?.length) setInfo(`Aprobado. Traslapos con otros períodos (se cuentan una sola vez): ${r.overlaps.map((o) => `${o.a.label} / ${o.b.label}: ${o.days} días`).join('; ')}`);
  }, decision === 'approve' ? 'Antecedente aprobado: se integrará a la Clase de Datos BIE.' : 'Antecedente rechazado: no se reconoce (queda en el historial).');
  async function showHistory(id: string) {
    try { setHistory({ id, rows: await api.get<Review[]>(`/employee-experience/${id}/history`) }); } catch (err) { fail(err, 'No se pudo cargar el historial'); }
  }

  async function savePolicy(p: Policy, maxBienniums: number, daysPerBiennium: number) {
    setError(null); setInfo(null);
    try {
      const r = await api.patch<{ reconciled: number }>(`/employee-experience/policies/${p.id}`, { maxBienniums, daysPerBiennium, notes: p.notes ?? undefined });
      setInfo(`Política guardada. Colaboradores a reconciliar: ${r.reconciled}.`);
      setPolicies(await api.get<Policy[]>('/employee-experience/policies'));
    } catch (err) { fail(err, 'No se pudo guardar la política'); }
  }

  const records = (data?.records ?? []).filter((r) => showDeleted || !r.deletedAt);
  const c = data?.consolidation;
  const activeInstitutions = institutions.filter((i) => i.active);

  return (
    <div>
      <h1>Control de Bienios</h1>
      <p className="hint">
        Experiencia acreditada en otras instituciones o empleadores y contratos de la empresa (incorporados automáticamente). Los días
        superpuestos se cuentan una sola vez. Solo los antecedentes <strong>aprobados</strong> se reconocen; Nómina los recibe integrados
        en la Clase de Datos BIE y el siguiente bienio rige desde su fecha de cumplimiento.
      </p>
      {error && <p className="error">{error}</p>}
      {info && <p className="hint">{info}</p>}
      <div className="tabs">
        <button className={tab === 'employee' ? 'active' : ''} onClick={() => setTab('employee')}>Por colaborador</button>
        <button className={tab === 'policies' ? 'active' : ''} onClick={() => setTab('policies')}>Política de bienios</button>
      </div>

      {tab === 'policies' && (
        <table className="table">
          <thead><tr><th>Alcance</th><th>Máximo de bienios</th><th>Días por bienio</th><th>Actualizada por</th><th></th></tr></thead>
          <tbody>
            {policies.map((p) => <PolicyRow key={p.id} policy={p} onSave={savePolicy} />)}
          </tbody>
        </table>
      )}

      {tab === 'employee' && (
        <>
          <div className="form-grid">
            <label>Colaborador
              <select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
                <option value="">Seleccione…</option>
                {employees.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}</option>)}
              </select>
            </label>
          </div>

          {data && c && (
            <>
              <div className="card">
                <h3 style={{ marginTop: 0 }}>Consolidación al {day(data.asOf)}</h3>
                <p>
                  <strong>{c.bienniums}</strong> bienio{c.bienniums === 1 ? '' : 's'} completo{c.bienniums === 1 ? '' : 's'}
                  {c.maxReached ? ' (máximo alcanzado)' : ''} · {c.consolidatedDays} días consolidados · {c.overlappingDays} días superpuestos no duplicados
                </p>
                <p className="hint">
                  Política {data.policy.scope.toLowerCase()}: {data.policy.daysPerBiennium} días por bienio, máximo {data.policy.maxBienniums}.
                  {c.lastCompletion ? ` Último bienio cumplido el ${day(c.lastCompletion.date)}.` : ''}
                  {c.next ? ` Próximo bienio (${c.next.biennium}) el ${day(c.next.date)}, si continúa el contrato vigente.` : ''}
                </p>
              </div>

              <h3>Contratos de la empresa (automáticos)</h3>
              <table className="table">
                <thead><tr><th>Contrato</th><th>Empleador</th><th>Desde</th><th>Hasta</th></tr></thead>
                <tbody>
                  {data.contracts.map((k) => <tr key={k.id}><td>{k.contractNumber}</td><td>{k.legalEntity}</td><td>{day(k.startDate)}</td><td>{day(k.endDate)}</td></tr>)}
                  {data.contracts.length === 0 && <tr><td colSpan={4} className="empty">Sin contratos.</td></tr>}
                </tbody>
              </table>

              <h3>Antecedentes de experiencia</h3>
              <label className="hint"><input type="checkbox" checked={showDeleted} onChange={(e) => setShowDeleted(e.target.checked)} /> Mostrar eliminados</label>
              <table className="table">
                <thead><tr><th>Institución / empleador</th><th>Cargo</th><th>Desde</th><th>Hasta</th><th>Días</th><th>Estado</th><th>Respaldo</th><th></th></tr></thead>
                <tbody>
                  {records.map((r) => (
                    <tr key={r.id} style={r.deletedAt ? { opacity: 0.5 } : undefined}>
                      <td>{r.institution.name}</td>
                      <td>{r.positionName ?? '—'}</td>
                      <td>{day(r.startDate)}</td>
                      <td>{day(r.endDate)}</td>
                      <td>{r.days}</td>
                      <td>
                        {r.deletedAt ? `Anulado (${r.deleteReason ?? ''})` : STATUS[r.status]}
                        {r.approvedBy && !r.deletedAt ? <div className="hint">Aprobado por {r.approvedBy}{r.resolutionNumber ? ` · Res. ${r.resolutionNumber}` : ''}{r.approvalReason ? ` · ${r.approvalReason}` : ''}</div> : null}
                      </td>
                      <td>
                        {r.documents.map((d) => <div key={d.id} className="hint">{d.documentType}: {d.name}{d.number ? ` N.º ${d.number}` : ''}</div>)}
                        {r.documents.length === 0 && <span className="hint">Sin documentos</span>}
                      </td>
                      <td className="row-actions">
                        {!r.deletedAt && (
                          <>
                            <button type="button" onClick={() => edit(r)}>Editar</button>
                            <button type="button" onClick={() => { setDocFor(r.id); setDoc(emptyDoc()); }}>Documento</button>
                            {r.status === 'REGISTERED' && <button type="button" disabled={!r.documents.length} onClick={() => run(() => api.post(`/employee-experience/${r.id}/certify`, {}), 'Antecedente certificado.')}>Certificar</button>}
                            {(r.status === 'REGISTERED' || r.status === 'CERTIFIED') && <button type="button" onClick={() => setReview({ id: r.id, documentId: r.documents[0]?.id ?? '', reason: '', resolutionNumber: r.resolutionNumber ?? '' })}>Revisar</button>}
                            <button type="button" onClick={() => remove(r)}>Anular</button>
                          </>
                        )}
                        <button type="button" onClick={() => showHistory(r.id)}>Historial</button>
                      </td>
                    </tr>
                  ))}
                  {records.length === 0 && <tr><td colSpan={8} className="empty">Sin antecedentes registrados.</td></tr>}
                </tbody>
              </table>

              {review && (() => {
                const rec = data.records.find((x) => x.id === review.id);
                return (
                  <div className="card">
                    <h3 style={{ marginTop: 0 }}>Revisión administrativa — {rec?.institution.name}</h3>
                    <p className="hint">El operador actúa como responsable de la acreditación administrativa: revisa el respaldo y registra su decisión y motivo (no se le atribuye calidad de ministro de fe). Aprobar requiere que el antecedente esté certificado.</p>
                    <div className="form-grid">
                      <label>Documento revisado
                        <select value={review.documentId} onChange={(e) => setReview({ ...review, documentId: e.target.value })}>
                          <option value="">Seleccione…</option>
                          {(rec?.documents ?? []).map((d) => <option key={d.id} value={d.id}>{d.documentType}: {d.name}{d.number ? ` N.º ${d.number}` : ''}</option>)}
                        </select>
                      </label>
                      <label>Motivo de la decisión<input value={review.reason} maxLength={500} onChange={(e) => setReview({ ...review, reason: e.target.value })} /></label>
                      <label>N.º de resolución (opcional)<input value={review.resolutionNumber} maxLength={60} onChange={(e) => setReview({ ...review, resolutionNumber: e.target.value })} /></label>
                    </div>
                    <div className="row-actions">
                      <button type="button" disabled={rec?.status !== 'CERTIFIED' || !review.documentId || review.reason.trim().length < 5} onClick={() => decide('approve')}>Aprobar</button>
                      <button type="button" disabled={review.reason.trim().length < 5} onClick={() => decide('reject')}>Rechazar</button>
                      <button type="button" onClick={() => setReview(null)}>Cancelar</button>
                    </div>
                  </div>
                );
              })()}

              {history && (
                <div className="card">
                  <h3 style={{ marginTop: 0 }}>Historial del antecedente</h3>
                  <table className="table">
                    <thead><tr><th>Fecha</th><th>Acción</th><th>Decisión</th><th>Usuario</th><th>Documento</th><th>Motivo</th><th>Cambio</th></tr></thead>
                    <tbody>
                      {history.rows.map((h) => (
                        <tr key={h.id}>
                          <td>{new Date(h.performedAt).toLocaleString('es-CL')}</td><td>{ACTIONS[h.action] ?? h.action}</td><td>{h.decision ?? '—'}</td><td>{h.performedBy ?? '—'}</td>
                          <td>{h.document ? `${h.document.documentType}: ${h.document.name}` : '—'}</td><td>{h.reason ?? '—'}</td>
                          <td className="hint">{h.previousState && h.newState ? Object.keys(h.newState).filter((k) => JSON.stringify(h.previousState![k]) !== JSON.stringify(h.newState![k])).map((k) => `${k}: ${String(h.previousState![k] ?? '—')} → ${String(h.newState![k] ?? '—')}`).join(' · ') : ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <button type="button" onClick={() => setHistory(null)}>Cerrar</button>
                </div>
              )}

              <h3>Traslapos detectados</h3>
              <p className="hint">Los empleos simultáneos se conservan como antecedentes; sus días comunes se cuentan una sola vez.</p>
              <table className="table">
                <thead><tr><th>Período A</th><th>Período B</th><th>Tramo común</th><th>Días comunes</th><th>Cómputo</th></tr></thead>
                <tbody>
                  {data.conflicts.map((o, i) => (
                    <tr key={i}>
                      <td>{o.a.label}<div className="hint">{day(o.a.from)} a {day(o.a.to)}</div></td>
                      <td>{o.b.label}<div className="hint">{day(o.b.from)} a {day(o.b.to)}</div></td>
                      <td>{day(o.from)} a {day(o.to)}</td><td>{o.days}</td>
                      <td>{o.counted ? 'Contados una sola vez' : 'Antecedente pendiente: aún no se computa'}</td>
                    </tr>
                  ))}
                  {data.conflicts.length === 0 && <tr><td colSpan={5} className="empty">Sin traslapos.</td></tr>}
                </tbody>
              </table>
              {c.gaps.length > 0 && <p className="hint">Lagunas (válidas, no se cuentan): {c.gaps.map((g) => `${day(g.from)} a ${day(g.to)} (${g.days} días)`).join(' · ')}</p>}
              {data.issues.length > 0 && (
                <div className="error">
                  <strong>Incoherencias: la Clase BIE queda retenida hasta corregirlas</strong>
                  <ul>{data.issues.map((m, i) => <li key={i}>{m}</li>)}</ul>
                </div>
              )}

              {docFor && (
                <div className="card">
                  <h3 style={{ marginTop: 0 }}>Documento de respaldo</h3>
                  <div className="form-grid">
                    <label>Tipo<select value={doc.documentType} onChange={(e) => setDoc({ ...doc, documentType: e.target.value })}>{DOC_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
                    <label>Nombre o descripción<input value={doc.name} maxLength={200} onChange={(e) => setDoc({ ...doc, name: e.target.value })} /></label>
                    <label>Número<input value={doc.number} maxLength={60} onChange={(e) => setDoc({ ...doc, number: e.target.value })} /></label>
                    <label>Fecha de emisión<input type="date" value={doc.issueDate} onChange={(e) => setDoc({ ...doc, issueDate: e.target.value })} /></label>
                    <label>Referencia (archivo o ubicación)<input value={doc.reference} maxLength={500} onChange={(e) => setDoc({ ...doc, reference: e.target.value })} /></label>
                  </div>
                  <div className="row-actions">
                    <button type="button" disabled={doc.name.trim().length < 2} onClick={() => addDoc(docFor)}>Agregar documento</button>
                    <button type="button" onClick={() => setDocFor(null)}>Cancelar</button>
                  </div>
                </div>
              )}

              <div className="card">
                <h3 style={{ marginTop: 0 }}>{editing ? 'Editar antecedente' : 'Nuevo antecedente'}</h3>
                <div className="form-grid">
                  <label>Institución o empleador
                    <select value={form.institutionId} onChange={(e) => setForm({ ...form, institutionId: e.target.value })}>
                      <option value="">Seleccione…</option>
                      {activeInstitutions.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                    </select>
                  </label>
                  <label>Cargo o función<input value={form.positionName} maxLength={150} onChange={(e) => setForm({ ...form, positionName: e.target.value })} /></label>
                  <label>Desde<input type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></label>
                  <label>Hasta<input type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} /></label>
                  <label>N.º de resolución<input value={form.resolutionNumber} maxLength={60} onChange={(e) => setForm({ ...form, resolutionNumber: e.target.value })} /></label>
                  <label>Observaciones<input value={form.notes} maxLength={500} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
                </div>
                <p className="hint">Las instituciones y empleadores se mantienen en Catálogos APS → Institución laboral.</p>
                <div className="row-actions">
                  <button type="button" disabled={!form.institutionId || !form.startDate || !form.endDate} onClick={save}>{editing ? 'Guardar cambios' : 'Registrar antecedente'}</button>
                  {editing && <button type="button" onClick={() => { setEditing(null); setForm(emptyForm()); }}>Cancelar</button>}
                </div>
              </div>

              <h3>Integrado en Clase de Datos BIE</h3>
              <table className="table">
                <thead><tr><th>Elemento</th><th>Valor</th><th>Desde</th><th>Hasta</th></tr></thead>
                <tbody>
                  {data.integrated.map((r, i) => <tr key={i}><td>{r.itemCode}</td><td>{r.itemCode === 'BIE.FECHA_RECONOCIMIENTO' ? day(r.value) : r.value}</td><td>{day(r.validFrom)}</td><td>{day(r.validTo)}</td></tr>)}
                  {data.integrated.length === 0 && <tr><td colSpan={4} className="empty">Aún sin integrar (la integración automática procesa los cambios).</td></tr>}
                </tbody>
              </table>
            </>
          )}
        </>
      )}
    </div>
  );
}

function PolicyRow({ policy, onSave }: { policy: Policy; onSave: (p: Policy, max: number, days: number) => void }) {
  const [max, setMax] = useState(String(policy.maxBienniums));
  const [days, setDays] = useState(String(policy.daysPerBiennium));
  const changed = Number(max) !== policy.maxBienniums || Number(days) !== policy.daysPerBiennium;
  return (
    <tr>
      <td>{policy.laborRegime ? policy.laborRegime.name : 'General (todos los regímenes sin política propia)'}</td>
      <td><input type="number" min={1} max={15} value={max} onChange={(e) => setMax(e.target.value)} style={{ width: 80 }} /></td>
      <td><input type="number" min={1} value={days} onChange={(e) => setDays(e.target.value)} style={{ width: 100 }} /></td>
      <td>{policy.updatedBy ?? '—'}</td>
      <td><button type="button" disabled={!changed} onClick={() => onSave(policy, Number(max), Number(days))}>Guardar</button></td>
    </tr>
  );
}
