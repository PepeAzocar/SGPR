import { useState } from 'react';
import { Alert, Card, PageHead, RequestCard, useAsync } from '../components';
import { errorText, portalApi, type RequestDetail } from '../portalApi';
import { usePortalMode } from '../portalMode';
import { todayCivil } from '../../lib/datetime';

export function MyRequestsPage() {
  const { data, error, loading, reload } = useAsync(() => portalApi.get<RequestDetail[]>('/portal/absences'));
  const [filter, setFilter] = useState<'curso' | 'todas'>('curso');
  if (loading) return <p className="pp-muted">Cargando tus trámites…</p>;
  if (error) return <Alert kind="error">{error}</Alert>;
  const rows = (data ?? []).filter((r) => filter === 'todas' || ['ENVIADA', 'OBSERVADA'].includes(r.status) || (r.status === 'APROBADA' && r.endDate >= todayCivil()));
  return (
    <>
      <PageHead title="Mis solicitudes" subtitle="Estado de tus solicitudes y sus comprobantes. El historial completo queda registrado y no se modifica." actions={<div className="pp-seg"><button className={filter === 'curso' ? 'on' : ''} onClick={() => setFilter('curso')}>Vigentes</button><button className={filter === 'todas' ? 'on' : ''} onClick={() => setFilter('todas')}>Todas</button></div>} />
      {rows.length === 0 ? <Card><p className="pp-muted">No hay trámites para mostrar.</p></Card> : rows.map((r) => <RequestCard key={r.id} r={r}><Actions r={r} onDone={reload} /></RequestCard>)}
    </>
  );
}

function Actions({ r, onDone }: { r: RequestDetail; onDone: () => void }) {
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const { readOnly } = usePortalMode();
  if (readOnly || !['ENVIADA', 'OBSERVADA'].includes(r.status)) return null;
  const run = async (path: string, body: unknown) => { setBusy(true); setErr(''); try { await portalApi.post(path, body); onDone(); } catch (e) { setErr(errorText(e)); } finally { setBusy(false); } };
  const lastObs = [...r.steps].reverse().find((s) => s.action === 'OBSERVACION');
  return (
    <div className="pp-req-actions">
      {r.status === 'OBSERVADA' && lastObs && <Alert kind="warn">Observación: {lastObs.comment}</Alert>}
      {r.status === 'OBSERVADA' && <textarea rows={2} placeholder="Tu respuesta a la observación" value={text} onChange={(e) => setText(e.target.value)} />}
      <div className="pp-btns">
        {r.status === 'OBSERVADA' && <button className="pp-btn pp-btn-primary pp-btn-sm" disabled={busy || text.trim().length < 2} onClick={() => run(`/portal/absences/${r.id}/respond`, { comment: text })}>Responder y reenviar</button>}
        <button className="pp-btn pp-btn-sm pp-btn-danger" disabled={busy} onClick={() => { if (window.confirm('¿Desistir de esta solicitud? Quedará registrada como desistida.')) void run(`/portal/absences/${r.id}/withdraw`, {}); }}>Desistir</button>
      </div>
      {err && <Alert kind="error">{err}</Alert>}
    </div>
  );
}
