import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { formatInstant } from '../lib/datetime';

/**
 * DOC-01 — Verificación pública de documentos de GPR (destino del código QR). Muestra solo antecedentes no
 * confidenciales. La comparación del archivo se hace con su huella SHA-256 calculada EN EL NAVEGADOR: el PDF no se envía.
 */
type Result = {
  code: string; documentTypeLabel: string; issuer: { legalName: string | null; rut: string | null; timeZone: string }; subject: { code: string | null; label: string }; version: number | null;
  registeredAt: string | null; versionStatus: string; versionStatusLabel: string; approval: { status: string; label: string; approvedAt: string | null };
  signature: { status: string; label: string; simulated: boolean; legend: string | null; completedAt: string | null };
  contentIntegrity: { intact: boolean; label: string }; file: { checked: boolean; matched?: boolean; issuedAt?: string | null; label?: string }; notice: string;
};
const API = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://localhost:3000/api';
const sha256Hex = async (buf: ArrayBuffer) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');

export function DocumentVerificationPage() {
  const params = useParams();
  const [code, setCode] = useState(params.code ?? '');
  const [r, setR] = useState<Result | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const check = useCallback(async (c: string, fileSha?: string) => {
    if (!c.trim()) return;
    setBusy(true); setError('');
    try {
      const res = await fetch(`${API}/public/verification/${encodeURIComponent(c.trim())}${fileSha ? `?file=${fileSha}` : ''}`);
      const body = await res.json().catch(() => null);
      if (!res.ok) { setR(null); setError(body?.message ?? 'No se pudo verificar el código'); } else setR(body);
    } catch { setError('No se pudo conectar con GPR'); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { if (params.code) void check(params.code); }, [params.code, check]);
  const onFile = async (f: File | undefined) => { if (f) await check(code, await sha256Hex(await f.arrayBuffer())); };
  const tz = r?.issuer.timeZone;
  const ok = r && r.contentIntegrity.intact && r.versionStatus !== 'ANULADA';
  return (
    <div className="login-page" style={{ alignItems: 'flex-start', paddingTop: '3rem' }}>
      <div className="card" style={{ maxWidth: 720, width: '100%', margin: '0 auto' }}>
        <h2>Verificación de documentos GPR</h2>
        <form onSubmit={(e) => { e.preventDefault(); void check(code); }} className="row-actions" style={{ gap: '0.5rem', alignItems: 'flex-end' }}>
          <label style={{ flex: 1 }}>Código de verificación<input value={code} onChange={(e) => setCode(e.target.value)} placeholder="XXXX-XXXX-XXXX-XXXX" maxLength={24} autoComplete="off" /></label>
          <button className="btn btn-primary" disabled={busy}>Verificar</button>
        </form>
        {error && <div className="alert alert-error" style={{ marginTop: '0.75rem' }}>{error}</div>}
        {r && (
          <>
            <div className={`alert ${ok ? 'alert-success' : 'alert-error'}`} style={{ marginTop: '0.75rem' }}>{r.contentIntegrity.label}</div>
            <dl className="compact">
              <div><dt>Documento</dt><dd>{r.documentTypeLabel}</dd></div>
              <div><dt>Empresa emisora</dt><dd>{r.issuer.legalName ?? '—'}{r.issuer.rut ? ` · RUT ${r.issuer.rut}` : ''}</dd></div>
              <div><dt>Objeto</dt><dd>{r.subject.label}</dd></div>
              <div><dt>Versión</dt><dd>{r.version ?? '—'}</dd></div>
              <div><dt>Registro de la versión</dt><dd>{r.registeredAt ? formatInstant(r.registeredAt, tz) : '—'}</dd></div>
              <div><dt>Vigencia</dt><dd>{r.versionStatusLabel}</dd></div>
              <div><dt>Aprobación</dt><dd>{r.approval.label}{r.approval.approvedAt ? ` · ${formatInstant(r.approval.approvedAt, tz)}` : ''}</dd></div>
              <div><dt>Firma</dt><dd>{r.signature.label}</dd></div>
            </dl>
            {r.signature.simulated && <div className="alert alert-error">{r.signature.legend}</div>}
            <label style={{ display: 'block', marginTop: '0.75rem' }}>Comprobar un archivo PDF (se calcula su huella en este navegador; el archivo no se envía)
              <input type="file" accept="application/pdf" onChange={(e) => void onFile(e.target.files?.[0])} /></label>
            {r.file.checked && <div className={`alert ${r.file.matched ? 'alert-success' : 'alert-error'}`}>{r.file.label}{r.file.issuedAt ? ` (emitido el ${formatInstant(r.file.issuedAt, tz)})` : ''}</div>}
            <p className="hint">{r.notice}</p>
          </>
        )}
        <p className="hint"><Link to="/login">Ingresar a GPR</Link></p>
      </div>
    </div>
  );
}
