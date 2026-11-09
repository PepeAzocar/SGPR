import { useState, type FormEvent } from 'react';
import { Alert, Card, PageHead, useAsync } from '../components';
import { errorText, fmtDateTime, fmtDay, portalApi } from '../portalApi';
import { isAssistMode } from '../portalApi';

type Req = { id: string; number: number; kind: string; status: string; receivedAt: string; dueAt: string; decidedAt: string | null; response: string | null; grounds: string | null; hasCopy: boolean; legalEntityId: string };
type Decision = { id: string; kind: string; explanation: string; createdAt: string; reviewRequestedAt: string | null; reviewedAt: string | null; reviewOutcome: string | null };
type Data = { policies: Array<{ id: string; title: string; version: number; publishedAt: string; legalEntityId: string }>; companies: Array<{ legalEntityId: string; controllerName: string; contactChannel: string; dpoName: string | null }>; requests: Req[]; decisions: Decision[] };
const KIND: Record<string, string> = { ACCESO: 'Acceso a mis datos', RECTIFICACION: 'Rectificación', SUPRESION: 'Supresión', OPOSICION: 'Oposición', BLOQUEO: 'Bloqueo temporal', PORTABILIDAD: 'Portabilidad', REVISION_DECISION: 'Revisión humana de una decisión automatizada' };
const STATUS: Record<string, string> = { RECIBIDA: 'Recibida', EN_ANALISIS: 'En análisis', PROPUESTA: 'En análisis', ACOGIDA: 'Acogida', ACOGIDA_PARCIAL: 'Acogida parcialmente', RECHAZADA: 'Rechazada', CERRADA: 'Cerrada' };

/** Privacidad / Mis Datos: derechos del titular ante su empleador (Ley 21.719). */
export function MyPrivacyPage() {
  const { data, error, loading, reload } = useAsync(() => portalApi.get<Data>('/portal/privacy'));
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [kind, setKind] = useState('ACCESO');
  if (loading) return <p className="pp-muted">Cargando…</p>;
  if (error || !data) return <Alert kind="error">{error ?? 'Sin información'}</Alert>;
  const entity = data.companies[0]?.legalEntityId ?? data.policies[0]?.legalEntityId ?? '';
  const send = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setErr(null); setMsg(null);
    const f = new FormData(e.currentTarget);
    try { const r = await portalApi.post<{ number: number }>('/portal/privacy/requests', { legalEntityId: String(f.get('legalEntityId') || entity), kind, description: String(f.get('description')), ...(kind === 'REVISION_DECISION' ? { decisionRefId: String(f.get('decisionRefId')) } : {}) }); setMsg(`Solicitud N.° ${r.number} recibida. Te responderemos dentro del plazo legal.`); e.currentTarget.reset(); await reload(); } catch (x) { setErr(errorText(x)); }
  };
  const download = (id: string) => portalApi.file(`/portal/privacy/requests/${id}/copy`, 'mis-datos.json');
  return <>
    <PageHead title="Privacidad / Mis Datos" subtitle="Conoce cómo se tratan tus datos y ejerce tus derechos de acceso, rectificación, supresión, oposición, bloqueo y portabilidad." />
    {msg && <Alert kind="ok">{msg}</Alert>}{err && <Alert kind="error">{err}</Alert>}
    <Card title="Responsable y políticas">
      {data.companies.map((c) => <p key={c.legalEntityId}><strong>{c.controllerName}</strong> · Canal: {c.contactChannel}{c.dpoName ? ` · Delegado: ${c.dpoName}` : ''}</p>)}
      {!data.companies.length && <p className="pp-muted">Tu empleador aún no ha publicado sus datos de contacto de privacidad.</p>}
      <ul className="pp-list">{data.policies.map((p) => <li key={p.id}><div><strong>{p.title}</strong> · versión {p.version} · {fmtDay(p.publishedAt)}</div></li>)}</ul>
    </Card>
    {!isAssistMode() && <Card title="Nueva solicitud">
      <form className="pp-form" onSubmit={send}>
        <label>Derecho<select value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        {data.companies.length > 1 && <label>Empleador<select name="legalEntityId">{data.companies.map((c) => <option key={c.legalEntityId} value={c.legalEntityId}>{c.controllerName}</option>)}</select></label>}
        {kind === 'REVISION_DECISION' && <label>Decisión<select name="decisionRefId" required>{data.decisions.filter((d) => !d.reviewRequestedAt).map((d) => <option key={d.id} value={d.id}>{fmtDay(d.createdAt)} · {d.kind}</option>)}</select></label>}
        <label>Detalle<textarea name="description" required minLength={10} placeholder="Describe lo que solicitas" /></label>
        <p className="pp-small pp-muted">Los datos que la ley obliga a conservar (por ejemplo, liquidaciones y cotizaciones) no se eliminan; una rectificación con efecto en remuneraciones se aplica mediante una corrección, sin alterar liquidaciones ya emitidas.</p>
        <button className="pp-btn pp-btn-primary">Enviar solicitud</button>
      </form>
    </Card>}
    <Card title="Mis solicitudes">
      {!data.requests.length ? <p className="pp-muted">No tienes solicitudes.</p> : <ul className="pp-list">{data.requests.map((r) => <li key={r.id}><div>
        <strong>N.° {r.number} · {KIND[r.kind]}</strong> · {STATUS[r.status]}<div className="pp-tiny pp-muted">Recibida {fmtDateTime(r.receivedAt)} · Plazo {fmtDay(r.dueAt)}</div>
        {r.response && <p className="pp-small">{r.response}</p>}{r.grounds && <p className="pp-small">Fundamento: {r.grounds}</p>}
      </div>{r.hasCopy && <div className="pp-btns"><button className="pp-btn pp-btn-sm" onClick={() => download(r.id).catch((x) => setErr(errorText(x)))}>Descargar copia</button></div>}</li>)}</ul>}
    </Card>
    <Card title="Decisiones automatizadas que me afectan">
      {!data.decisions.length ? <p className="pp-muted">No hay decisiones automatizadas registradas.</p> : <ul className="pp-list">{data.decisions.map((d) => <li key={d.id}><div><strong>{fmtDay(d.createdAt)} · {d.kind}</strong><div className="pp-small">{d.explanation}</div>{d.reviewedAt ? <div className="pp-small">Revisada: {d.reviewOutcome}</div> : d.reviewRequestedAt ? <div className="pp-small pp-muted">Revisión humana solicitada</div> : null}</div></li>)}</ul>}
    </Card>
  </>;
}
