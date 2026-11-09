import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api } from '../api/client';
import { PersonField } from '../components/PersonSearch';

const BASE = '/privacy';
const day = (d: string | null | undefined) => (d ? d.slice(0, 10) : '—');
const msg = (e: unknown) => (e as { message?: string })?.message ?? 'No fue posible completar la operación';
function useLoad<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => { setError(null); api.get<T>(path).then(setData).catch((e) => setError(msg(e))); }, [path]);
  useEffect(reload, [reload]);
  return { data, error, reload };
}
function useAction(after: () => void) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); setError(null); try { await fn(); after(); } catch (e) { setError(msg(e)); } finally { setBusy(false); } };
  return { error, busy, run };
}
const Err = ({ text }: { text: string | null }) => (text ? <p className="error" role="alert">{text}</p> : null);
const Page = ({ title, hint, children }: { title: string; hint: string; children: ReactNode }) => <div><div className="page-header"><h1>{title}</h1></div><p className="hint">{hint}</p>{children}</div>;
const fields = (e: FormEvent<HTMLFormElement>) => Object.fromEntries([...new FormData(e.currentTarget)].filter(([, v]) => typeof v === 'string' && v.trim() !== '')) as Record<string, string>;
const ask = (label: string) => window.prompt(label) ?? '';

type Treatment = { id: string; code: string; version: number; legalEntityId: string | null; name: string; module: string; purpose: string; legalBasis: string; legalReference: string; dataCategories: string; sensitivity: string; recipients: string; retentionYears: number | null; retentionBasis: string; status: string; validatedBy: string | null };
type Overview = { companies: Array<{ legalEntityId: string; regime: string; controllerName: string; contactChannel: string; dpoName: string | null; processorName: string | null }>; treatments: Treatment[]; classes: Array<{ classCode: string; treatmentCode: string; confidentiality: string; permission: string }>; policies: Array<{ id: string; legalEntityId: string; kind: string; version: number; title: string; status: string; sha256: string; publishedAt: string | null }>; entities: Array<{ id: string; name: string }> };

export function PrivacyTreatmentsPage() {
  const { data, error, reload } = useLoad<Overview>(`${BASE}/overview`);
  const { error: e2, busy, run } = useAction(reload);
  const ent = data?.entities[0]?.id ?? '';
  return <Page title="Inventario de Tratamientos" hint="Las bases legales y los plazos de conservación son propuestas: rigen solo cuando una persona distinta de quien los registró los valida con evidencia jurídica.">
    <Err text={error ?? e2} />
    <form className="card form-grid" onSubmit={(e) => { e.preventDefault(); run(() => api.post(`${BASE}/companies`, fields(e))); }}><h3>Responsable por empresa</h3>
      <label>Empresa<select name="legalEntityId">{(data?.entities ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
      <label>Régimen<select name="regime"><option value="PRIVADO">Privado</option><option value="PUBLICO">Órgano público (Título IV)</option></select></label>
      <label>Responsable<input name="controllerName" required /></label><label>Representante legal<input name="legalRepresentative" /></label><label>Delegado de protección de datos<input name="dpoName" /></label>
      <label>Canal para solicitudes<input name="contactChannel" required /></label><label>Encargado del tratamiento<input name="processorName" /></label><label>Referencia del contrato de encargo<input name="processorContractRef" /></label>
      <button className="btn" disabled={busy}>Guardar</button></form>
    <div className="card"><table className="table"><tbody>{(data?.companies ?? []).map((c) => <tr key={c.legalEntityId}><td>{data?.entities.find((x) => x.id === c.legalEntityId)?.name}</td><td>{c.regime}</td><td>{c.controllerName}</td><td>{c.contactChannel}</td><td>{c.processorName ?? 'Sin encargado'}</td></tr>)}</tbody></table>
      <button className="btn" disabled={busy || !ent} onClick={() => run(() => api.post(`${BASE}/treatments/adopt`, { legalEntityId: ent }))}>Adoptar el inventario común en la empresa</button></div>
    <table className="table"><thead><tr><th>Código</th><th>Ámbito</th><th>Tratamiento</th><th>Finalidad</th><th>Base legal</th><th>Sensibilidad</th><th>Conservación</th><th>Estado</th><th></th></tr></thead><tbody>{(data?.treatments ?? []).map((t) => <tr key={t.id}><td>{t.code} v{t.version}</td><td>{t.legalEntityId ? data?.entities.find((x) => x.id === t.legalEntityId)?.name : 'Común'}</td><td>{t.name}<div className="hint">{t.module}</div></td><td>{t.purpose}</td><td>{t.legalBasis}<div className="hint">{t.legalReference}</div></td><td>{t.sensitivity}</td><td>{t.retentionYears ? `${t.retentionYears} años` : '—'}<div className="hint">{t.retentionBasis}</div></td><td>{t.status}{t.validatedBy ? ` · ${t.validatedBy}` : ''}</td><td>{t.status === 'POR_VALIDAR' && <button className="btn" disabled={busy} onClick={() => { const evidence = ask('Evidencia de la validación jurídica (mínimo 10 caracteres)'); if (evidence) run(() => api.post(`${BASE}/treatments/${t.id}/validate`, { evidence })); }}>Validar</button>} {t.status !== 'RETIRADO' && <button className="btn" disabled={busy} onClick={() => { const legalBasis = ask('Base legal'); const retentionBasis = ask('Fundamento de conservación'); const years = ask('Años de conservación (vacío si no está determinado)'); if (legalBasis && retentionBasis) run(() => api.post(`${BASE}/treatments/${t.id}/version`, { legalBasis, retentionBasis, ...(years ? { retentionYears: Number(years) } : {}) })); }}>Nueva versión</button>}</td></tr>)}</tbody></table>
    <div className="card"><h3>Clases de Datos</h3><p className="hint">Metadatos de protección; no cambian el cálculo de remuneraciones.</p><table className="table"><tbody>{(data?.classes ?? []).map((c) => <tr key={c.classCode}><td>{c.classCode}</td><td>{c.treatmentCode}</td><td>{c.confidentiality}</td><td>{c.permission}</td></tr>)}</tbody></table></div>
  </Page>;
}

export function PrivacyPoliciesPage() {
  const { data, error, reload } = useLoad<Overview>(`${BASE}/overview`);
  const { error: e2, busy, run } = useAction(reload);
  return <Page title="Políticas de Privacidad" hint="Cada versión publicada es inalterable; publicarla exige una persona distinta de quien la redactó.">
    <Err text={error ?? e2} />
    <form className="card form-grid" onSubmit={(e) => { e.preventDefault(); run(() => api.post(`${BASE}/policies`, fields(e))); }}>
      <label>Empresa<select name="legalEntityId">{(data?.entities ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
      <label>Tipo<select name="kind"><option value="POLITICA_COLABORADORES">Política para colaboradores</option><option value="POLITICA_PORTAL">Política del Portal</option><option value="PROCEDIMIENTO_DERECHOS">Procedimiento de derechos</option><option value="PROCEDIMIENTO_INCIDENTES">Procedimiento de incidentes</option></select></label>
      <label>Título<input name="title" required /></label><label>Contenido<textarea name="content" required minLength={50} rows={8} /></label><button className="btn" disabled={busy}>Guardar borrador</button></form>
    <table className="table"><thead><tr><th>Empresa</th><th>Tipo</th><th>Versión</th><th>Título</th><th>Estado</th><th>SHA-256</th><th></th></tr></thead><tbody>{(data?.policies ?? []).map((p) => <tr key={p.id}><td>{data?.entities.find((x) => x.id === p.legalEntityId)?.name}</td><td>{p.kind}</td><td>{p.version}</td><td>{p.title}</td><td>{p.status} {day(p.publishedAt)}</td><td title={p.sha256}>{p.sha256.slice(0, 12)}…</td><td>{p.status === 'BORRADOR' && <button className="btn" disabled={busy} onClick={() => run(() => api.post(`${BASE}/policies/${p.id}/publish`, {}))}>Publicar</button>}</td></tr>)}</tbody></table>
  </Page>;
}

type Dsr = { id: string; number: number; kind: string; channel: string; status: string; person: string | null; dueAt: string; extendedAt: string | null; requiresCorrection: boolean };
export function PrivacyRequestsPage() {
  const { data, error, reload } = useLoad<Dsr[]>(`${BASE}/requests`);
  const { data: ov } = useLoad<Overview>(`${BASE}/overview`);
  const { error: e2, busy, run } = useAction(reload);
  const [emp, setEmp] = useState('');
  const act = (r: Dsr) => {
    if (r.status === 'RECIBIDA') return <button className="btn" disabled={busy} onClick={() => run(() => api.post(`${BASE}/requests/${r.id}/analyze`, {}))}>Analizar</button>;
    if (r.status === 'EN_ANALISIS') return <><button className="btn" disabled={busy} onClick={() => { const decision = ask('Decisión: ACOGIDA, ACOGIDA_PARCIAL o RECHAZADA').toUpperCase(); const response = ask('Respuesta escrita al titular (si no se acoge íntegramente, informe el derecho a reclamar ante la Agencia dentro de 30 días hábiles)'); const grounds = decision === 'ACOGIDA' ? '' : ask('Fundamento'); const correctionRef = r.kind === 'RECTIFICACION' ? ask('Nómina de corrección o procedimiento (vacío si no afecta remuneraciones)') : ''; if (decision && response) run(() => api.post(`${BASE}/requests/${r.id}/propose`, { decision, response, ...(grounds ? { grounds } : {}), ...(correctionRef ? { requiresCorrection: true, correctionRef } : {}) })); }}>Proponer respuesta</button>{!r.extendedAt && <button className="btn" disabled={busy} onClick={() => { const reason = ask('Motivo de la prórroga'); if (reason) run(() => api.post(`${BASE}/requests/${r.id}/extend`, { reason })); }}>Prorrogar</button>}</>;
    if (r.status === 'PROPUESTA') return <><button className="btn" disabled={busy} onClick={() => run(() => api.post(`${BASE}/requests/${r.id}/decide`, { approve: true }))}>Aprobar respuesta</button><button className="btn" disabled={busy} onClick={() => run(() => api.post(`${BASE}/requests/${r.id}/decide`, { approve: false }))}>Devolver</button></>;
    if (['ACOGIDA', 'ACOGIDA_PARCIAL', 'RECHAZADA'].includes(r.status)) return <button className="btn" disabled={busy} onClick={() => run(() => api.post(`${BASE}/requests/${r.id}/close`, {}))}>Cerrar</button>;
    return null;
  };
  return <Page title="Derechos de los Titulares" hint="Plazo de 30 días corridos con una prórroga; bloqueo en 2 días hábiles. Propone una persona y decide otra. Nunca se eliminan datos con obligación legal de conservación.">
    <Err text={error ?? e2} />
    <form className="card form-grid" onSubmit={(e) => { e.preventDefault(); const b = fields(e); run(() => api.post(`${BASE}/requests`, { ...b, employeeId: emp })); }}><h3>Registrar solicitud recibida por otro canal</h3>
      <label>Titular<PersonField value={emp} onChange={(e) => setEmp(e.target.value)} required /></label>
      <label>Empresa<select name="legalEntityId">{(ov?.entities ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
      <label>Derecho<select name="kind">{['ACCESO', 'RECTIFICACION', 'SUPRESION', 'OPOSICION', 'BLOQUEO', 'PORTABILIDAD'].map((k) => <option key={k}>{k}</option>)}</select></label>
      <label>Canal<select name="channel"><option value="PRESENCIAL">Presencial</option><option value="CORREO">Correo</option></select></label>
      <label>Verificación de identidad<input name="identityMethod" required placeholder="Cómo se verificó la identidad" /></label><label>Detalle<textarea name="description" required minLength={10} /></label>
      <button className="btn" disabled={busy || !emp}>Registrar</button></form>
    <table className="table"><thead><tr><th>N.°</th><th>Titular</th><th>Derecho</th><th>Canal</th><th>Vence</th><th>Estado</th><th></th></tr></thead><tbody>{(data ?? []).map((r) => <tr key={r.id}><td>{r.number}</td><td>{r.person}</td><td>{r.kind}{r.requiresCorrection ? ' · con corrección' : ''}</td><td>{r.channel}</td><td>{day(r.dueAt)}{r.extendedAt ? ' (prorrogada)' : ''}</td><td>{r.status}</td><td>{act(r)}</td></tr>)}</tbody></table>
  </Page>;
}

export function PrivacySecurityPage() {
  const [category, setCategory] = useState('');
  const { data, error } = useLoad<Array<{ id: string; userEmail: string; category: string; kind: string; route: string; employeeId: string | null; createdAt: string }>>(`${BASE}/access${category ? `?category=${category}` : ''}`);
  const { data: decisions } = useLoad<Array<{ id: string; kind: string; explanation: string; createdAt: string; reviewRequestedAt: string | null; reviewedAt: string | null }>>(`${BASE}/decisions`);
  return <Page title="Seguridad y Accesos" hint="Registro inalterable de consultas, descargas y exportaciones de datos personales. Guarda quién, cuándo y qué ruta, nunca los valores.">
    <Err text={error} />
    <div className="card"><label>Categoría <select value={category} onChange={(e) => setCategory(e.target.value)}><option value="">Todas</option>{['IDENTIFICACION', 'BANCARIO', 'FAMILIAR', 'SALUD', 'SINDICAL', 'JUDICIAL', 'REMUNERACIONES', 'DOCUMENTO', 'DESVINCULACION', 'BUSQUEDA', 'TRIBUTARIO'].map((c) => <option key={c}>{c}</option>)}</select></label></div>
    <table className="table"><thead><tr><th>Fecha</th><th>Usuario</th><th>Categoría</th><th>Tipo</th><th>Ruta</th><th>Persona</th></tr></thead><tbody>{(data ?? []).map((a) => <tr key={a.id}><td>{a.createdAt.slice(0, 19).replace('T', ' ')}</td><td>{a.userEmail}</td><td>{a.category}</td><td>{a.kind}</td><td>{a.route}</td><td>{a.employeeId ?? '—'}</td></tr>)}</tbody></table>
    <div className="card"><h3>Decisiones automatizadas registradas</h3><table className="table"><tbody>{(decisions ?? []).map((d) => <tr key={d.id}><td>{day(d.createdAt)}</td><td>{d.kind}</td><td>{d.explanation}</td><td>{d.reviewedAt ? 'Revisada' : d.reviewRequestedAt ? 'Revisión solicitada' : ''}</td></tr>)}</tbody></table></div>
  </Page>;
}

export function PrivacyIncidentsPage() {
  const { data, error, reload } = useLoad<Array<{ id: string; number: number; title: string; detectedAt: string; status: string; riskReasonable: boolean; sensitive: boolean; minors: boolean; financial: boolean; reportedAgencyAt: string | null; notifiedTitularesAt: string | null }>>(`${BASE}/incidents`);
  const { data: ov } = useLoad<Overview>(`${BASE}/overview`);
  const { error: e2, busy, run } = useAction(reload);
  const submit = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget); const b = fields(e); run(() => api.post(`${BASE}/incidents`, { ...b, sensitive: f.get('sensitive') === 'on', minors: f.get('minors') === 'on', financial: f.get('financial') === 'on', riskReasonable: f.get('riskReasonable') === 'on', ...(b.titularesCount ? { titularesCount: Number(b.titularesCount) } : {}) })); };
  return <Page title="Incidentes de Seguridad" hint="Art. 14 sexies: con riesgo razonable se reporta a la Agencia sin dilaciones indebidas; con datos sensibles, de menores o financieros también se comunica a los titulares.">
    <Err text={error ?? e2} />
    <form className="card form-grid" onSubmit={submit}><label>Empresa<select name="legalEntityId">{(ov?.entities ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label><label>Título<input name="title" required /></label><label>Descripción<textarea name="description" required minLength={10} /></label><label>Detectado el<input type="date" name="detectedAt" required /></label><label>Categorías de datos<input name="categories" required /></label><label>Titulares afectados (aprox.)<input name="titularesCount" type="number" min={0} /></label>
      <label><input type="checkbox" name="riskReasonable" /> Riesgo razonable para los titulares</label><label><input type="checkbox" name="sensitive" /> Datos sensibles</label><label><input type="checkbox" name="minors" /> Menores de 14 años</label><label><input type="checkbox" name="financial" /> Datos financieros o bancarios</label><button className="btn" disabled={busy}>Registrar</button></form>
    <table className="table"><thead><tr><th>N.°</th><th>Título</th><th>Detectado</th><th>Riesgo</th><th>Agencia</th><th>Titulares</th><th>Estado</th><th></th></tr></thead><tbody>{(data ?? []).map((i) => <tr key={i.id}><td>{i.number}</td><td>{i.title}</td><td>{day(i.detectedAt)}</td><td>{i.riskReasonable ? 'Sí' : 'No'}</td><td>{day(i.reportedAgencyAt)}</td><td>{day(i.notifiedTitularesAt)}</td><td>{i.status}</td><td>{i.status !== 'CERRADO' && <><button className="btn" disabled={busy} onClick={() => { const reportedAgencyAt = ask('Fecha del reporte a la Agencia (AAAA-MM-DD, vacío si no corresponde)'); const agencyReference = reportedAgencyAt ? ask('Referencia del reporte') : ''; const notifiedTitularesAt = ask('Fecha de comunicación a titulares (vacío si no corresponde)'); const measures = ask('Medidas adoptadas'); run(() => api.post(`${BASE}/incidents/${i.id}`, { ...(reportedAgencyAt ? { reportedAgencyAt, agencyReference } : {}), ...(notifiedTitularesAt ? { notifiedTitularesAt } : {}), ...(measures ? { measures } : {}) })); }}>Actualizar</button><button className="btn" disabled={busy} onClick={() => run(() => api.post(`${BASE}/incidents/${i.id}/close`, {}))}>Cerrar</button></>}</td></tr>)}</tbody></table>
  </Page>;
}

export function PrivacyAssessmentsPage() {
  const { data, error, reload } = useLoad<Array<{ id: string; treatmentId: string; status: string; residualRisk: string; preparedBy: string; approvedBy: string | null; description: string }>>(`${BASE}/assessments`);
  const { data: ov } = useLoad<Overview>(`${BASE}/overview`);
  const { data: measures, reload: reloadM } = useLoad<Array<{ id: string; source: string; title: string; owner: string; dueOn: string | null; status: string }>>(`${BASE}/measures`);
  const { error: e2, busy, run } = useAction(() => { reload(); reloadM(); });
  return <Page title="Evaluaciones de Impacto" hint="Art. 15 ter: obligatorias para tratamiento masivo y para datos sensibles tratados sin consentimiento. Prepara una persona y aprueba otra; un riesgo residual alto no se aprueba.">
    <Err text={error ?? e2} />
    <form className="card form-grid" onSubmit={(e) => { e.preventDefault(); run(() => api.post(`${BASE}/assessments`, fields(e))); }}><label>Empresa<select name="legalEntityId">{(ov?.entities ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label><label>Tratamiento<select name="treatmentId">{(ov?.treatments ?? []).map((t) => <option key={t.id} value={t.id}>{t.code} v{t.version} · {t.name}</option>)}</select></label><label>Descripción<textarea name="description" required minLength={10} /></label><label>Riesgos<textarea name="risks" required minLength={10} /></label><label>Medidas<textarea name="measures" required minLength={10} /></label><label>Riesgo residual<select name="residualRisk"><option>BAJO</option><option>MEDIO</option><option>ALTO</option></select></label><button className="btn" disabled={busy}>Registrar</button></form>
    <table className="table"><tbody>{(data ?? []).map((a) => <tr key={a.id}><td>{ov?.treatments.find((t) => t.id === a.treatmentId)?.code}</td><td>{a.description}</td><td>{a.residualRisk}</td><td>{a.status}</td><td>{a.preparedBy}{a.approvedBy ? ` · ${a.approvedBy}` : ''}</td><td>{a.status === 'EN_REVISION' && <button className="btn" disabled={busy} onClick={() => run(() => api.post(`${BASE}/assessments/${a.id}/approve`, {}))}>Aprobar</button>}</td></tr>)}</tbody></table>
    <form className="card form-grid" onSubmit={(e) => { e.preventDefault(); run(() => api.post(`${BASE}/measures`, fields(e))); }}><h3>Medidas correctivas</h3><label>Origen<input name="source" required placeholder="EIPD, incidente o auditoría" /></label><label>Medida<input name="title" required /></label><label>Responsable<input name="owner" required /></label><label>Vence<input type="date" name="dueOn" /></label><button className="btn" disabled={busy}>Agregar</button></form>
    <table className="table"><tbody>{(measures ?? []).map((m) => <tr key={m.id}><td>{m.source}</td><td>{m.title}</td><td>{m.owner}</td><td>{day(m.dueOn)}</td><td>{m.status}</td><td>{m.status !== 'CUMPLIDA' && <button className="btn" disabled={busy} onClick={() => { const evidence = ask('Evidencia del cumplimiento'); if (evidence) run(() => api.post(`${BASE}/measures`, { id: m.id, source: m.source, title: m.title, owner: m.owner, status: 'CUMPLIDA', evidence })); }}>Marcar cumplida</button>}</td></tr>)}</tbody></table>
  </Page>;
}

export function PrivacyAuditPage() {
  const { data, error, reload } = useLoad<Array<{ id: string; ranAt: string; ranBy: string; findingsCount: number; sha256: string; findings: Array<{ code: string; severity: string; title: string; detail: string; recommendation: string }> }>>(`${BASE}/audit/runs`);
  const { error: e2, busy, run } = useAction(reload);
  const last = data?.[0];
  return <Page title="Auditoría de Cumplimiento" hint="El Agente Auditor detecta y comunica: accesos masivos o cruzados, descargas y exportaciones, permisos excesivos, datos sin finalidad, conservación vencida, respaldos sin cifrar, solicitudes por vencer e incidentes abiertos. No corrige ni borra.">
    <Err text={error ?? e2} />
    <button className="btn" disabled={busy} onClick={() => run(() => api.post(`${BASE}/audit/run`, {}))}>Ejecutar Agente Auditor</button>
    {last && <div className="card"><h3>{last.ranAt.slice(0, 16).replace('T', ' ')} · {last.findingsCount} hallazgo(s)</h3><p className="hint">Huella {last.sha256}</p><table className="table"><tbody>{last.findings.map((f, i) => <tr key={i}><td>{f.severity}</td><td>{f.title}</td><td>{f.detail}</td><td>{f.recommendation}</td></tr>)}</tbody></table></div>}
  </Page>;
}
