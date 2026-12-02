import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api/client';
import { postForm } from '../lib/documentFiles';
import { forgetCompanyLogo, loadCompanyLogo, LOGO_ACCEPT, logoFileError, type LogoImage } from '../lib/companyLogo';
import { Modal } from './Modal';

/**
 * LOGO-01 — «Logotipo corporativo» de una empresa: visualizar, cargar, reemplazar y eliminar (estas tres últimas, solo
 * quien puede modificar la empresa), con el historial de cambios de la bitácora (usuario, fecha y acción).
 */
type Meta = { mimeType: string; sizeBytes: number; width: number; height: number; sha256: string; originalName: string | null; uploadedBy: string; uploadedAt: string } | null;
type Hist = { id: string; action: string; performedBy: string; performedAt: string; after: Record<string, unknown> | null; before: Record<string, unknown> | null };
const ACTION: Record<string, string> = { LOGO_CARGA: 'Carga', LOGO_REEMPLAZO: 'Reemplazo', LOGO_ELIMINACION: 'Eliminación', LOGO_MIGRACION: 'Migración desde archivo estático' };
const KB = (n: number) => `${(n / 1024).toLocaleString('es-CL', { maximumFractionDigits: 1 })} KB`;
const dt = (v: string) => new Date(v).toLocaleString('es-CL');

export function CompanyLogoModal({ company, canWrite, onClose }: { company: { id: string; code: string; name: string }; canWrite: boolean; onClose: () => void }) {
  const [meta, setMeta] = useState<Meta>(null);
  const [img, setImg] = useState<LogoImage | null>(null);
  const [hist, setHist] = useState<Hist[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement | null>(null);
  const load = async () => {
    forgetCompanyLogo(company.id);
    const [m, h] = await Promise.all([api.get<Meta>(`/legal-entities/${company.id}/logo/meta`).catch(() => null), api.get<Hist[]>(`/legal-entities/${company.id}/logo/history`).catch(() => [])]);
    setMeta(m); setHist(h); setImg(m ? await loadCompanyLogo(company.id) : null);
  };
  useEffect(() => { void load(); }, [company.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const choose = () => input.current?.click();
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    const err = logoFileError(f);
    if (err) { setMsg({ ok: false, text: err }); return; }
    if (meta && !window.confirm(`¿Reemplazar el logotipo corporativo de ${company.name}? El anterior queda registrado en la bitácora.`)) return;
    setBusy(true); setMsg(null);
    try { const fd = new FormData(); fd.append('file', f); await postForm(`/legal-entities/${company.id}/logo`, fd); await load(); setMsg({ ok: true, text: meta ? 'Logotipo reemplazado' : 'Logotipo cargado' }); }
    catch (e) { setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'No se pudo cargar el logotipo' }); }
    finally { setBusy(false); if (input.current) input.current.value = ''; }
  };
  const remove = async () => {
    if (!window.confirm(`¿Eliminar el logotipo corporativo de ${company.name}? Los documentos mostrarán solo la identificación de la empresa.`)) return;
    setBusy(true); setMsg(null);
    try { await api.delete(`/legal-entities/${company.id}/logo`); await load(); setMsg({ ok: true, text: 'Logotipo eliminado' }); }
    catch (e) { setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'No se pudo eliminar el logotipo' }); }
    finally { setBusy(false); }
  };
  return (
    <Modal title="Logotipo corporativo" subtitle={`${company.code} · ${company.name}`} onClose={onClose}>
      <p className="hint">Se incorpora automáticamente en los documentos PDF de esta empresa (fichas, contratos, anexos, liquidaciones, certificados e informes) con sus proporciones originales. Formatos PNG, JPG, JPEG o WEBP de hasta 2 MB; se valida el contenido real del archivo y se conserva intacto.</p>
      <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', flexWrap: 'wrap', margin: '0.5rem 0' }}>
        <div style={{ width: 220, height: 140, border: '1px solid var(--border)', borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#fff' }}>
          {img ? <img src={img.original} alt={`Logotipo de ${company.name}`} style={{ maxWidth: 200, maxHeight: 120, width: 'auto', height: 'auto', objectFit: 'contain' }} /> : <small className="hint">{meta === null ? 'Sin logotipo registrado' : 'Cargando…'}</small>}
        </div>
        <div>
          {meta ? (
            <dl className="compact" style={{ margin: 0 }}>
              <div><dt>Archivo</dt><dd>{meta.originalName ?? '—'}</dd></div>
              <div><dt>Formato</dt><dd>{meta.mimeType.replace('image/', '').toUpperCase()} · {meta.width} × {meta.height} px · {KB(meta.sizeBytes)}</dd></div>
              <div><dt>Registrado por</dt><dd>{meta.uploadedBy} · {dt(meta.uploadedAt)}</dd></div>
              <div><dt>SHA-256</dt><dd><code style={{ fontSize: '0.8125rem' }}>{meta.sha256.slice(0, 16)}…</code></dd></div>
            </dl>
          ) : <p className="hint" style={{ margin: 0 }}>Sin logotipo, los documentos muestran solo la identificación corporativa.</p>}
        </div>
      </div>
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      {canWrite && (
        <div className="row-actions" style={{ gap: '0.5rem' }}>
          <input ref={input} type="file" accept={LOGO_ACCEPT} style={{ display: 'none' }} onChange={(e) => void onFile(e.target.files?.[0])} />
          <button type="button" className="btn btn-primary" disabled={busy} onClick={choose}>{meta ? 'Reemplazar logotipo' : 'Cargar logotipo'}</button>
          {meta && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void remove()}>Eliminar logotipo</button>}
        </div>
      )}
      <h4>Historial</h4>
      <table className="table">
        <thead><tr><th>Fecha</th><th>Acción</th><th>Usuario</th><th>Archivo</th></tr></thead>
        <tbody>
          {hist.map((h) => <tr key={h.id}><td>{dt(h.performedAt)}</td><td>{ACTION[h.action] ?? h.action}</td><td>{h.performedBy}</td><td>{String((h.after ?? h.before)?.originalName ?? '—')}</td></tr>)}
          {!hist.length && <tr><td colSpan={4} className="empty">Sin cambios registrados</td></tr>}
        </tbody>
      </table>
    </Modal>
  );
}
