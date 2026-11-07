import { useState } from 'react';
import type { FormEvent } from 'react';
import { Alert, Badge, Card, PageHead, ReadOnlyNotice, useAsync } from '../components';
import { errorText, fmtDateTime, portalApi, type Certificate, type CertificateType } from '../portalApi';
import { usePortalMode } from '../portalMode';

export function MyCertificatesPage() {
  const types = useAsync(() => portalApi.get<CertificateType[]>('/portal/certificates/types'));
  const list = useAsync(() => portalApi.get<Certificate[]>('/portal/certificates'));
  const [code, setCode] = useState('CERT-01');
  const now = new Date();
  const ym = (d: Date) => d.toISOString().slice(0, 7);
  const [from, setFrom] = useState(ym(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 3, 1))));
  const [to, setTo] = useState(ym(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))));
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const t = types.data?.find((x) => x.code === code);
  const { readOnly } = usePortalMode();
  async function issue(e: FormEvent) {
    e.preventDefault(); setErr(''); setMsg(''); setBusy(true);
    try {
      const c = await portalApi.post<Certificate>('/portal/certificates', { typeCode: code, ...(t?.generator === 'RENTAS' ? { fromPeriod: from, toPeriod: to } : {}) });
      setMsg(`Certificado ${c.number} emitido.`);
      await list.reload();
      await portalApi.download(`/portal/certificates/${c.id}/download`, `${c.number}.pdf`);
    } catch (e2) { setErr(errorText(e2)); } finally { setBusy(false); }
  }
  return (
    <>
      <PageHead title="Mis certificados" subtitle="Certificados generados al instante desde los registros oficiales de tu empleador, con código de verificación." />
      {readOnly ? <ReadOnlyNotice what="emitir y descargar certificados" /> : <Card title="Emitir un certificado">
        <form className="pp-form pp-form-inline" onSubmit={issue}>
          <label>Certificado<select value={code} onChange={(e) => setCode(e.target.value)}>{types.data?.map((x) => <option key={x.code} value={x.code}>{x.name}</option>)}</select></label>
          {t?.generator === 'RENTAS' && <><label>Desde<input type="month" required value={from} onChange={(e) => setFrom(e.target.value)} /></label><label>Hasta<input type="month" required value={to} onChange={(e) => setTo(e.target.value)} /></label></>}
          <button className="pp-btn pp-btn-primary" disabled={busy || !t}>{busy ? 'Generando…' : 'Emitir y descargar'}</button>
        </form>
        {t?.description && <p className="pp-small pp-muted">{t.description}{t.generator === 'RENTAS' ? ' Solo se informan liquidaciones cerradas.' : ''}</p>}
        {msg && <Alert kind="ok">{msg}</Alert>}
        {err && <Alert kind="error">{err}</Alert>}
      </Card>}
      <Card title="Certificados emitidos">
        {!list.data?.length ? <p className="pp-muted">Aún no has emitido certificados.</p> : (
          <div className="pp-table-wrap"><table className="pp-table"><thead><tr><th>Número</th><th>Certificado</th><th>Emitido</th><th>Verificación</th><th>Estado</th><th /></tr></thead>
            <tbody>{list.data.map((c) => <tr key={c.id}><td>{c.number}</td><td>{c.typeName}</td><td>{fmtDateTime(c.issuedAt)}</td><td><a href={`/verificar/${c.verificationCode}`} target="_blank" rel="noreferrer" className="pp-mono">{c.verificationCode}</a></td><td><Badge status={c.status} />{c.annulReason && <div className="pp-tiny pp-muted">{c.annulReason}</div>}</td><td>{!readOnly && <button className="pp-btn pp-btn-sm" onClick={() => portalApi.download(`/portal/certificates/${c.id}/download`, `${c.number}.pdf`).catch((e) => setErr(errorText(e)))}>Descargar</button>}</td></tr>)}</tbody></table></div>
        )}
        <p className="pp-small pp-muted">Quien reciba tu certificado puede comprobar su autenticidad con el código de verificación, sin ver tus datos personales ni rentas.</p>
      </Card>
    </>
  );
}
