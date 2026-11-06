import { Link } from 'react-router-dom';
import { Alert, Card, PageHead, useAsync } from '../components';
import { fmtDateTime, portalApi, type Notification } from '../portalApi';

export function NotificationsPage() {
  const { data, error, loading, reload } = useAsync(() => portalApi.get<Notification[]>('/portal/notifications'));
  if (loading) return <p className="pp-muted">Cargando…</p>;
  if (error) return <Alert kind="error">{error}</Alert>;
  const read = async (id: string) => { await portalApi.post(`/portal/notifications/${id}/read`); await reload(); };
  return (
    <>
      <PageHead title="Mis notificaciones" subtitle="Avisos de tus trámites, certificados y de la seguridad de tu cuenta." />
      <Card>
        {!data?.length ? <p className="pp-muted">No tienes notificaciones.</p> : (
          <ul className="pp-list">{data.map((n) => <li key={n.id} className={n.readAt ? '' : 'unread'}>
            <div><strong>{n.title}</strong><div className="pp-small">{n.body}</div><div className="pp-tiny pp-muted">{fmtDateTime(n.createdAt)}</div></div>
            <div className="pp-btns">{n.link?.startsWith('/colaborador') && <Link className="pp-btn pp-btn-sm" to={n.link}>Ver</Link>}{!n.readAt && <button className="pp-btn pp-btn-sm pp-btn-ghost" onClick={() => void read(n.id)}>Marcar leída</button>}</div>
          </li>)}</ul>
        )}
      </Card>
    </>
  );
}
