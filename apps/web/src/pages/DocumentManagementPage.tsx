import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import { EmployeeFileTab, type DocRow } from '../components/EmployeeFileTab';
import { DOCUMENT_MANAGEMENT } from '../navigation/documentModules';
import { fmtDate, fmtDateTime, label, useCan } from '../lib/documentFiles';

/** Gestión de Personas → Gestión Documental (GPR-GD). */
export function DocumentManagementPage({ view }: { view: string }) {
  const title = DOCUMENT_MANAGEMENT.options.find((o) => o.view === view)?.label ?? 'Gestión Documental';
  return (
    <div>
      <p className="hint" aria-label="Ubicación">GESTIÓN DOCUMENTAL &gt; {title.toUpperCase()}</p>
      <div className="page-header"><h1>{title}</h1></div>
      {view === 'files' && <FilesView />}
      {view === 'documents' && <DocumentsView />}
      {view === 'categories' && <CategoriesView />}
      {view === 'pending' && <PendingView />}
      {view === 'history' && <HistoryView />}
    </div>
  );
}

function useLoad<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = async () => {
    if (!path) return;
    setError(null);
    try { setData(await api.get<T>(path)); } catch (e) { setError(e instanceof ApiError ? e.message : 'No se pudo cargar'); }
  };
  useEffect(() => { void reload(); }, [path, ...deps]); // eslint-disable-line react-hooks/exhaustive-deps
  return { data, error, reload };
}

function FilesView() {
  const [q, setQ] = useState('');
  const [employeeId, setEmployeeId] = useState<string | null>(null);
  const { data: employees } = useLoad<Array<{ id: string; rut: string | null; firstName: string; lastName: string }>>('/employees');
  const list = (employees ?? []).filter((e) => `${e.firstName} ${e.lastName} ${e.rut ?? ''}`.toLowerCase().includes(q.toLowerCase())).slice(0, 50);
  return (
    <div className="card">
      <div className="form-grid">
        <label>Buscar colaborador<input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nombre o RUT" /></label>
        <label>Colaborador<select value={employeeId ?? ''} onChange={(e) => setEmployeeId(e.target.value || null)}><option value="">—</option>{list.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName} {e.rut ?? ''}</option>)}</select></label>
      </div>
      {employeeId ? <EmployeeFileTab employeeId={employeeId} /> : <p className="hint">Seleccione un colaborador para abrir su Expediente Digital (también disponible en Ficha Persona → Expediente Digital).</p>}
    </div>
  );
}

function DocumentsView() {
  const [filters, setFilters] = useState({ q: '', status: '', documentKind: '', simulations: 'false' });
  const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v) as Array<[string, string]>).toString();
  const { data, error } = useLoad<{ total: number; items: DocRow[] }>(`/document-management/documents?${qs}`, [qs]);
  const { data: templates } = useLoad<Array<{ id: string; code: string; name: string; documentType: string; template: { code: string; name: string; versions: Array<{ versionNumber: number }> } }>>('/document-management/templates');
  return (<>
    <div className="card">
      {error && <div className="alert alert-error">{error}</div>}
      <div className="form-grid">
        <label>Buscar<input value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} placeholder="N.º, título, RUT o nombre" /></label>
        <label>Estado<select value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}><option value="">Todos</option>{['BORRADOR', 'VIGENTE', 'VENCIDO', 'ANULADO'].map((s) => <option key={s} value={s}>{label(s)}</option>)}</select></label>
        <label>Clase<select value={filters.documentKind} onChange={(e) => setFilters({ ...filters, documentKind: e.target.value })}><option value="">Todas</option>{['CONTRATO', 'ANEXO', 'LIQUIDACION_REGULAR', 'LIQUIDACION_CORRECCION', 'OTRO'].map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
        <label>Tipo<select value={filters.simulations} onChange={(e) => setFilters({ ...filters, simulations: e.target.value })}><option value="false">Oficiales y generales</option><option value="true">Simulaciones (sin validez)</option></select></label>
      </div>
      <p className="hint">{data?.total ?? 0} documento(s)</p>
      <table className="table">
        <thead><tr><th>N.º</th><th>Colaborador</th><th>Categoría</th><th>Título</th><th>Empresa</th><th>Estado</th><th>Versión</th><th>Vigencia</th></tr></thead>
        <tbody>{(data?.items ?? []).map((d) => (
          <tr key={d.id}><td>{d.number}</td><td>{d.employee ? <Link to={`/employees/${d.employee.id}`}>{d.employee.firstName} {d.employee.lastName}</Link> : '—'}</td>
            <td>{d.category.name}</td><td>{d.title}</td><td>{d.legalEntity.name}</td><td>{label(d.effectiveStatus)}</td><td>v{d.currentVersionNumber}</td><td>{fmtDate(d.validFrom)} → {fmtDate(d.validTo)}</td></tr>
        ))}</tbody>
      </table>
    </div>
    <div className="card" style={{ marginTop: 12 }}>
      <h3>Plantillas</h3>
      <p className="hint">GPR-GD reutiliza las plantillas y matrices del módulo de contratos (mantenedor en <Link to="/contract-documents">Documentos contractuales</Link>). Desde el Expediente Digital se generan en PDF.</p>
      <table className="table"><thead><tr><th>Matriz</th><th>Nombre</th><th>Tipo</th><th>Plantilla</th><th>Versión publicada</th></tr></thead>
        <tbody>{(templates ?? []).map((t) => <tr key={t.id}><td>{t.code}</td><td>{t.name}</td><td>{t.documentType}</td><td>{t.template.code}</td><td>{t.template.versions[0]?.versionNumber ?? '—'}</td></tr>)}</tbody></table>
    </div>
  </>);
}

interface CategoryRow { id: string; code: string; name: string; documentKind: string; isOfficial: boolean; signaturePolicy: string; deliveryRequired: boolean; allowUpload: boolean; sensitive: boolean; retentionYears: number | null; active: boolean; legalEntity: { name: string } | null; laborRegime: { name: string } | null }
function CategoriesView() {
  const can = useCan();
  const { data, error, reload } = useLoad<CategoryRow[]>('/document-management/categories?all=true');
  const { data: entities } = useLoad<Array<{ id: string; name: string }>>('/legal-entities');
  const { data: regimes } = useLoad<Array<{ id: string; name: string }>>('/labor-regimes');
  const [msg, setMsg] = useState<string | null>(null);
  const [form, setForm] = useState({ code: '', name: '', documentKind: '', legalEntityId: '', laborRegimeId: '', isOfficial: false, signaturePolicy: 'NO_REQUIERE', deliveryRequired: false, allowUpload: true, sensitive: false });
  const save = async () => {
    setMsg(null);
    try { await api.post('/document-management/categories', { ...form, legalEntityId: form.legalEntityId || undefined, laborRegimeId: form.laborRegimeId || undefined }); setMsg('Categoría creada'); await reload(); } catch (e) { setMsg(e instanceof ApiError ? e.message : 'Error'); }
  };
  const toggle = async (c: CategoryRow) => { try { await api.patch(`/document-management/categories/${c.id}`, { active: !c.active }); await reload(); } catch (e) { setMsg(e instanceof ApiError ? e.message : 'Error'); } };
  return (
    <div className="card">
      {(error || msg) && <div className="alert">{error ?? msg}</div>}
      <table className="table">
        <thead><tr><th>Código</th><th>Nombre</th><th>Clase</th><th>Empresa</th><th>Régimen</th><th>Oficial</th><th>Firma</th><th>Entrega</th><th>Carga manual</th><th>Activa</th><th /></tr></thead>
        <tbody>{(data ?? []).map((c) => (
          <tr key={c.id}><td>{c.code}</td><td>{c.name}</td><td>{c.documentKind}</td><td>{c.legalEntity?.name ?? 'Todas'}</td><td>{c.laborRegime?.name ?? 'Todos'}</td><td>{c.isOfficial ? 'Sí' : 'No'}</td><td>{c.signaturePolicy}</td><td>{c.deliveryRequired ? 'Requerida' : '—'}</td><td>{c.allowUpload ? 'Sí' : 'No'}</td><td>{c.active ? 'Sí' : 'No'}</td>
            <td>{can('documents.config') && <button className="btn btn-sm" onClick={() => void toggle(c)}>{c.active ? 'Desactivar' : 'Activar'}</button>}</td></tr>
        ))}</tbody>
      </table>
      {can('documents.config') && (<>
        <h3>Nueva categoría</h3>
        <div className="form-grid">
          <label>Código<input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} /></label>
          <label>Nombre<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label>Clase documental<input value={form.documentKind} onChange={(e) => setForm({ ...form, documentKind: e.target.value })} placeholder="Ej.: CERTIFICADO, FINIQUITO, CARTA_AVISO" /></label>
          <label>Empresa<select value={form.legalEntityId} onChange={(e) => setForm({ ...form, legalEntityId: e.target.value })}><option value="">Todas</option>{(entities ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <label>Régimen jurídico<select value={form.laborRegimeId} onChange={(e) => setForm({ ...form, laborRegimeId: e.target.value })}><option value="">Todos</option>{(regimes ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <label>Firma<select value={form.signaturePolicy} onChange={(e) => setForm({ ...form, signaturePolicy: e.target.value })}><option value="NO_REQUIERE">No requiere</option><option value="OPCIONAL">Opcional</option><option value="OBLIGATORIA">Obligatoria</option></select></label>
          <label><input type="checkbox" checked={form.isOfficial} onChange={(e) => setForm({ ...form, isOfficial: e.target.checked })} /> Documento oficial</label>
          <label><input type="checkbox" checked={form.deliveryRequired} onChange={(e) => setForm({ ...form, deliveryRequired: e.target.checked })} /> Requiere entrega</label>
          <label><input type="checkbox" checked={form.allowUpload} onChange={(e) => setForm({ ...form, allowUpload: e.target.checked })} /> Admite carga manual</label>
          <label><input type="checkbox" checked={form.sensitive} onChange={(e) => setForm({ ...form, sensitive: e.target.checked })} /> Sensible</label>
        </div>
        <button className="btn btn-primary btn-sm" onClick={() => void save()}>Crear categoría</button>
      </>)}
    </div>
  );
}

function PendingView() {
  const { data, error } = useLoad<Record<'borradores' | 'vencidos' | 'sinRecepcion' | 'sinFirma', Array<DocRow & { pendingReason: string; employee: { id: string; firstName: string; lastName: string } }>>>('/document-management/documents/pending');
  const groups: Array<[keyof NonNullable<typeof data>, string]> = [['sinFirma', 'Firma obligatoria pendiente'], ['sinRecepcion', 'Entrega sin acuse de recepción'], ['borradores', 'Borradores'], ['vencidos', 'Vigencia terminada']];
  return (
    <div className="card">
      {error && <div className="alert alert-error">{error}</div>}
      {groups.map(([k, title]) => (
        <div key={k}>
          <h3>{title} ({data?.[k]?.length ?? 0})</h3>
          <table className="table"><thead><tr><th>N.º</th><th>Colaborador</th><th>Categoría</th><th>Título</th><th>Empresa</th></tr></thead>
            <tbody>{(data?.[k] ?? []).map((d) => <tr key={d.id}><td>{d.number}</td><td><Link to={`/employees/${d.employee.id}`}>{d.employee.firstName} {d.employee.lastName}</Link></td><td>{d.category.name}</td><td>{d.title}</td><td>{d.legalEntity.name}</td></tr>)}</tbody></table>
        </div>
      ))}
    </div>
  );
}

function HistoryView() {
  const [action, setAction] = useState('');
  const { data, error } = useLoad<Array<{ id: string; action: string; performedBy: string | null; performedAt: string; documentId: string | null; employeeId: string | null; detail: unknown }>>(`/document-management/history?limit=300${action ? `&action=${action}` : ''}`, [action]);
  const actions = ['CREACION', 'CONSULTA', 'CONSULTA_EXPEDIENTE', 'DESCARGA', 'NUEVA_VERSION', 'MODIFICACION', 'ANULACION', 'EMISION', 'ENTREGA', 'RECEPCION', 'CONSENTIMIENTO', 'SOLICITUD_FIRMA', 'SINCRONIZACION', 'VERIFICACION_INTEGRIDAD', 'INTEGRIDAD_FALLIDA'];
  return (
    <div className="card">
      {error && <div className="alert alert-error">{error}</div>}
      <label>Acción <select value={action} onChange={(e) => setAction(e.target.value)}><option value="">Todas</option>{actions.map((a) => <option key={a} value={a}>{a}</option>)}</select></label>
      <table className="table"><thead><tr><th>Fecha</th><th>Acción</th><th>Usuario</th><th>Documento</th><th>Detalle</th></tr></thead>
        <tbody>{(data ?? []).map((h) => <tr key={h.id}><td>{fmtDateTime(h.performedAt)}</td><td>{h.action}</td><td>{h.performedBy ?? '—'}</td><td>{h.documentId ?? '—'}</td><td><code style={{ fontSize: 11 }}>{h.detail ? JSON.stringify(h.detail).slice(0, 200) : ''}</code></td></tr>)}</tbody></table>
    </div>
  );
}
