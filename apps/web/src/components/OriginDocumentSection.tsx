import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { postForm } from '../lib/documentFiles';
import { todayCivil } from '../lib/datetime';

/**
 * DOC-02 — «Documento de origen y autorización». El operador debe contar con el documento autorizado ANTES de registrar:
 * lo incorpora (archivo firmado + antecedentes) y lo vincula a la versión que registra. GPR no admite el registro, el
 * envío a revisión ni la aprobación sin este respaldo. Un documento escaneado no es una firma electrónica verificable.
 */
export type OriginDoc = { id: string; numero: string; movimiento: string; tipoDocumento: string; typeLabel: string; numeroDocumento: string; fechaEmision: string; fechaAutorizacion: string; fechaEfectiva: string;
  autoridadNombre: string; autoridadCargo: string; modalidadFirmaOrigen: string; signatureLabel: string; verificationLabel: string; estado: string; positionId: string | null; sha256: string; contenidoSuficiente: boolean;
  complementarios: unknown[]; links: Array<{ version: number | null; approvalStatus: string | null; tipo: string }> };
export const MOVEMENT_LABEL: Record<string, string> = { CREACION: 'Creación', MODIFICACION: 'Modificación', SUPRESION: 'Supresión', REGULARIZACION: 'Regularización documental' };
const TYPES: Array<[string, string]> = [['FDSPO', 'Formulario FDSPO'], ['RESOLUCION', 'Resolución'], ['DECRETO', 'Decreto'], ['ACUERDO_DIRECTORIO', 'Acuerdo de directorio'], ['ACTA', 'Acta'], ['OTRO', 'Otro documento autorizado']];
const MODES: Array<[string, string]> = [['MANUSCRITA_DIGITALIZADA', 'Firma manuscrita (documento digitalizado)'], ['ELECTRONICA_SIMPLE', 'Firma electrónica simple'], ['ELECTRONICA_AVANZADA', 'Firma electrónica avanzada (archivo original firmado)']];
const msgOf = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
const d10 = (v: string) => v?.slice(0, 10) ?? '';

export function OriginDocumentSection({ legalEntityId, positionId, movement, value, onChange, effectiveHint, referenceVersion }: {
  legalEntityId: string; positionId: string | null; movement: string; value: string; onChange: (id: string, doc: OriginDoc | null) => void; effectiveHint?: string; referenceVersion?: number | null;
}) {
  const [docs, setDocs] = useState<OriginDoc[]>([]);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const blank = () => ({ tipoDocumento: 'RESOLUCION', numeroDocumento: '', fechaEmision: '', fechaAutorizacion: '', fechaEfectiva: effectiveHint ?? '', autoridadNombre: '', autoridadCargo: '', autoridadRun: '', modalidadFirmaOrigen: 'MANUSCRITA_DIGITALIZADA', contenidoSuficiente: true, observaciones: '' });
  const [m, setM] = useState(blank);
  const [principal, setPrincipal] = useState<File | null>(null);
  const [comps, setComps] = useState<File[]>([]);
  const load = useCallback(async () => {
    if (!legalEntityId) return;
    const q = new URLSearchParams({ legalEntityId, available: 'true', ...(positionId ? { positionId } : {}) });
    try {
      const r = await api.get<OriginDoc[]>(`/position-documents/origin-documents?${q.toString()}`);
      // Disponibles: mismo movimiento; para creación, aún sin posición. El servidor vuelve a validar el uso.
      setDocs(r.filter((d) => d.movimiento === movement && (movement === 'CREACION' ? !d.positionId : d.positionId === positionId)));
    } catch (e) { setErr(msgOf(e, 'No se pudieron cargar los documentos de origen')); }
  }, [legalEntityId, positionId, movement]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (value && docs.length && !docs.some((d) => d.id === value)) onChange('', null); }, [docs]); // eslint-disable-line react-hooks/exhaustive-deps
  const sel = docs.find((d) => d.id === value) ?? null;
  const upload = async () => {
    setErr(null);
    if (!principal) { setErr('Adjunte el documento principal firmado'); return; }
    if (!m.contenidoSuficiente && !comps.length) { setErr('Si el documento no contiene todos los antecedentes, adjunte la documentación complementaria autorizada'); return; }
    const fd = new FormData();
    fd.append('movimiento', movement); fd.append('legalEntityId', legalEntityId); if (positionId) fd.append('positionId', positionId);
    if (referenceVersion) fd.append('referenciaVersion', String(referenceVersion));
    for (const [k, v] of Object.entries(m)) fd.append(k, String(v));
    fd.append('principal', principal); for (const c of comps) fd.append('complementarios', c);
    setBusy(true);
    try { const r = await postForm<OriginDoc>('/position-documents/origin-documents', fd); setAdding(false); setM(blank()); setPrincipal(null); setComps([]); await load(); onChange(r.id, r); }
    catch (e) { setErr(msgOf(e, 'No se pudo registrar el documento de origen')); }
    finally { setBusy(false); }
  };
  const S = (k: keyof ReturnType<typeof blank>) => (e: { target: { value: string } }) => setM((x) => ({ ...x, [k]: e.target.value }));
  return (
    <section className="card doc-panel" style={{ margin: '0.75rem 0', borderLeft: '4px solid var(--color-primary, #1f5fbf)' }}>
      <h4 style={{ marginTop: 0 }}>Documento de origen y autorización *</h4>
      <p className="hint" style={{ marginTop: 0 }}>Movimiento: <b>{MOVEMENT_LABEL[movement] ?? movement}</b>. La autoridad define y autoriza; el operador registra fielmente lo autorizado. La versión se registra con la fecha efectiva autorizada en el documento.</p>
      {err && <div className="alert alert-error">{err}</div>}
      <label>Documento habilitante vinculado
        <select value={value} onChange={(e) => onChange(e.target.value, docs.find((d) => d.id === e.target.value) ?? null)}>
          <option value="">— Seleccione un documento registrado —</option>
          {docs.map((d) => <option key={d.id} value={d.id}>{`${d.numero} · ${d.typeLabel} N° ${d.numeroDocumento} · autorizado ${d10(d.fechaAutorizacion)} · efectiva ${d10(d.fechaEfectiva)} · ${d.autoridadNombre}`}{d.links.length ? ' · corrección de registro' : ''}</option>)}
        </select>
      </label>
      {sel && <p className="hint">Autoridad: {sel.autoridadNombre} ({sel.autoridadCargo}) · {sel.signatureLabel} · {sel.verificationLabel} · fecha efectiva autorizada <b>{d10(sel.fechaEfectiva)}</b> · SHA-256 {sel.sha256.slice(0, 16)}…{sel.complementarios.length ? ` · ${sel.complementarios.length} complementario(s)` : ''}</p>}
      {!docs.length && !adding && <p className="hint">No hay documentos de origen disponibles para este movimiento: incorpore el documento autorizado.</p>}
      {!adding ? <button type="button" className="btn" onClick={() => setAdding(true)}>Incorporar documento de origen</button> : (
        <div className="form-grid" style={{ marginTop: '0.5rem' }}>
          <label>Tipo de documento *<select value={m.tipoDocumento} onChange={S('tipoDocumento')}>{TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label>Número del documento *<input maxLength={80} value={m.numeroDocumento} onChange={S('numeroDocumento')} /></label>
          <label>Fecha de emisión *<input type="date" value={m.fechaEmision} onChange={S('fechaEmision')} /></label>
          <label>Fecha de autorización *<input type="date" max={todayCivil()} value={m.fechaAutorizacion} onChange={S('fechaAutorizacion')} /></label>
          <label>Fecha efectiva autorizada *<input type="date" value={m.fechaEfectiva} onChange={S('fechaEfectiva')} /></label>
          <label>Autoridad competente (nombre) *<input maxLength={200} value={m.autoridadNombre} onChange={S('autoridadNombre')} /></label>
          <label>Cargo de la autoridad *<input maxLength={200} value={m.autoridadCargo} onChange={S('autoridadCargo')} /></label>
          <label>RUN de la autoridad<input maxLength={12} value={m.autoridadRun} onChange={S('autoridadRun')} /></label>
          <label>Modalidad de firma del documento *<select value={m.modalidadFirmaOrigen} onChange={S('modalidadFirmaOrigen')}>{MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label style={{ gridColumn: '1 / -1' }}><span><input type="checkbox" checked={m.contenidoSuficiente} onChange={(e) => setM((x) => ({ ...x, contenidoSuficiente: e.target.checked }))} /> El documento contiene todos los antecedentes requeridos (si no, adjunte complementarios autorizados, p. ej. el FDSPO)</span></label>
          <label>Documento principal firmado (PDF o imagen) *<input type="file" accept="application/pdf,image/png,image/jpeg" onChange={(e) => setPrincipal(e.target.files?.[0] ?? null)} /></label>
          <label>Documentos complementarios<input type="file" multiple accept="application/pdf,image/png,image/jpeg" onChange={(e) => setComps([...(e.target.files ?? [])])} /></label>
          <label style={{ gridColumn: '1 / -1' }}>Observaciones<input maxLength={2000} value={m.observaciones} onChange={S('observaciones')} /></label>
          <p className="hint" style={{ gridColumn: '1 / -1', margin: 0 }}>Un documento firmado a mano y escaneado se conserva como tal: no es una firma electrónica verificable. Los documentos firmados electrónicamente se conservan sin alteración. El documento registrado no se modifica ni se sustituye.</p>
          <div className="row-actions" style={{ gridColumn: '1 / -1' }}>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void upload()}>{busy ? 'Registrando…' : 'Registrar y vincular'}</button>
            <button type="button" className="btn" onClick={() => setAdding(false)}>Cancelar</button>
          </div>
        </div>
      )}
    </section>
  );
}
