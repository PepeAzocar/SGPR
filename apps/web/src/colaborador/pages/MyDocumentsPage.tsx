import { Alert, Card, DocButton, PageHead, useAsync } from '../components';
import { fmtDateTime, portalApi } from '../portalApi';

interface Doc { id: string; number: string; title: string; category: string; kind: string; company: string; status: string; version: number; createdAt: string }

export function MyDocumentsPage() {
  const { data, error, loading } = useAsync(() => portalApi.get<Doc[]>('/portal/documents'));
  if (loading) return <p className="pp-muted">Cargando…</p>;
  if (error) return <Alert kind="error">{error}</Alert>;
  const groups = new Map<string, Doc[]>();
  for (const d of data ?? []) groups.set(d.category, [...(groups.get(d.category) ?? []), d]);
  return (
    <>
      <PageHead title="Mis documentos" subtitle="Documentos oficiales de tu expediente digital: contratos, liquidaciones, comprobantes y certificados." />
      {groups.size === 0 ? <Card><p className="pp-muted">Tu expediente aún no tiene documentos oficiales disponibles.</p></Card> : [...groups.entries()].map(([cat, docs]) => (
        <Card key={cat} title={cat}>
          <ul className="pp-list">{docs.map((d) => <li key={d.id}><div><strong>{d.title}</strong><div className="pp-small pp-muted">{d.number} · versión {d.version} · {fmtDateTime(d.createdAt)}{d.status === 'ANULADO' ? ' · ANULADO' : ''}</div></div><DocButton id={d.id} label="Descargar" /></li>)}</ul>
        </Card>
      ))}
    </>
  );
}
