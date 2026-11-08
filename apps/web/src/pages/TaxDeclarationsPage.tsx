import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError, saveBase64 } from '../api/client';

const msg = (e: unknown) => (e instanceof ApiError ? e.message : 'No se pudo completar la operación');
const clp = (n: string | number | null | undefined) => (n === null || n === undefined ? '—' : `$${Math.round(Number(n)).toLocaleString('es-CL')}`);
const STATUS: Record<string, string> = { BORRADOR: 'Borrador', PENDIENTE_N1: 'Pendiente nivel 1', PENDIENTE_N2: 'Pendiente nivel 2', APROBADA: 'Aprobada', EMITIDA: 'Emitida', RECTIFICADA: 'Rectificada', RECHAZADA: 'Rechazada', ANULADA: 'Anulada' };
interface Validation { severity: string; code: string; message: string }
interface Totals { casos: number; tributable: string; impuesto: string; tributableActualizado: string; impuestoActualizado: string }
interface Decl { id: string; number: number; formType: string; taxYear: number; kind: string; status: string; totals: Totals; validations: Validation[]; outdated: boolean; fileName: string | null; fileHash: string | null; details: Array<{ id: string; rut: string; fullName: string; totals: Record<string, string> }>; certificates: Array<{ id: string; folio: number; detailId: string; sha256: string }>; approvals: Array<{ id: string; level: number; decision: string; userEmail: string }>; can: { refresh: boolean; submit: boolean; decide: boolean; decideReasons: string[]; issue: boolean; rectify: boolean; download: boolean } }
interface Design { id: string; formType: string; taxYear: number; version: number; status: string; technicalSource: string | null }

export function TaxDeclarationsPage() { const { id } = useParams<{ id: string }>(); return id ? <Detail id={id} /> : <List />; }

function List() {
  const [rows, setRows] = useState<Decl[]>([]);
  const [designs, setDesigns] = useState<Design[]>([]);
  const [entities, setEntities] = useState<Array<{ id: string; name: string }>>([]);
  const [f, setF] = useState({ formType: '1887', taxYear: new Date().getFullYear() + 1, legalEntityId: '' });
  const [spec, setSpec] = useState('');
  const [source, setSource] = useState('');
  const [factors, setFactors] = useState({ source: '', text: '' });
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => { api.get<Decl[]>('/tax-declarations').then(setRows).catch((e) => setError(msg(e))); api.get<Design[]>('/tax-declarations/designs').then(setDesigns).catch(() => setDesigns([])); }, []);
  useEffect(() => { load(); api.get<typeof entities>('/legal-entities').then(setEntities).catch(() => setEntities([])); }, [load]);
  const act = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); load(); } catch (e) { setError(msg(e)); } };
  const saveDesign = () => { let parsed: unknown; try { parsed = JSON.parse(spec); } catch { setError('La especificación debe ser JSON válido'); return; } void act(() => api.put('/tax-declarations/designs', { formType: f.formType, taxYear: f.taxYear, spec: parsed, technicalSource: source })); };
  const loadFactors = () => act(() => api.post('/tax-declarations/factors', { taxYear: f.taxYear, source: factors.source, factors: factors.text.split('\n').map((l) => l.split('=').map((x) => x.trim())).filter((p) => p.length === 2).map(([month, factor]) => ({ month: Number(month), factor })) }));
  return (
    <div>
      <div className="page-header"><h1>Declaraciones juradas y certificados</h1></div>
      <p className="hint">GPR prepara, valida, aprueba y emite el archivo y los certificados. No transmite al SII. El diseño técnico y los factores se cargan desde la fuente oficial o del proveedor autorizado de cada año.</p>
      <p className="badge pending">DJ 1879 y Certificado N.º 1: pendientes del módulo integral de Honorarios. GPR aún no tiene ese origen de datos.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="card form-grid">
        <label>Formulario<select value={f.formType} onChange={(e) => setF({ ...f, formType: e.target.value })}><option value="1887">DJ 1887 — Rentas del trabajo</option><option value="1879">DJ 1879 — Honorarios (pendiente)</option></select></label>
        <label>Año tributario<input type="number" value={f.taxYear} onChange={(e) => setF({ ...f, taxYear: Number(e.target.value) })} /></label>
        <label>Empresa<select value={f.legalEntityId} onChange={(e) => setF({ ...f, legalEntityId: e.target.value })}><option value="">Seleccione</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <div className="form-actions"><button disabled={!f.legalEntityId} onClick={() => act(async () => { const d = await api.post<Decl>('/tax-declarations', f); window.location.assign(`/tax-declarations/${d.id}`); })}>Preparar borrador</button></div>
      </div>
      <table className="table"><thead><tr><th>N°</th><th>Formulario</th><th>Año</th><th>Tipo</th><th>Casos</th><th>Tributable</th><th>Estado</th><th></th></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td>{r.number}</td><td>{r.formType}</td><td>{r.taxYear}</td><td>{r.kind}</td><td>{r.totals.casos}</td><td>{clp(r.totals.tributable)}</td><td>{STATUS[r.status]}</td><td><Link to={`/tax-declarations/${r.id}`}>Abrir</Link></td></tr>)}{!rows.length && <tr><td colSpan={8} className="empty">Sin declaraciones.</td></tr>}</tbody></table>
      <div className="card"><h3>Diseños por año tributario</h3><ul>{designs.map((d) => <li key={d.id}>DJ {d.formType} · AT {d.taxYear} · v{d.version} · {d.status} · {d.technicalSource ?? 'sin fuente'} {d.status === 'BORRADOR' && <button className="secondary" onClick={() => act(() => api.post(`/tax-declarations/designs/${d.id}/publish`))}>Publicar</button>}</li>)}{!designs.length && <li>Sin diseños cargados.</li>}</ul>
        <label>Especificación (JSON)<textarea rows={6} value={spec} onChange={(e) => setSpec(e.target.value)} /></label><label>Fuente oficial o del proveedor<input value={source} onChange={(e) => setSource(e.target.value)} /></label><button disabled={!spec} onClick={saveDesign}>Guardar borrador de diseño</button></div>
      <div className="card"><h3>Factores de actualización del año {f.taxYear}</h3><label>Fuente oficial<input value={factors.source} onChange={(e) => setFactors({ ...factors, source: e.target.value })} /></label><label>Factores (mes=factor, una línea por mes)<textarea rows={6} value={factors.text} onChange={(e) => setFactors({ ...factors, text: e.target.value })} /></label><button disabled={factors.source.length < 5 || !factors.text} onClick={loadFactors}>Cargar factores</button></div>
    </div>
  );
}

function Detail({ id }: { id: string }) {
  const [d, setD] = useState<Decl | null>(null);
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => { api.get<Decl>(`/tax-declarations/${id}`).then(setD).catch((e) => setError(msg(e))); }, [id]);
  useEffect(load, [load]);
  const act = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); load(); } catch (e) { setError(msg(e)); } };
  if (!d) return <p>{error ?? 'Cargando…'}</p>;
  const u = `/tax-declarations/${id}`;
  return (
    <div>
      <div className="page-header"><h1>DJ {d.formType} · AT {d.taxYear} · N° {d.number}</h1><Link to="/tax-declarations">Volver</Link></div>
      {error && <p className="error" role="alert">{error}</p>}
      {d.outdated && <p className="error" role="alert">Las liquidaciones cambiaron después de esta consolidación.{d.status === 'EMITIDA' ? ' Corresponde evaluar una rectificatoria.' : ' Actualice el borrador.'}</p>}
      <div className="card"><p><strong>{STATUS[d.status]}</strong> · {d.kind} · {d.totals.casos} casos · tributable {clp(d.totals.tributable)} · impuesto {clp(d.totals.impuesto)} · actualizado {clp(d.totals.tributableActualizado)}</p>{d.fileHash && <p className="hint">{d.fileName} · SHA-256 {d.fileHash}</p>}
        <div className="row-actions">{d.can.refresh && <button className="secondary" onClick={() => act(() => api.post(`${u}/refresh`))}>Actualizar</button>}{d.can.submit && <button onClick={() => act(() => api.post(`${u}/submit`))}>Enviar a aprobación</button>}{d.can.issue && <button onClick={() => act(() => api.post(`${u}/issue`))}>Emitir archivo y certificados</button>}{d.can.download && <button className="secondary" onClick={() => act(async () => { const r = await api.get<{ base64: string; fileName: string }>(`${u}/download`); saveBase64(r.base64, r.fileName); })}>Descargar archivo</button>}{d.can.rectify && <button className="secondary" onClick={() => act(async () => { const r = await api.post<Decl>(`${u}/rectify`); window.location.assign(`/tax-declarations/${r.id}`); })}>Rectificar</button>}</div></div>
      {!!d.validations.length && <div className="card"><h3>Validaciones</h3><ul>{d.validations.map((v, i) => <li key={i}>{v.severity === 'ERROR' ? 'Error' : 'Advertencia'}: {v.message}</li>)}</ul></div>}
      {['PENDIENTE_N1', 'PENDIENTE_N2'].includes(d.status) && <div className="card"><h3>Aprobación nivel {d.status.slice(-1)}</h3>{d.can.decide ? <><label>Comentario<textarea value={comment} onChange={(e) => setComment(e.target.value)} /></label><div className="row-actions"><button onClick={() => act(() => api.post(`${u}/decision`, { decision: 'APROBAR', comment }))}>Aprobar</button><button className="secondary" onClick={() => act(() => api.post(`${u}/decision`, { decision: 'RECHAZAR', comment }))}>Rechazar</button></div></> : <p className="hint">No puede decidir: {d.can.decideReasons.join('; ')}</p>}</div>}
      <table className="table"><thead><tr><th>RUT</th><th>Nombre</th><th>Tributable</th><th>Impuesto</th><th>Actualizado</th><th>Meses</th><th>Folio Cert. N.º 6</th></tr></thead><tbody>{d.details.map((x) => <tr key={x.id}><td>{x.rut}</td><td>{x.fullName}</td><td>{clp(x.totals.tributable)}</td><td>{clp(x.totals.impuesto)}</td><td>{clp(x.totals.tributableActualizado)}</td><td>{x.totals.meses}</td><td>{d.certificates.find((c) => c.detailId === x.id)?.folio ?? '—'}</td></tr>)}</tbody></table>
    </div>
  );
}
