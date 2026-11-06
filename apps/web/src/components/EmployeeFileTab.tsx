import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { downloadFile, fmtDate, fmtDateTime, label, postForm, shortHash, useCan } from '../lib/documentFiles';

/** Expediente Digital del Colaborador (GPR-GD). Pestaña de la Ficha Persona y vista «Expedientes Digitales». */
export interface DocVersion { id: string; versionNumber: number; sha256: string; originalName: string; origin: string; changeReason: string | null; createdBy: string | null; createdAt: string; sizeBytes: number; isDocumentVersion?: boolean; notice?: string | null }
export interface DocRow {
  id: string; number: string; title: string; status: string; effectiveStatus: string; isOfficial: boolean; isSimulation: boolean; sourceType: string;
  periodKey: string | null; processType: string | null; correctionNumber: number | null; validFrom: string | null; validTo: string | null; currentVersionNumber: number;
  responsibleEmail: string | null; annulReason: string | null; simulationNotice?: string;
  category: { id: string; code: string; name: string; documentKind: string; signaturePolicy: string; deliveryRequired: boolean };
  legalEntity: { id: string; name: string };
  employee?: { id: string; rut: string | null; firstName: string; lastName: string };
  versions: DocVersion[];
  deliveries: Array<{ id: string; status: string; channel: string | null; issuedAt: string; deliveredAt: string | null; receivedAt: string | null; isSimulation: boolean }>;
  signatureRequests: Array<{ id: string; number: string; status: string; isSimulation: boolean; signatureOptional: boolean }>;
}
interface Category { id: string; code: string; name: string; documentKind: string; allowUpload: boolean; legalEntityId: string | null }
interface Consent { id: string; status: string; email: string | null; alternativeChannel: string | null; evidence: string; grantedAt: string; revokedAt: string | null; legalEntityId: string; legalEntity: { name: string } }

export function EmployeeFileTab({ employeeId }: { employeeId: string }) {
  const can = useCan();
  const [file, setFile] = useState<{ documents: DocRow[]; consents: Consent[] } | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [entities, setEntities] = useState<Array<{ id: string; name: string }>>([]);
  const [matrices, setMatrices] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [contracts, setContracts] = useState<Array<{ id: string; contractNumber: string; legalEntityId: string }>>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [upload, setUpload] = useState({ categoryId: '', legalEntityId: '', title: '', validFrom: '', validTo: '', file: null as File | null });
  const [gen, setGen] = useState({ matrixId: '', contractId: '', categoryId: '', title: '' });
  const [consent, setConsent] = useState({ legalEntityId: '', status: 'OTORGADO', email: '', alternativeChannel: 'PRESENCIAL', evidence: '' });
  const [showSims, setShowSims] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setFile(await api.get(`/document-management/employee-files/${employeeId}${showSims ? '?simulations=true' : ''}`));
    } catch (e) { setError(e instanceof ApiError ? e.message : 'No se pudo cargar el expediente'); }
  }, [employeeId, showSims]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    void api.get<Category[]>('/document-management/categories').then(setCategories).catch(() => undefined);
    void api.get<Array<{ id: string; name: string }>>('/legal-entities').then(setEntities).catch(() => undefined);
    void api.get<Array<{ id: string; contractNumber: string; legalEntityId: string }>>(`/contracts?employeeId=${employeeId}`).then(setContracts).catch(() => undefined);
    if (can('documents.manage')) void api.get<Array<{ id: string; code: string; name: string }>>('/document-management/templates').then(setMatrices).catch(() => undefined);
  }, [employeeId]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setError(null); setNotice(null);
    try { await fn(); setNotice(ok); await load(); } catch (e) { setError(e instanceof ApiError ? e.message : 'La operación no se pudo completar'); }
  };
  const ask = (q: string) => { const r = window.prompt(q); return r && r.trim().length >= 5 ? r.trim() : null; };

  const doUpload = () => run(async () => {
    if (!upload.file) throw new ApiError(400, 'Seleccione un archivo PDF, JPG o PNG');
    const fd = new FormData();
    for (const [k, v] of Object.entries(upload)) if (k !== 'file' && v) fd.append(k, String(v));
    fd.append('file', upload.file);
    await postForm(`/document-management/employee-files/${employeeId}/documents`, fd);
    setUpload({ categoryId: '', legalEntityId: '', title: '', validFrom: '', validTo: '', file: null });
  }, 'Documento incorporado al expediente (SHA-256 registrado)');

  const newVersion = (d: DocRow) => {
    const input = document.createElement('input'); input.type = 'file'; input.accept = '.pdf,.png,.jpg,.jpeg';
    input.onchange = () => {
      const f = input.files?.[0]; if (!f) return;
      const reason = ask('Motivo de la nueva versión (la anterior se conserva intacta):'); if (!reason) return;
      const fd = new FormData(); fd.append('reason', reason); fd.append('file', f);
      void run(() => postForm(`/document-management/documents/${d.id}/versions`, fd), 'Nueva versión registrada');
    };
    input.click();
  };

  const docs = file?.documents ?? [];
  const uploadable = categories.filter((c) => c.allowUpload);

  return (
    <div>
      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}
      <div className="toolbar" style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
        {can('documents.manage') && <button className="btn btn-sm" onClick={() => void run(() => api.post('/document-management/sync', { employeeId }), 'Expediente sincronizado con contratos, anexos y liquidaciones definitivas')}>Sincronizar con GPR</button>}
        <label style={{ display: 'flex', gap: 4, alignItems: 'center' }}><input type="checkbox" checked={showSims} onChange={(e) => setShowSims(e.target.checked)} /> Mostrar simulaciones</label>
      </div>

      <table className="table">
        <thead><tr><th>N.º</th><th>Categoría</th><th>Título</th><th>Empresa</th><th>Estado</th><th>Versión</th><th>Entrega</th><th>Firma</th><th /></tr></thead>
        <tbody>
          {docs.length === 0 && <tr><td colSpan={9}>El expediente no tiene documentos.</td></tr>}
          {docs.map((d) => (
            <DocLine key={d.id} d={d} open={open === d.id} onToggle={() => setOpen(open === d.id ? null : d.id)} can={can} run={run} ask={ask} onNewVersion={() => newVersion(d)} />
          ))}
        </tbody>
      </table>

      {can('documents.manage') && (
        <div className="card" style={{ marginTop: 12 }}>
          <h3>Incorporar documento</h3>
          <div className="form-grid">
            <label>Categoría<select value={upload.categoryId} onChange={(e) => setUpload({ ...upload, categoryId: e.target.value })}><option value="">—</option>{uploadable.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
            <label>Empresa<select value={upload.legalEntityId} onChange={(e) => setUpload({ ...upload, legalEntityId: e.target.value })}><option value="">—</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
            <label>Título<input value={upload.title} onChange={(e) => setUpload({ ...upload, title: e.target.value })} /></label>
            <label>Vigente desde<input type="date" value={upload.validFrom} onChange={(e) => setUpload({ ...upload, validFrom: e.target.value })} /></label>
            <label>Vigente hasta<input type="date" value={upload.validTo} onChange={(e) => setUpload({ ...upload, validTo: e.target.value })} /></label>
            <label>Archivo (PDF, JPG o PNG; máx. 10 MB)<input type="file" accept=".pdf,.png,.jpg,.jpeg" onChange={(e) => setUpload({ ...upload, file: e.target.files?.[0] ?? null })} /></label>
          </div>
          <button className="btn btn-primary btn-sm" onClick={() => void doUpload()}>Incorporar</button>
          {matrices.length > 0 && (<>
            <h3 style={{ marginTop: 12 }}>Generar desde plantilla</h3>
            <div className="form-grid">
              <label>Plantilla (matriz)<select value={gen.matrixId} onChange={(e) => setGen({ ...gen, matrixId: e.target.value })}><option value="">—</option>{matrices.map((m) => <option key={m.id} value={m.id}>{m.code} — {m.name}</option>)}</select></label>
              <label>Contrato<select value={gen.contractId} onChange={(e) => setGen({ ...gen, contractId: e.target.value })}><option value="">—</option>{contracts.map((c) => <option key={c.id} value={c.id}>{c.contractNumber}</option>)}</select></label>
              <label>Categoría<select value={gen.categoryId} onChange={(e) => setGen({ ...gen, categoryId: e.target.value })}><option value="">—</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
              <label>Título<input value={gen.title} onChange={(e) => setGen({ ...gen, title: e.target.value })} /></label>
            </div>
            <button className="btn btn-sm" onClick={() => void run(() => api.post(`/document-management/employee-files/${employeeId}/generate`, gen), 'Documento generado en PDF como borrador')}>Generar PDF</button>
          </>)}
        </div>
      )}

      <div className="card" style={{ marginTop: 12 }}>
        <h3>Consentimiento para documentación laboral electrónica</h3>
        <table className="table">
          <thead><tr><th>Empresa</th><th>Estado</th><th>Correo</th><th>Canal alternativo</th><th>Evidencia</th><th>Desde</th><th /></tr></thead>
          <tbody>
            {(file?.consents ?? []).length === 0 && <tr><td colSpan={7}>Sin registros: las entregas electrónicas no proceden hasta registrar el consentimiento.</td></tr>}
            {(file?.consents ?? []).map((c) => (
              <tr key={c.id}>
                <td>{c.legalEntity.name}</td><td>{label(c.status)}</td><td>{c.email ?? '—'}</td><td>{c.alternativeChannel ?? '—'}</td><td>{c.evidence}</td><td>{fmtDate(c.grantedAt)}{c.revokedAt ? ` → ${fmtDate(c.revokedAt)}` : ''}</td>
                <td>{c.status !== 'REVOCADO' && can('documents.delivery') && <button className="btn btn-sm" onClick={() => { const reason = ask('Motivo de la revocación:'); if (reason) void run(() => api.post(`/document-management/consents/${c.id}/revoke`, { reason }), 'Consentimiento revocado'); }}>Revocar</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {can('documents.delivery') && (
          <div className="form-grid">
            <label>Empresa<select value={consent.legalEntityId} onChange={(e) => setConsent({ ...consent, legalEntityId: e.target.value })}><option value="">—</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
            <label>Decisión<select value={consent.status} onChange={(e) => setConsent({ ...consent, status: e.target.value })}><option value="OTORGADO">Otorga consentimiento</option><option value="RECHAZADO">No consiente</option></select></label>
            <label>Correo de recepción<input value={consent.email} onChange={(e) => setConsent({ ...consent, email: e.target.value })} /></label>
            <label>Canal alternativo<select value={consent.alternativeChannel} onChange={(e) => setConsent({ ...consent, alternativeChannel: e.target.value })}><option value="PRESENCIAL">Presencial</option><option value="CORREO_POSTAL">Correo postal</option><option value="OTRO">Otro</option></select></label>
            <label>Evidencia<input value={consent.evidence} onChange={(e) => setConsent({ ...consent, evidence: e.target.value })} placeholder="Ej.: formulario firmado, folio" /></label>
            <div><button className="btn btn-sm" onClick={() => void run(() => api.post(`/document-management/employee-files/${employeeId}/consents`, { ...consent, email: consent.email || undefined }), 'Consentimiento registrado')}>Registrar</button></div>
          </div>
        )}
      </div>
    </div>
  );
}

function DocLine({ d, open, onToggle, can, run, ask, onNewVersion }: {
  d: DocRow; open: boolean; onToggle: () => void; can: (p: string) => boolean;
  run: (fn: () => Promise<unknown>, ok: string) => Promise<void>; ask: (q: string) => string | null; onNewVersion: () => void;
}) {
  const lastDelivery = d.deliveries[0];
  const lastSignature = d.signatureRequests.find((r) => r.isSimulation === d.isSimulation);
  const live = d.status !== 'ANULADO';
  return (<>
    <tr className={d.isSimulation ? 'row-muted' : undefined}>
      <td>{d.number}{d.isSimulation && <div className="badge badge-warning">SIMULACIÓN</div>}</td>
      <td>{d.category.name}{d.processType === 'CORRECTION' && d.correctionNumber ? ` (N.º ${d.correctionNumber})` : ''}</td>
      <td>{d.title}</td>
      <td>{d.legalEntity.name}</td>
      <td>{label(d.effectiveStatus)}{d.isOfficial && <div className="hint">Oficial</div>}</td>
      <td>v{d.currentVersionNumber}</td>
      <td>{lastDelivery ? label(lastDelivery.status) : d.category.deliveryRequired ? 'Sin emitir' : '—'}</td>
      <td>{lastSignature ? `${label(lastSignature.status)}${lastSignature.signatureOptional ? ' (opcional)' : ''}` : d.category.signaturePolicy === 'NO_REQUIERE' ? '—' : 'Sin solicitud'}</td>
      <td style={{ whiteSpace: 'nowrap' }}>
        <button className="btn btn-sm" onClick={onToggle}>{open ? 'Cerrar' : 'Detalle'}</button>{' '}
        {can('documents.download') && <button className="btn btn-sm" onClick={() => void downloadFile(`/document-management/documents/${d.id}/download`, `${d.number}.pdf`).catch((e) => alert(e.message))}>Descargar</button>}
      </td>
    </tr>
    {open && (
      <tr><td colSpan={9}>
        {d.simulationNotice && <div className="alert alert-warning">{d.simulationNotice}</div>}
        {d.annulReason && <div className="alert alert-error">Anulado: {d.annulReason}</div>}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
          {live && can('documents.manage') && (d.sourceType === 'MANUAL' || d.sourceType === 'PLANTILLA') && <button className="btn btn-sm" onClick={onNewVersion}>Nueva versión</button>}
          {live && d.status === 'BORRADOR' && can('documents.manage') && <button className="btn btn-sm" onClick={() => { const reason = ask('Motivo de la publicación:'); if (reason) void run(() => api.patch(`/document-management/documents/${d.id}`, { reason, status: 'VIGENTE' }), 'Documento vigente'); }}>Publicar</button>}
          {live && can('documents.delivery') && !d.isSimulation && !d.deliveries.some((x) => x.status !== 'ANULADO') && <button className="btn btn-sm" onClick={() => void run(() => api.post(`/document-management/documents/${d.id}/deliveries`, {}), 'Documento emitido')}>Emitir</button>}
          {live && can('signature.request') && d.category.signaturePolicy !== 'NO_REQUIERE' && <button className="btn btn-sm" onClick={() => void run(() => api.post('/electronic-signature/requests', { documentId: d.id }), 'Solicitud de firma creada')}>Solicitar firma</button>}
          {!d.isSimulation && can('documents.simulate') && <button className="btn btn-sm" onClick={() => void run(() => api.post(`/document-management/documents/${d.id}/simulation-copy`, {}), 'Copia de simulación creada (sin validez)')}>Copia de simulación</button>}
          {can('documents.view') && <button className="btn btn-sm" onClick={() => void run(async () => { const r = await api.get<{ ok: boolean }>(`/document-management/documents/${d.id}/integrity`); if (!r.ok) throw new ApiError(409, 'Integridad comprometida: algún archivo no coincide con su SHA-256'); }, 'Integridad verificada: todas las versiones coinciden con su SHA-256')}>Verificar integridad</button>}
          {live && can('documents.annul') && <button className="btn btn-sm btn-danger" onClick={() => { const reason = ask('Motivo de la anulación (mínimo 10 caracteres; no se elimina):'); if (reason) void run(() => api.post(`/document-management/documents/${d.id}/annul`, { reason }), 'Documento anulado'); }}>Anular</button>}
        </div>
        <strong>Versiones</strong>
        <table className="table"><thead><tr><th>Versión</th><th>Origen</th><th>Archivo</th><th>SHA-256</th><th>Registrada</th><th>Motivo</th><th /></tr></thead>
          <tbody>{d.versions.map((v) => (
            <tr key={v.id}><td>v{v.versionNumber}</td><td>{v.origin}{v.isDocumentVersion === false && <><br /><span className="badge open" title={v.notice ?? ''}>Comprobante simulado · no es el documento</span></>}</td><td>{v.originalName}</td><td title={v.sha256}><code>{shortHash(v.sha256)}</code></td><td>{fmtDateTime(v.createdAt)} {v.createdBy ?? ''}</td><td>{v.changeReason ?? '—'}</td>
              <td>{can('documents.download') && <button className="btn btn-sm" onClick={() => void downloadFile(`/document-management/documents/${d.id}/download?version=${v.versionNumber}`, v.originalName).catch((e) => alert(e.message))}>Descargar</button>}</td></tr>
          ))}</tbody></table>
        {d.deliveries.length > 0 && (<>
          <strong>Entregas</strong>
          <table className="table"><thead><tr><th>Estado</th><th>Canal</th><th>Emitido</th><th>Entregado</th><th>Recibido</th><th /></tr></thead>
            <tbody>{d.deliveries.map((x) => (
              <tr key={x.id}><td>{label(x.status)}</td><td>{x.channel ?? '—'}</td><td>{fmtDateTime(x.issuedAt)}</td><td>{fmtDateTime(x.deliveredAt)}</td><td>{fmtDateTime(x.receivedAt)}</td>
                <td>{!x.isSimulation && can('documents.delivery') && (<>
                  {x.status === 'EMITIDO' && <button className="btn btn-sm" onClick={() => { const channel = window.prompt('Canal (ELECTRONICO, PRESENCIAL, CORREO_POSTAL, OTRO):', 'PRESENCIAL'); if (channel) void run(() => api.post(`/document-management/deliveries/${x.id}/deliver`, { channel: channel.toUpperCase() }), 'Entrega registrada'); }}>Entregar</button>}{' '}
                  {(x.status === 'EMITIDO' || x.status === 'ENTREGADO') && <button className="btn btn-sm" onClick={() => { const evidence = ask('Evidencia de la recepción (acuse, folio, correo):'); if (evidence) void run(() => api.post(`/document-management/deliveries/${x.id}/receive`, { evidence }), 'Recepción registrada'); }}>Registrar recepción</button>}
                </>)}</td></tr>
            ))}</tbody></table>
        </>)}
      </td></tr>
    )}
  </>);
}
