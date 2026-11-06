import { Fragment, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import { ELECTRONIC_SIGNATURE } from '../navigation/documentModules';
import { downloadFile, fmtDateTime, label, shortHash, useCan } from '../lib/documentFiles';

/** Gestión de Personas → Firma Electrónica (GPR-FE). */
interface Participant { id: string; stepOrder: number; role: string; fullName: string; status: string; actedAt: string | null; rejectionReason: string | null }
interface Req {
  id: string; number: string; status: string; mode: string; isSimulation: boolean; signatureOptional: boolean; countsAsSigned: boolean; simulationNotice?: string;
  versionSha256: string; providerCode: string | null; signatureMode: string | null; requestedBy: string | null; requestedAt: string; approvedBy: string | null; expiresAt: string | null; completedAt: string | null; errorMessage: string | null; cancelReason: string | null;
  document: { id: string; number: string; title: string; category: { name: string } }; version: { versionNumber: number };
  employee: { id: string; firstName: string; lastName: string }; legalEntity: { name: string }; circuit: { code: string; name: string } | null; participants: Participant[];
}

export function ElectronicSignaturePage({ view }: { view: string }) {
  const title = ELECTRONIC_SIGNATURE.options.find((o) => o.view === view)?.label ?? 'Firma Electrónica';
  return (
    <div>
      <p className="hint" aria-label="Ubicación">FIRMA ELECTRÓNICA &gt; {title.toUpperCase()}</p>
      <div className="page-header"><h1>{title}</h1></div>
      <div className="alert alert-warning">Las integraciones con proveedores reales están desactivadas hasta su contratación y validación. El proveedor MOCK solo opera sobre copias de simulación y no produce firmas con validez jurídica.</div>
      {view === 'providers' ? <ProvidersView /> : <RequestsView view={view} />}
    </div>
  );
}

function RequestsView({ view }: { view: string }) {
  const can = useCan();
  const [sims, setSims] = useState(false);
  const [rows, setRows] = useState<Req[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  type Artifact = { id: string; kind: string; sha256: string; fileName: string; isSimulation: boolean; createdAt: string };
  const [evidence, setEvidence] = useState<{ request: { id: string; number: string; isSimulation: boolean; documentalResult?: string; artifacts?: Artifact[]; signedVersion?: { versionNumber: number; origin?: string } | null }; events: Array<{ seq: number; eventType: string; occurredAt: string; actor: string | null; source: string; hash: string }>; verification: { ok: boolean; validezJuridica: string } } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = async () => {
    try { setRows(await api.get<Req[]>(`/electronic-signature/requests?view=${view}${sims ? '&simulations=true' : ''}`)); } catch (e) { setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'No se pudo cargar' }); }
  };
  useEffect(() => { void load(); setOpen(null); }, [view, sims]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try { await fn(); setMsg({ ok: true, text: ok }); await load(); } catch (e) { setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'La operación no se pudo completar' }); }
  };
  const reason = (q: string) => { const r = window.prompt(q); return r && r.trim().length >= 10 ? r.trim() : null; };
  const showEvidence = async (id: string) => { try { setEvidence(await api.get(`/electronic-signature/requests/${id}/evidence`)); } catch (e) { setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'Sin acceso a evidencias' }); } };

  return (
    <div className="card">
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      <label style={{ display: 'flex', gap: 4, alignItems: 'center' }}><input type="checkbox" checked={sims} onChange={(e) => setSims(e.target.checked)} /> Ver simulaciones (sin validez jurídica)</label>
      <table className="table">
        <thead><tr><th>Solicitud</th><th>Documento</th><th>Colaborador</th><th>Empresa</th><th>Circuito</th><th>Estado</th><th>Firmantes</th><th>Solicitada</th><th /></tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={9}>Sin solicitudes.</td></tr>}
          {rows.map((r) => (<Fragment key={r.id}>
            <tr>
              <td>{r.number}{r.isSimulation && <div className="badge badge-warning">SIMULACIÓN</div>}</td>
              <td>{r.document.number} v{r.version.versionNumber}<div className="hint">{r.document.category.name}</div></td>
              <td><Link to={`/employees/${r.employee.id}`}>{r.employee.firstName} {r.employee.lastName}</Link></td>
              <td>{r.legalEntity.name}</td>
              <td>{r.circuit?.name ?? '—'} ({r.mode}){r.signatureOptional && <div className="hint">Firma opcional</div>}</td>
              <td>{label(r.status)}{r.countsAsSigned && <div className="hint">Firmado</div>}</td>
              <td>{r.participants.map((p) => `${p.stepOrder}. ${p.role}: ${label(p.status)}`).join(' · ')}</td>
              <td>{fmtDateTime(r.requestedAt)}<div className="hint">{r.requestedBy}</div></td>
              <td><button className="btn btn-sm" onClick={() => { setOpen(open === r.id ? null : r.id); setEvidence(null); }}>{open === r.id ? 'Cerrar' : 'Gestionar'}</button></td>
            </tr>
            {open === r.id && (
              <tr><td colSpan={9}>
                {r.simulationNotice && <div className="alert alert-warning">{r.simulationNotice}</div>}
                {r.errorMessage && <div className="alert alert-error">{r.errorMessage}</div>}
                <p className="hint">Versión firmada: v{r.version.versionNumber} · SHA-256 <code title={r.versionSha256}>{shortHash(r.versionSha256)}</code>{r.providerCode ? ` · Proveedor ${r.providerCode} (${r.signatureMode})` : ''}{r.expiresAt ? ` · Vence ${fmtDateTime(r.expiresAt)}` : ''}</p>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {r.status === 'PENDIENTE_APROBACION' && can('signature.approve') && <>
                    <button className="btn btn-sm btn-primary" onClick={() => void run(() => api.post(`/electronic-signature/requests/${r.id}/approve`, {}), 'Solicitud aprobada')}>Aprobar</button>
                    <button className="btn btn-sm" onClick={() => { const x = reason('Motivo del rechazo de la aprobación:'); if (x) void run(() => api.post(`/electronic-signature/requests/${r.id}/reject-approval`, { reason: x }), 'Aprobación rechazada'); }}>Rechazar aprobación</button>
                  </>}
                  {(r.status === 'APROBADA' || r.status === 'ERROR') && can('signature.request') && <button className="btn btn-sm btn-primary" onClick={() => void run(() => api.post(`/electronic-signature/requests/${r.id}/send`, {}), 'Enviada a firma')}>Enviar a firma</button>}
                  {r.isSimulation && r.status === 'EN_FIRMA' && can('signature.simulate') && r.participants.filter((p) => p.status === 'HABILITADO').map((p) => (
                    <span key={p.id} style={{ display: 'inline-flex', gap: 4 }}>
                      <button className="btn btn-sm" onClick={() => void run(() => api.post(`/electronic-signature/requests/${r.id}/simulate`, { action: 'FIRMAR', participantId: p.id }), `Firma simulada de ${p.fullName}`)}>Simular firma: {p.fullName}</button>
                      <button className="btn btn-sm" onClick={() => void run(() => api.post(`/electronic-signature/requests/${r.id}/simulate`, { action: 'RECHAZAR', participantId: p.id, reason: 'Rechazo simulado' }), 'Rechazo simulado')}>Simular rechazo</button>
                    </span>
                  ))}
                  {r.isSimulation && r.status === 'EN_FIRMA' && can('signature.simulate') && <button className="btn btn-sm" onClick={() => void run(() => api.post(`/electronic-signature/requests/${r.id}/simulate`, { action: 'VENCER' }), 'Vencimiento simulado')}>Simular vencimiento</button>}
                  {['PENDIENTE_APROBACION', 'APROBADA', 'EN_FIRMA', 'ERROR'].includes(r.status) && can('signature.cancel') && <button className="btn btn-sm btn-danger" onClick={() => { const x = reason('Motivo de la anulación (mínimo 10 caracteres):'); if (x) void run(() => api.post(`/electronic-signature/requests/${r.id}/cancel`, { reason: x }), 'Solicitud anulada'); }}>Anular</button>}
                  {can('signature.evidence') && <button className="btn btn-sm" onClick={() => void showEvidence(r.id)}>Evidencias y verificación</button>}
                </div>
                <table className="table" style={{ marginTop: 8 }}><thead><tr><th>Orden</th><th>Rol</th><th>Firmante</th><th>Estado</th><th>Fecha</th><th>Motivo</th></tr></thead>
                  <tbody>{r.participants.map((p) => <tr key={p.id}><td>{p.stepOrder}</td><td>{p.role}</td><td>{p.fullName}</td><td>{label(p.status)}</td><td>{fmtDateTime(p.actedAt)}</td><td>{p.rejectionReason ?? '—'}</td></tr>)}</tbody></table>
                {evidence && (<>
                  <div className={`alert ${evidence.verification.ok ? 'alert-success' : 'alert-error'}`}>Verificación técnica: {evidence.verification.ok ? 'cadena de eventos íntegra y versión inalterada' : 'INCONSISTENCIA DETECTADA'} · Validez jurídica: {evidence.verification.validezJuridica}</div>
                  <p><strong>Resultado documental:</strong> {evidence.request.documentalResult ?? '—'}
                    {evidence.request.signedVersion?.origin === 'SIMULACION' && <> · <span className="badge open">Registro anterior: el comprobante simulado quedó como v{evidence.request.signedVersion.versionNumber} del expediente; no es el contrato</span></>}</p>
                  {!!evidence.request.artifacts?.length && (
                    <table className="table"><thead><tr><th>Evidencia / comprobante</th><th>Archivo</th><th>SHA-256</th><th>Fecha</th><th></th></tr></thead>
                      <tbody>{evidence.request.artifacts.map((a) => <tr key={a.id}>
                        <td>{a.kind === 'COMPROBANTE_SIMULACION' ? <><strong>Comprobante de firma SIMULADA</strong> <span className="badge open">sin validez jurídica · no es el contrato</span></> : 'Documento firmado por el proveedor'}</td>
                        <td>{a.fileName}</td><td title={a.sha256}><code>{shortHash(a.sha256)}</code></td><td>{fmtDateTime(a.createdAt)}</td>
                        <td><button className="btn btn-sm" onClick={() => void downloadFile(`/electronic-signature/requests/${evidence.request.id}/artifacts/${a.id}`, a.fileName).catch((e) => alert(e.message))}>Descargar</button></td>
                      </tr>)}</tbody></table>
                  )}
                  <table className="table"><thead><tr><th>#</th><th>Evento</th><th>Fecha</th><th>Actor</th><th>Origen</th><th>Hash</th></tr></thead>
                    <tbody>{evidence.events.map((e) => <tr key={e.seq}><td>{e.seq}</td><td>{e.eventType}</td><td>{fmtDateTime(e.occurredAt)}</td><td>{e.actor ?? '—'}</td><td>{e.source}</td><td><code>{shortHash(e.hash)}</code></td></tr>)}</tbody></table>
                </>)}
              </td></tr>
            )}
          </Fragment>))}
        </tbody>
      </table>
    </div>
  );
}

interface ProviderRow { id: string; providerCode: string; signatureMode: string; environment: string; status: string; enabled: boolean; implemented: boolean; simulation: boolean; credentialRef: string | null; credentialsPresent: boolean; missingCredentials: string[]; webhookSecretPresent: boolean; legalEntity: { name: string }; notes: string | null }
interface Circuit { id: string; code: string; name: string; mode: string; requiresApproval: boolean; signatureOptional: boolean; expiresInDays: number; active: boolean; category: { name: string } | null; legalEntity: { name: string } | null; laborRegime: { name: string } | null; steps: Array<{ stepOrder: number; role: string; action: string; required: boolean }> }

function ProvidersView() {
  const can = useCan();
  const [providers, setProviders] = useState<ProviderRow[]>([]);
  const [catalog, setCatalog] = useState<Array<{ code: string; name: string; implemented: boolean; simulation: boolean; requiredCredentials: string[] }>>([]);
  const [circuits, setCircuits] = useState<Circuit[]>([]);
  const [entities, setEntities] = useState<Array<{ id: string; name: string }>>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [form, setForm] = useState({ legalEntityId: '', providerCode: 'MOCK', signatureMode: 'FES', environment: 'SIMULACION', credentialRef: '', webhookSecretRef: '' });
  const load = async () => {
    try {
      const [p, c, ci, le] = await Promise.all([api.get<ProviderRow[]>('/electronic-signature/providers'), api.get<typeof catalog>('/electronic-signature/providers/catalog'), api.get<Circuit[]>('/electronic-signature/circuits'), api.get<Array<{ id: string; name: string }>>('/legal-entities')]);
      setProviders(p); setCatalog(c); setCircuits(ci); setEntities(le);
    } catch (e) { setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'No se pudo cargar' }); }
  };
  useEffect(() => { void load(); }, []);
  const run = async (fn: () => Promise<unknown>, ok: string) => { setMsg(null); try { await fn(); setMsg({ ok: true, text: ok }); await load(); } catch (e) { setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'Error' }); } };

  return (<>
    <div className="card">
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      <h3>Proveedores por empresa</h3>
      <p className="hint">Las credenciales nunca se guardan en GPR: se informa solo una referencia y se leen del entorno del servidor (GPR_FE_CRED_&lt;REF&gt;_&lt;NOMBRE&gt;; secreto de eventos GPR_FE_WEBHOOK_&lt;REF&gt;). Un proveedor real se habilita solo implementado y VALIDADO por un usuario distinto de quien lo configuró. Considerar Ley 19.799 y los requisitos de la Dirección del Trabajo en su validación (no se declara cumplimiento).</p>
      <table className="table">
        <thead><tr><th>Empresa</th><th>Proveedor</th><th>Modalidad</th><th>Ambiente</th><th>Estado</th><th>Habilitado</th><th>Credenciales</th><th>Secreto de eventos</th><th /></tr></thead>
        <tbody>{providers.map((p) => (
          <tr key={p.id}><td>{p.legalEntity.name}</td><td>{p.providerCode}{!p.implemented && <div className="hint">Integración no implementada</div>}</td><td>{p.signatureMode}</td><td>{p.environment}</td><td>{p.status}</td><td>{p.enabled ? 'Sí' : 'No'}</td>
            <td>{p.simulation ? 'No requiere' : p.credentialsPresent ? 'Presentes' : `Faltan: ${p.missingCredentials.join(', ')}`}</td><td>{p.webhookSecretPresent ? 'Presente' : '—'}</td>
            <td>{can('signature.config') && (<span style={{ display: 'inline-flex', gap: 4 }}>
              {!p.enabled && <button className="btn btn-sm" onClick={() => void run(() => api.post(`/electronic-signature/providers/${p.id}/state`, { action: 'HABILITAR' }), 'Proveedor habilitado')}>Habilitar</button>}
              {p.enabled && <button className="btn btn-sm" onClick={() => void run(() => api.post(`/electronic-signature/providers/${p.id}/state`, { action: 'DESHABILITAR' }), 'Proveedor deshabilitado')}>Deshabilitar</button>}
              {!p.simulation && p.status !== 'VALIDADO' && <button className="btn btn-sm" onClick={() => void run(() => api.post(`/electronic-signature/providers/${p.id}/state`, { action: 'VALIDAR' }), 'Proveedor validado')}>Validar</button>}
            </span>)}</td></tr>
        ))}</tbody>
      </table>
      {can('signature.config') && (<>
        <div className="form-grid">
          <label>Empresa<select value={form.legalEntityId} onChange={(e) => setForm({ ...form, legalEntityId: e.target.value })}><option value="">—</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <label>Proveedor<select value={form.providerCode} onChange={(e) => { const c = catalog.find((x) => x.code === e.target.value); setForm({ ...form, providerCode: e.target.value, environment: c?.simulation ? 'SIMULACION' : 'PRODUCCION' }); }}>{catalog.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></label>
          <label>Modalidad<select value={form.signatureMode} onChange={(e) => setForm({ ...form, signatureMode: e.target.value })}><option value="FES">Firma electrónica simple</option><option value="FEA">Firma electrónica avanzada</option></select></label>
          <label>Ambiente<input value={form.environment} readOnly /></label>
          <label>Referencia de credenciales<input value={form.credentialRef} onChange={(e) => setForm({ ...form, credentialRef: e.target.value })} placeholder="Ej.: ACME (no la clave)" /></label>
          <label>Referencia del secreto de eventos<input value={form.webhookSecretRef} onChange={(e) => setForm({ ...form, webhookSecretRef: e.target.value })} /></label>
        </div>
        <button className="btn btn-primary btn-sm" onClick={() => void run(() => api.post('/electronic-signature/providers', { ...form, credentialRef: form.credentialRef || undefined, webhookSecretRef: form.webhookSecretRef || undefined }), 'Configuración registrada')}>Registrar configuración</button>
      </>)}
    </div>
    <div className="card" style={{ marginTop: 12 }}>
      <h3>Circuitos de firma</h3>
      <table className="table">
        <thead><tr><th>Código</th><th>Nombre</th><th>Categoría</th><th>Empresa</th><th>Régimen</th><th>Modo</th><th>Aprobación</th><th>Firma</th><th>Plazo</th><th>Firmantes</th><th>Activo</th><th /></tr></thead>
        <tbody>{circuits.map((c) => (
          <tr key={c.id}><td>{c.code}</td><td>{c.name}</td><td>{c.category?.name ?? '—'}</td><td>{c.legalEntity?.name ?? 'Todas'}</td><td>{c.laborRegime?.name ?? 'Todos'}</td><td>{c.mode}</td><td>{c.requiresApproval ? 'Sí' : 'No'}</td><td>{c.signatureOptional ? 'Opcional' : 'Obligatoria'}</td><td>{c.expiresInDays} días</td>
            <td>{c.steps.map((s) => `${s.stepOrder}. ${s.role}${s.required ? '' : ' (opcional)'}`).join(' → ')}</td><td>{c.active ? 'Sí' : 'No'}</td>
            <td>{can('signature.config') && <button className="btn btn-sm" onClick={() => void run(() => api.patch(`/electronic-signature/circuits/${c.id}`, { active: !c.active }), c.active ? 'Circuito desactivado' : 'Circuito activado')}>{c.active ? 'Desactivar' : 'Activar'}</button>}</td></tr>
        ))}</tbody>
      </table>
      <p className="hint">Nuevos circuitos por empresa, categoría y régimen: POST /electronic-signature/circuits (pasos secuenciales o paralelos).</p>
    </div>
  </>);
}
