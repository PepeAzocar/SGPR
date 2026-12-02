import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { formatInstant } from '../lib/datetime';
import { approveAndSignPosition, downloadPositionPdf, identityText, registerOfficialPositionPdf, type ActorIdentity, type FichaDocument, type PositionDetail } from '../lib/positionPdf';
import { OriginDocumentSection } from './OriginDocumentSection';

/** DOC-02: declaraciones de responsabilidad (el servidor registra el texto exacto, el usuario, la versión y la hora). */
export const DECL = {
  OPERADOR: 'Declaro que la información registrada en GPR corresponde fielmente al documento de origen autorizado, sin haber incorporado ni alterado definiciones organizacionales por iniciativa propia.',
  REVISOR: 'Declaro haber verificado la concordancia entre la información registrada en GPR y el documento de origen autorizado.',
  APROBADOR: 'Certifico que la información registrada en esta versión corresponde a las definiciones previamente autorizadas por la autoridad competente y que se ha cumplido el procedimiento de control establecido.',
};

/**
 * DOC-01 — Aprobación de versiones de la posición y su ficha oficial. El estado de aprobación es independiente del
 * estado administrativo, la vigencia, el presupuesto, la ocupación y la firma. Revisar y aprobar exigen permisos
 * explícitos (positions.review / positions.approve) y otra persona distinta de quien registró la versión.
 */
type Ver = { id: string; version: number; changeType: string; performedBy: string | null; performedAt: string; performedByIdentity: ActorIdentity; approvalStatus: string; approvalLabel: string; rejectionReason: string | null;
  events: Array<{ action: string; note: string | null; actor: string; actorIdentity: ActorIdentity; occurredAt: string; toStatus: string }> };
type Approval = { latestVersion: number | null; officialVersion: number | null; versions: Ver[] };
const ACTION_LABEL: Record<string, string> = { ENVIAR_REVISION: 'Enviada a revisión', REVISAR: 'Revisada', APROBAR: 'Aprobada y firmada', RECHAZAR: 'Rechazada', FIRMA_PARCIAL: 'Firma de aprobación registrada' };
const msgOf = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);

export function PositionApprovalPanel({ position, tz }: { position: PositionDetail; tz?: string }) {
  const { user } = useAuth();
  const perms = new Set(user?.permissions ?? []);
  const isAdmin = user?.role === 'ADMIN';
  const [a, setA] = useState<Approval | null>(null);
  const [d, setD] = useState<FichaDocument | null>(null);
  const [note, setNote] = useState('');
  const [signer, setSigner] = useState('');
  const [declared, setDeclared] = useState(false);
  const [kind, setKind] = useState('');
  const [totp, setTotp] = useState('');
  const [linkId, setLinkId] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = useCallback(async () => {
    try { setA(await api.get<Approval>(`/positions/${position.id}/approval`)); setD(await api.get<FichaDocument>(`/positions/${position.id}/document`)); }
    catch (e) { setMsg({ ok: false, text: msgOf(e, 'No se pudo cargar la aprobación') }); }
  }, [position.id]);
  useEffect(() => { void load(); }, [load]);
  const latest = a?.versions[0];
  const act = async (action: string) => {
    if (!latest) return;
    if (action === 'RECHAZAR' && !note.trim()) { setMsg({ ok: false, text: 'El rechazo exige una observación' }); return; }
    if (action === 'RECHAZAR' && !kind) { setMsg({ ok: false, text: 'Indique si se trata de un error de registro o de definición organizacional' }); return; }
    if (action !== 'RECHAZAR' && !declared) { setMsg({ ok: false, text: 'Debe aceptar expresamente la declaración de responsabilidad' }); return; }
    setBusy(true); setMsg(null);
    try { setA(await api.post<Approval>(`/positions/${position.id}/versions/${latest.version}/transition`, { action, note: note.trim() || undefined, ...(action === 'RECHAZAR' ? { rejectionKind: kind } : { declaration: true }) })); setNote(''); setDeclared(false); setKind(''); setMsg({ ok: true, text: `Versión ${latest.version}: ${ACTION_LABEL[action]}` }); await load(); }
    catch (e) { setMsg({ ok: false, text: msgOf(e, 'No se pudo registrar la acción') }); }
    finally { setBusy(false); }
  };
  const approveSign = async () => {
    if (!latest) return;
    if (!declared) { setMsg({ ok: false, text: 'Debe aceptar expresamente la certificación del aprobador' }); return; }
    if (!/^\d{6}$/.test(totp.trim())) { setMsg({ ok: false, text: 'Ingrese el código de 6 dígitos de su aplicación autenticadora' }); return; }
    setBusy(true); setMsg(null);
    try {
      const r = await approveAndSignPosition(position, latest.version, totp);
      setTotp(''); setDeclared(false);
      setMsg({ ok: true, text: r.final ? `Versión ${latest.version} aprobada y firmada; la ficha oficial quedó conservada en Gestión Documental` : 'Firma registrada; faltan firmas de aprobación según la política de la empresa' }); await load();
    } catch (e) { setMsg({ ok: false, text: `${msgOf(e, 'No se pudo firmar')} — la versión permanece pendiente de aprobación` }); }
    finally { setBusy(false); }
  };
  const linkOrigin = async () => {
    if (!latest || !linkId) return;
    setBusy(true); setMsg(null);
    try { await api.post(`/positions/${position.id}/versions/${latest.version}/origin`, { originDocumentId: linkId }); setLinkId(''); setMsg({ ok: true, text: `Documento de origen vinculado a la versión ${latest.version}` }); await load(); }
    catch (e) { setMsg({ ok: false, text: msgOf(e, 'No se pudo vincular el documento') }); }
    finally { setBusy(false); }
  };
  const officialDownload = async () => {
    setBusy(true);
    try { await downloadPositionPdf(position); } catch (e) { setMsg({ ok: false, text: msgOf(e, 'No se pudo descargar la ficha') }); } finally { setBusy(false); }
  };
  const official = async () => {
    setBusy(true); setMsg(null);
    try { const r = await registerOfficialPositionPdf(position) as { existing: boolean; document: { number: string }; message?: string }; setMsg({ ok: true, text: r.existing ? r.message ?? 'Ya registrada' : `Ficha oficial registrada en Gestión Documental (${r.document.number})` }); await load(); }
    catch (e) { setMsg({ ok: false, text: msgOf(e, 'No se pudo registrar la ficha oficial') }); }
    finally { setBusy(false); }
  };
  const sign = async () => {
    if (!d?.officialDocument) return;
    setBusy(true); setMsg(null);
    try {
      const r = await api.post<{ number: string }>('/electronic-signature/requests', { documentId: d.officialDocument.id, ...(signer.trim() ? { participants: [{ role: 'REPRESENTANTE_LEGAL', fullName: signer.trim() }] } : {}) });
      setMsg({ ok: true, text: `Solicitud de firma ${r.number} creada; continúa su trámite en Firma Electrónica` }); await load();
    } catch (e) { setMsg({ ok: false, text: msgOf(e, 'No se pudo solicitar la firma') }); }
    finally { setBusy(false); }
  };
  if (!a) return msg ? <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div> : null;
  const can = { submit: isAdmin || perms.has('people.manage'), review: perms.has('positions.review'), approve: perms.has('positions.approve') };
  const st = latest?.approvalStatus;
  const tone = (s?: string) => (s === 'APROBADA' ? 'ok' : s === 'RECHAZADA' ? 'danger' : s === 'PENDIENTE_REVISION' || s === 'PENDIENTE_APROBACION' ? 'warn' : 'neutral');
  const sigTone = (s?: string) => (s === 'FIRMADO' || s === 'FIRMADO_FES' ? 'ok' : s === 'FIRMA_SIMULADA' || s === 'EN_PROCESO' ? 'warn' : 'neutral');
  const actions = latest ? [
    (st === 'BORRADOR' || st === 'NO_SOMETIDA') && can.submit && d?.origin && <div key="send" style={{ width: '100%' }}>
      <label style={{ marginBottom: 4 }}><span><input type="checkbox" checked={declared} onChange={(e) => setDeclared(e.target.checked)} /> «{DECL.OPERADOR}»</span></label>
      <button className="btn btn-primary" disabled={busy || !declared} onClick={() => void act('ENVIAR_REVISION')}>Declarar concordancia y enviar versión {latest.version} a revisión</button></div>,
    st === 'PENDIENTE_REVISION' && can.review && <div key="rev" style={{ width: '100%' }}>
      <label style={{ marginBottom: 4 }}><span><input type="checkbox" checked={declared} onChange={(e) => setDeclared(e.target.checked)} /> «{DECL.REVISOR}»</span></label>
      <button className="btn btn-primary" disabled={busy || !declared} onClick={() => void act('REVISAR')}>Aceptar: verificada contra el documento de origen</button></div>,
    st === 'PENDIENTE_APROBACION' && can.approve && <div key="apr" style={{ width: '100%' }}>
      <label style={{ marginBottom: 4 }}><span><input type="checkbox" checked={declared} onChange={(e) => setDeclared(e.target.checked)} /> «{DECL.APROBADOR}»</span></label>
      <div className="row-actions"><label style={{ marginBottom: 0, maxWidth: 220 }}>Código TOTP (6 dígitos)<input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={totp} onChange={(e) => setTotp(e.target.value.replace(/\D/g, ''))} /></label>
      <button className="btn btn-primary" disabled={busy || !declared || totp.length !== 6} onClick={() => void approveSign()}>Aprobar y firmar versión {latest.version}</button></div>
      <small>Firma electrónica simple interna con autenticación reforzada (TOTP); no es firma electrónica avanzada. No sustituye la firma de origen.</small></div>,
    st === 'APROBADA' && d && !d.officialDocument && d.renderable && (isAdmin || perms.has('documents.manage')) && <button key="off" className="btn btn-primary" disabled={busy} onClick={() => void official()}>Registrar ficha oficial en Gestión Documental</button>,
    d?.approval.approved && d.officialDocument && <button key="dl" className="btn" disabled={busy} onClick={() => void officialDownload()}>Descargar ficha oficial conservada</button>,
  ].filter(Boolean) : [];
  const canReject = (st === 'PENDIENTE_REVISION' && can.review) || (st === 'PENDIENTE_APROBACION' && can.approve);
  const canSign = !!d?.officialDocument && d.signature.status === 'SIN_FIRMA' && (isAdmin || perms.has('signature.request'));
  return (
    <section className="card doc-panel" style={{ marginTop: '1rem' }}>
      <h3>Aprobación y documento oficial</h3>
      <p className="doc-intro">Una versión nueva en trámite no reemplaza a la versión aprobada hasta ser aprobada. Generar la ficha PDF no crea versiones.</p>
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      <div className="doc-facts">
        <div className="doc-fact">
          <span className="doc-fact-label">Estado de aprobación · versión {latest?.version ?? '—'}</span>
          <span className={`status-badge ${tone(st)}`}>{latest?.approvalLabel ?? '—'}</span>
          <span className="doc-fact-note">Versión oficial vigente: {a.officialVersion ? `versión ${a.officialVersion} (aprobada)` : 'ninguna versión aprobada'}</span>
        </div>
        <div className="doc-fact">
          <span className="doc-fact-label">Código de verificación documental</span>
          {d ? <>
            <span className="doc-code">{d.verification.code}</span>
            <div style={{ marginTop: '0.5rem' }}><a className="btn" href={d.verification.path} target="_blank" rel="noreferrer">Abrir el verificador documental</a></div>
          </> : <span className="doc-fact-value">—</span>}
        </div>
        <div className="doc-fact">
          <span className="doc-fact-label">Firma electrónica</span>
          <span className={`status-badge ${sigTone(d?.signature.status)}`}>{d ? (d.signature.status === 'SIN_FIRMA' ? 'Sin firma' : d.signature.status === 'FIRMA_SIMULADA' ? 'Firma simulada' : d.signature.status === 'FIRMADO' ? 'Firmado' : d.signature.status === 'FIRMADO_FES' ? 'Firmado (FES con TOTP)' : 'Firma en curso') : '—'}</span>
          {d && d.signature.status !== 'SIN_FIRMA' && <span className="doc-fact-note">{d.signature.label}</span>}
        </div>
        <div className="doc-fact">
          <span className="doc-fact-label">Documento de origen y autorización</span>
          {d?.origin ? <><span className="doc-fact-value">{d.origin.tipoLabel} N° {d.origin.numeroDocumento}</span>
            <span className="doc-fact-note">{d.origin.numero} · {d.origin.autoridad} · autorizado {d.origin.fechaAutorizacion} · efectiva {d.origin.fechaEfectiva}{d.origin.estado !== 'REGISTRADO' ? ` · ${d.origin.estado}` : ''}</span></>
            : <span className={`status-badge ${d?.pendingRegularization ? 'warn' : 'neutral'}`}>{d?.pendingRegularization ? 'Pendiente de regularización documental' : 'Sin documento'}</span>}
        </div>
        <div className="doc-fact">
          <span className="doc-fact-label">Documento oficial asociado</span>
          <span className="doc-fact-value">{d?.officialDocument ? `${d.officialDocument.number} · ${d.officialDocument.status}` : 'Sin documento oficial'}</span>
          <span className="doc-fact-note">{d?.officialDocument ? 'Registrado en Gestión Documental' : st === 'APROBADA' ? 'La versión aprobada aún no se registra' : 'Se registra al aprobarse la versión'}</span>
        </div>
      </div>
      {latest && d && !d.origin && (st === 'BORRADOR' || st === 'NO_SOMETIDA') && can.submit && (<>
        <OriginDocumentSection legalEntityId={String((position as Record<string, unknown>).legalEntityId ?? '')} positionId={position.id}
          movement={st === 'NO_SOMETIDA' ? 'REGULARIZACION' : latest.changeType === 'CREACION' ? 'CREACION' : latest.changeType === 'DESACTIVACION' ? 'SUPRESION' : 'MODIFICACION'}
          value={linkId} onChange={(id) => setLinkId(id)} referenceVersion={latest.version} />
        <button className="btn btn-primary" disabled={busy || !linkId} onClick={() => void linkOrigin()}>{st === 'NO_SOMETIDA' ? 'Regularizar: vincular el documento a la versión ' : 'Vincular el documento a la versión '}{latest.version}</button>
        <p className="hint">La regularización no modifica los antecedentes históricos de la versión: solo incorpora su respaldo documental para que pueda revisarse, aprobarse y firmarse.</p>
      </>)}
      <div className="doc-actions">
        <h4>Acciones disponibles</h4>
        {actions.length || canReject || canSign ? (
          <div className="row-actions">
            {actions}
            {canReject && (<>
              <label style={{ minWidth: 230, marginBottom: 0 }}>Tipo de error (obligatorio para rechazar)<select value={kind} onChange={(e) => setKind(e.target.value)}><option value="">—</option><option value="ERROR_REGISTRO">Error de registro (se corrige con nueva versión y el mismo documento)</option><option value="ERROR_DEFINICION">Error de definición organizacional (exige nuevo documento autorizado)</option></select></label>
              <label style={{ flex: 1, minWidth: 260, marginBottom: 0 }}>Observación (obligatoria para rechazar)<input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></label>
              <button className="btn btn-danger" disabled={busy} onClick={() => void act('RECHAZAR')}>Rechazar</button>
            </>)}
            {canSign && (<>
              <label style={{ minWidth: 280, marginBottom: 0 }}>Firmante (si la empresa no tiene representante legal registrado)<input value={signer} onChange={(e) => setSigner(e.target.value)} maxLength={200} /></label>
              <button className="btn" disabled={busy} onClick={() => void sign()}>Solicitar firma electrónica</button>
            </>)}
          </div>
        ) : <p className="doc-actions-empty">No hay acciones disponibles para su usuario en el estado actual de la versión.</p>}
      </div>
      <h4>Historial de versiones</h4>
      <table className="table">
        <thead><tr><th>Versión</th><th>Registro</th><th>Aprobación</th><th>Trazabilidad</th></tr></thead>
        <tbody>
          {a.versions.map((v) => (
            <tr key={v.id}>
              <td><b>{v.version}</b>{v.version === a.officialVersion ? ' · oficial' : ''}</td>
              <td>{formatInstant(v.performedAt, tz)}<br /><small>{identityText(v.performedByIdentity, v.performedBy)}</small></td>
              <td><span className={`status-badge ${tone(v.approvalStatus)}`}>{v.approvalLabel}</span>{v.rejectionReason ? <><br /><small>Observación: {v.rejectionReason}</small></> : null}</td>
              <td>{v.events.length ? v.events.map((e, i) => <div key={i}><small>{ACTION_LABEL[e.action]} · {formatInstant(e.occurredAt, tz)} · {identityText(e.actorIdentity, e.actor)}{e.note ? ` · «${e.note}»` : ''}</small></div>) : <small>—</small>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
