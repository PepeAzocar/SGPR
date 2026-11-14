import { OrgDeleteDialog, type OrgKind } from './OrgObjectDialogs';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError } from '../api/client';
import { downloadListPdf } from '../lib/listPdf';
import { Modal } from './Modal';
import { MaintainerAuditPanel, type AuditRow } from './MaintainerAuditPanel';

export type FieldType = 'text' | 'textarea' | 'date' | 'select' | 'number' | 'boolean';

export interface FieldOptionSource {
  resource: string;
  labelKey?: string; // default 'name'
}

export interface FieldConfig {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  maxLength?: number;
  options?: FieldOptionSource;
  staticOptions?: { value: string; label: string }[];
}

export interface ColumnConfig {
  key: string;
  label: string;
  render?: (row: any) => ReactNode;
  format?: (value: unknown, row: any) => string;
}

export interface OrgMaintainerConfig {
  title: string;
  resource: string;
  columns: ColumnConfig[];
  fields: FieldConfig[];
  canWrite: boolean;
  rowLabel?: (row: any) => string;
  /** ORG-DEL: tipo de objeto de la estructura; «Eliminar» abre el análisis de impacto con alternativas. */
  orgKind?: OrgKind;
  /** Entidad del historial común (MasterDataHistory): habilita «Historial». */
  historyEntity?: string;
  /** Recurso de listado cuando difiere del de escritura (p. ej. con filtros). */
  listResource?: string;
}

const STATUS_OPTIONS = [
  { value: 'ACTIVE', label: 'Activo' },
  { value: 'INACTIVE', label: 'Inactivo' },
];

function getPath(obj: any, path: string): any {
  return path.split('.').reduce((acc, key) => (acc == null ? acc : acc[key]), obj);
}

function cellText(col: ColumnConfig, row: any): string {
  const value = getPath(row, col.key);
  if (col.format) return col.format(value, row);
  if (value == null || value === '') return '-';
  return String(value);
}

/** Opciones de los campos de selección (cargadas desde sus recursos); `reload` las refresca. */
export function useFieldOptions(fields: FieldConfig[]) {
  const [cache, setCache] = useState<Record<string, any[]>>({});
  const reload = () => {
    const optionFields = fields.filter((f) => f.options);
    if (optionFields.length > 0) {
      Promise.all(optionFields.map((f) => api.get<any[]>(f.options!.resource).then((data) => [f.key, data] as const)))
        .then((entries) => setCache(Object.fromEntries(entries)))
        .catch(() => {});
    }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(reload, [fields.map((f) => f.options?.resource ?? '').join('|')]);
  return { cache, reload };
}

export function blankForm(fields: FieldConfig[], defaults: Record<string, string> = {}): Record<string, string> {
  const initial: Record<string, string> = {};
  fields.forEach((f) => {
    if (f.key === 'status') initial[f.key] = 'ACTIVE';
    else if (f.type === 'boolean') initial[f.key] = 'true';
    else if (f.key === 'effectiveFrom') initial[f.key] = new Date().toLocaleDateString('en-CA'); // fecha local (AAAA-MM-DD)
    else initial[f.key] = '';
  });
  return { ...initial, ...defaults };
}

/** Cuerpo de la solicitud con las mismas reglas en el mantenedor y en la creación rápida. */
export function buildPayload(fields: FieldConfig[], form: Record<string, string>): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const f of fields) {
    const raw = form[f.key];
    if (raw === '' || raw === undefined) payload[f.key] = undefined;
    else if (f.type === 'number') payload[f.key] = Number(raw);
    else if (f.type === 'boolean') payload[f.key] = raw === 'true';
    else payload[f.key] = raw;
  }
  return payload;
}

/** Campos del formulario (mismo diseño y validaciones de navegador que el mantenedor). */
export function MaintainerFields({ fields, form, setForm, options }: { fields: FieldConfig[]; form: Record<string, string>; setForm: (f: Record<string, string>) => void; options: Record<string, any[]> }) {
  return (
    <>
      {fields.map((f) => (
        <label key={f.key}>
          {f.label}{f.required ? ' *' : ''}
          {f.type === 'select' || f.type === 'boolean' ? (
            <select required={f.required} value={form[f.key] ?? ''} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}>
              {f.type === 'select' && <option value="">-- Seleccionar --</option>}
              {(f.type === 'boolean'
                ? [{ value: 'true', label: 'Activo' }, { value: 'false', label: 'Inactivo' }]
                : (f.staticOptions ?? (options[f.key] ?? []).map((o) => ({ value: o.id, label: o.code && f.options?.labelKey !== 'code' ? `${o.code} · ${o[f.options?.labelKey ?? 'name']}` : o[f.options?.labelKey ?? 'name'] })))
              ).map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
            </select>
          ) : f.type === 'textarea' ? (
            <textarea value={form[f.key] ?? ''} maxLength={f.maxLength} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />
          ) : (
            <input
              type={f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text'}
              step={f.type === 'number' ? 'any' : undefined}
              required={f.required}
              maxLength={f.maxLength}
              value={form[f.key] ?? ''}
              onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
            />
          )}
        </label>
      ))}
    </>
  );
}

type HistoryRow = { id: string; action: string; changes: Record<string, unknown> | null; performedBy: string | null; performedAt: string };
const ACTIONS: Record<string, string> = { CREACION: 'Creación', MODIFICACION: 'Modificación', DESACTIVACION: 'Desactivación', REACTIVACION: 'Reactivación', ELIMINACION: 'Eliminación', ESTADO_INICIAL: 'Estado inicial' };
const changeText = (h: HistoryRow) => {
  if (!h.changes) return '—';
  if (h.action === 'MODIFICACION' || h.action === 'DESACTIVACION' || h.action === 'REACTIVACION')
    return Object.entries(h.changes).map(([k, v]) => { const c = v as { de: unknown; a: unknown }; return `${k}: ${JSON.stringify(c.de)} → ${JSON.stringify(c.a)}`; }).join(' · ');
  return Object.entries(h.changes).filter(([, v]) => v !== null && v !== '').map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join(' · ');
};

/** Historial común de un registro maestro. */
export function HistoryTable({ entity, id }: { entity: string; id: string }) {
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  useEffect(() => { api.get<HistoryRow[]>(`/master-data-history/${entity}/${id}`).then(setRows).catch(() => setRows([])); }, [entity, id]);
  if (!rows) return <p className="hint">Cargando historial…</p>;
  return (
    <table className="table">
      <thead><tr><th>Fecha</th><th>Acción</th><th>Usuario</th><th>Cambios</th></tr></thead>
      <tbody>
        {rows.map((h) => <tr key={h.id}><td>{new Date(h.performedAt).toLocaleString('es-CL')}</td><td>{ACTIONS[h.action] ?? h.action}</td><td>{h.performedBy ?? '—'}</td><td><small>{changeText(h)}</small></td></tr>)}
        {!rows.length && <tr><td colSpan={4} className="empty">Sin historial registrado.</td></tr>}
      </tbody>
    </table>
  );
}

export function OrgMaintainerPage({ title, resource, columns, fields, canWrite, rowLabel, historyEntity, listResource, orgKind }: OrgMaintainerConfig) {
  const [orgDelete, setOrgDelete] = useState<string | null>(null);
  const [items, setItems] = useState<any[]>([]);
  const { cache: optionsCache } = useFieldOptions(fields);
  const [editing, setEditing] = useState<any | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState<any | null>(null);
  const [auditItems, setAuditItems] = useState<AuditRow[] | null>(null);
  const [detail, setDetail] = useState<any | null>(null);
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [stateFilter, setStateFilter] = useState('');
  const [audited, setAudited] = useState(false);
  const hasStatus = fields.some((f) => f.key === 'status');
  const hasIsActive = fields.some((f) => f.key === 'isActive');
  const isEnabled = (row: any) => (hasStatus ? row.status === 'ACTIVE' : row.isActive === true);
  const canToggle = hasStatus || hasIsActive;
  const label = (row: any): string => (rowLabel ? rowLabel(row) : (row.name ?? row.title ?? row.id));
  const reasonHeader = (text: string): Record<string, string> => (text.trim() ? { 'X-Change-Reason': encodeURIComponent(text.trim()) } : {});
  const shown = items.filter((row) => {
    if (stateFilter && String(isEnabled(row)) !== stateFilter) return false;
    const q = search.trim().toLowerCase();
    return !q || columns.some((c) => cellText(c, row).toLowerCase().includes(q));
  });
  useEffect(() => {
    if (historyEntity) return;
    api.get<string[]>('/maintainer-audit/resources').then((r) => setAudited(r.includes(resource.replace(/^\//, '')))).catch(() => setAudited(false));
  }, [resource, historyEntity]);
  const showHistory = !!historyEntity || audited;
  async function openHistory(row: any) {
    setHistory(row); setAuditItems(null);
    if (historyEntity) return;
    try { setAuditItems(await api.get<AuditRow[]>(`/maintainer-audit/${resource.replace(/^\//, '')}/${row.id}`)); }
    catch (err) { setAuditItems([]); setError(err instanceof ApiError ? err.message : 'No se pudo cargar el historial'); }
  }

  async function load() {
    setItems(await api.get<any[]>(listResource ?? resource));
  }

  useEffect(() => {
    load().catch((err) => setError(err instanceof ApiError ? err.message : 'Error al cargar'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resource, listResource]);

  function openCreate() {
    setForm(blankForm(fields));
    setEditing({});
  }

  function openEdit(row: any) {
    const initial: Record<string, string> = {};
    fields.forEach((f) => {
      const v = getPath(row, f.key);
      initial[f.key] = f.type === 'date' && v ? String(v).slice(0, 10) : v == null ? '' : String(v);
    });
    setForm(initial);
    setEditing(row);
  }

  function closeForm() {
    setEditing(null);
    setForm({});
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSaving(true);
    const payload = buildPayload(fields, form);
    if (form.effectiveFrom && form.effectiveTo && form.effectiveTo < form.effectiveFrom) {
      setError('«Vigencia hasta» no puede ser anterior a «Vigencia desde»');
      setSaving(false);
      return;
    }
    // Al editar, un campo vaciado se envía como null para que realmente se borre (p. ej. «Vigencia hasta»).
    if (editing?.id) for (const f of fields) if (form[f.key] === '' && getPath(editing, f.key) != null) payload[f.key] = null;
    try {
      if (editing?.id) {
        await api.patch(`${resource}/${editing.id}`, payload, reasonHeader(reason));
      } else {
        await api.post(resource, payload);
      }
      setNotice(editing?.id ? 'Cambios guardados.' : 'Registro creado.');
      closeForm();
      setReason('');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar el registro');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(row: any) {
    if (orgKind) { setOrgDelete(row.id); return; }
    if (!window.confirm(`¿Eliminar "${label(row)}"? Solo es posible si no tiene relaciones; en caso contrario, desactívelo.`)) return;
    const why = audited ? window.prompt('Motivo de la eliminación') : '';
    if (why === null) return;
    setError(null);
    setNotice(null);
    try {
      await api.delete(`${resource}/${row.id}`, undefined, reasonHeader(why));
      setNotice('Registro eliminado.');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo eliminar el registro');
    }
  }

  async function handleDeactivate(row: any) {
    const enabled = isEnabled(row);
    const verb = enabled ? 'Desactivar' : 'Reactivar';
    if (!window.confirm(`¿${verb} "${label(row)}"? Se conserva con su historial y relaciones.`)) return;
    const why = audited ? window.prompt(`Motivo: ${verb.toLowerCase()}`) : '';
    if (why === null) return;
    setError(null);
    setNotice(null);
    try {
      await api.patch(`${resource}/${row.id}`, hasStatus ? { status: enabled ? 'INACTIVE' : 'ACTIVE' } : { isActive: !enabled }, reasonHeader(why));
      setNotice(enabled ? 'Registro desactivado.' : 'Registro reactivado.');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo cambiar el estado del registro');
    }
  }

  function handlePdf() {
    downloadListPdf(
      title,
      columns.map((c) => ({ header: c.label, accessor: (row: unknown) => cellText(c, row) })),
      items,
    );
  }

  return (
    <div>
      <div className="page-header">
        <h1>{title}</h1>
        <div className="row-actions">
          <button onClick={handlePdf}>Generar PDF</button>
          {canWrite && <button onClick={openCreate}>Agregar</button>}
        </div>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="success" role="status">{notice}</p>}
      <div className="row-actions">
        <label>Buscar <input type="search" aria-label="Buscar" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
        {canToggle && <label>Estado <select aria-label="Filtrar por estado" value={stateFilter} onChange={(e) => setStateFilter(e.target.value)}><option value="">Todos</option><option value="true">Activos</option><option value="false">Inactivos</option></select></label>}
      </div>

      {editing && canWrite && (
        <form className="card form-grid" onSubmit={handleSubmit}>
          <MaintainerFields fields={fields} form={form} setForm={setForm} options={optionsCache} />
          {editing.id && audited && <label>Motivo del cambio<input maxLength={500} required minLength={10} value={reason} onChange={(e) => setReason(e.target.value)} /></label>}
          <div className="form-actions row-actions">
            <button type="submit" disabled={saving}>
              {editing.id ? 'Guardar cambios' : 'Crear'}
            </button>
            <button type="button" onClick={closeForm} disabled={saving}>
              Cancelar
            </button>
          </div>
        </form>
      )}

      <table className="table">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key}>{c.label}</th>
            ))}
            <th>Acciones</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => (
            <tr key={row.id}>
              {columns.map((c) => (
                <td key={c.key}>{c.render ? c.render(row) : cellText(c, row)}</td>
              ))}
              {(
                <td className="row-actions">
                  <button onClick={() => setDetail(row)}>Ver</button>
                  {canWrite && <button onClick={() => openEdit(row)}>Editar</button>}
                  {canWrite && canToggle && <button onClick={() => handleDeactivate(row)}>{isEnabled(row) ? 'Desactivar' : 'Reactivar'}</button>}
                  {showHistory && <button onClick={() => void openHistory(row)}>Historial</button>}
                  {canWrite && (
                    <button className="danger-btn" onClick={() => handleDelete(row)}>
                      Eliminar
                    </button>
                  )}
                </td>
              )}
            </tr>
          ))}
          {shown.length === 0 && (
            <tr>
              <td className="empty" colSpan={columns.length + 1}>
                Sin registros.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {orgDelete && orgKind && <OrgDeleteDialog kind={orgKind} id={orgDelete} onClose={() => setOrgDelete(null)} onDone={(m) => { setOrgDelete(null); setError(null); setNotice(m); void load(); }} />}
      {history && historyEntity && (
        <Modal title={`Historial · ${rowLabel ? rowLabel(history) : `${history.code ?? ''} ${history.name ?? ''}`}`} onClose={() => setHistory(null)}>
          <HistoryTable entity={historyEntity} id={history.id} />
        </Modal>
      )}
      {history && !historyEntity && (
        <Modal title={`Historial · ${label(history)}`} onClose={() => setHistory(null)}>
          {auditItems === null ? <p className="hint">Cargando historial…</p> : <MaintainerAuditPanel title={label(history)} items={auditItems} fields={Object.fromEntries(fields.map((f) => [f.key, f.label]))} onClose={() => setHistory(null)} />}
        </Modal>
      )}
      {detail && (
        <Modal title={`Detalle · ${label(detail)}`} onClose={() => setDetail(null)}>
          <dl className="compact">{columns.map((c) => <div key={c.key}><dt>{c.label}</dt><dd>{cellText(c, detail)}</dd></div>)}</dl>
        </Modal>
      )}
    </div>
  );
}

export { STATUS_OPTIONS };
