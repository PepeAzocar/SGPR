import { useState } from 'react';
import { Alert, Card, PageHead, RequestCard, useAsync } from '../components';
import { errorText, portalApi, type RequestDetail } from '../portalApi';

export function TeamPage() {
  const { data, error, loading, reload } = useAsync(() => portalApi.get<RequestDetail[]>('/portal/team/absences'));
  if (loading) return <p className="pp-muted">Cargando…</p>;
  if (error) return <Alert kind="error">{error}</Alert>;
  return (
    <>
      <PageHead title="Solicitudes de mi equipo" subtitle="Solicitudes de las personas de tu centro de costo que esperan tu revisión como jefatura directa." />
      {!data?.length ? <Card><p className="pp-muted">No hay solicitudes esperando tu revisión.</p></Card> : data.map((r) => <RequestCard key={r.id} r={r}><Decide r={r} onDone={reload} /></RequestCard>)}
    </>
  );
}

function Decide({ r, onDone }: { r: RequestDetail; onDone: () => void }) {
  const [comment, setComment] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async (decision: 'APROBADA' | 'RECHAZADA' | 'OBSERVADA') => {
    setErr(''); setBusy(true);
    try { await portalApi.post(`/portal/team/absences/${r.id}/decision`, { decision, comment: comment || undefined }); onDone(); }
    catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <div className="pp-req-actions">
      <textarea rows={2} placeholder="Comentario (obligatorio para rechazar u observar)" value={comment} onChange={(e) => setComment(e.target.value)} />
      <div className="pp-btns">
        <button className="pp-btn pp-btn-primary pp-btn-sm" disabled={busy} onClick={() => go('APROBADA')}>Aprobar</button>
        <button className="pp-btn pp-btn-sm" disabled={busy || comment.trim().length < 5} onClick={() => go('OBSERVADA')}>Observar</button>
        <button className="pp-btn pp-btn-danger pp-btn-sm" disabled={busy || comment.trim().length < 5} onClick={() => go('RECHAZADA')}>Rechazar</button>
      </div>
      {err && <Alert kind="error">{err}</Alert>}
    </div>
  );
}
