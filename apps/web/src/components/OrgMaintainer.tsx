import { OrgDeleteDialog, type OrgKind } from './OrgObjectDialogs';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError } from '../api/client';
import { downloadListPdf } from '../lib/listPdf';
import { detailColumns } from '../lib/maintainerReport';
import { activeCompanyName } from '../lib/reportCompany';
import { Modal } from './Modal';
import { MaintainerAuditPanel, type AuditRow } from './MaintainerAuditPanel';
import { downloadBase64, loadRegistry, useMaintainerFor } from '../api/masterData';
import { MasterDataImportModal } from './MasterDataImport';

export type FieldType = 'text' | 'textarea' | 'date' | 'select' | 'number' | 'boolean' | 'multiselect';

export interface FieldOptionSource {
  resource: string;
  labelKey?: string; // default 'name'
  /** POS-04: propiedad que se guarda como valor (por defecto 'id'; p. ej. 'code' para referencias por código). */
  valueKey?: string;
}

export interface FieldConfig {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  maxLength?: number;
  options?: FieldOptionSource;
  staticOptions?: { value: string; label: string }[];
  /**
   * DOC-19070: al elegir una opción de este select, agrega a `target` (multiselect) los ids de la lista
   * `option.attributes[attribute]` (p. ej. las competencias de un perfil). Solo suma: no quita lo ya marcado.
   */
  fills?: { target: string; attribute: string; hint?: string };
  /** POS-04: ofrece solo los elementos comunes o de la empresa elegida en el formulario (campo legalEntityId). */
  scopeByEntity?: boolean;
  /** POS-04: opciones dependientes de otro campo del formulario (p. ej. regiones del país elegido: { field: 'paisId', prop: 'countryId' }). */
  filterBy?: { field: string; prop: string };
  /** POS-04: alto inicial del área de texto (filas); siempre ampliable y con ajuste de línea. */
  rows?: number;
}

/** Contexto que recibe el complemento de un campo («+ Nuevo» / «Ver» de catálogos auxiliares). */
export type FieldAddon = (f: FieldConfig, form: Record<string, string>, setForm: (f: Record<string, string>) => void, reload: () => void, options: Record<string, any[]>) => ReactNode;

/** Ids que aporta la opción elegida (attributes[attribute] = [{ id }]). */
export function fillIds(option: any, attribute: string): string[] {
  const list = option?.attributes?.[attribute];
  return Array.isArray(list) ? list.map((x: { id?: unknown }) => (typeof x?.id === 'string' ? x.id : '')).filter(Boolean) : [];
}

/**
 * POS-04: al REEMPLAZAR la opción (p. ej. otro perfil de competencias) se quitan los elementos aportados por la
 * opción anterior y se agregan los de la nueva; los agregados manualmente (no aportados por la anterior) se conservan.
 */
export function replaceIds(current: string, previous: string[], next: string[]): string {
  const prev = new Set(previous);
  const kept = (current ? current.split(',').filter(Boolean) : []).filter((id) => !prev.has(id));
  return mergeIds(kept.join(','), next);
}

/** Une los ids aportados a la selección actual (formato "a,b,c"), sin duplicar ni quitar. */
export function mergeIds(current: string, add: string[]): string {
  const sel = current ? current.split(',').filter(Boolean) : [];
  return [...sel, ...add.filter((id) => !sel.includes(id))].join(',');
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
  /** POS-04: valores del formulario que no son columnas directas (p. ej. claves dentro de `attributes`). */
  toForm?: (row: any) => Record<string, string>;
  /** POS-04: ajusta el cuerpo antes de enviarlo (p. ej. reagrupa campos en `attributes`). */
  toPayload?: (payload: Record<string, unknown>, form: Record<string, string>, row: any | null, options: Record<string, any[]>) => Record<string, unknown>;
  /** POS-04: complemento junto a un campo (accesos «+ Nuevo» / «Ver» a catálogos auxiliares). */
  fieldAddon?: FieldAddon;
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
  // Columnas calculadas (solo `render`): si el resultado es texto, se usa (PDF, búsqueda y orden).
  if (value == null && col.render) { const r = col.render(row); if (typeof r === 'string' || typeof r === 'number') return String(r); }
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
    // MNT-01b: selección múltiple (ids separados por coma); vacía = lista vacía (quita todas las asociaciones).
    if (f.type === 'multiselect') payload[f.key] = raw ? raw.split(',').filter(Boolean) : raw === '' ? [] : undefined;
    else if (raw === '' || raw === undefined) payload[f.key] = undefined;
    else if (f.type === 'number') payload[f.key] = Number(raw);
    else if (f.type === 'boolean') payload[f.key] = raw === 'true';
    else payload[f.key] = raw;
  }
  return payload;
}

/**
 * MNT-01b: selección estructurada de elementos de un catálogo (casillas). Los elementos inactivos no se ofrecen para
 * nuevas asignaciones, pero los ya asociados se muestran y se conservan.
 */
function MultiCatalog({ value, items, label, onChange, origin }: { value: string; items: any[]; label: string; onChange: (v: string) => void; origin?: { ids: Set<string>; label: string } }) {
  const sel = value ? value.split(',').filter(Boolean) : [];
  const [q, setQ] = useState('');
  const byId = new Map(items.map((o) => [o.id, o]));
  const shown = items.filter((o) => (o.status === 'ACTIVE' || sel.includes(o.id)) && (!q.trim() || `${o.code ?? ''} ${o.name ?? ''}`.toLowerCase().includes(q.trim().toLowerCase())));
  const toggle = (id: string) => onChange((sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]).join(','));
  return (
    <span style={{ display: 'grid', gap: 4 }}>
      <input type="search" aria-label={`Buscar en ${label}`} placeholder="Buscar…" value={q} onChange={(e) => setQ(e.target.value)} />
      <span role="group" aria-label={label} style={{ maxHeight: 140, overflow: 'auto', border: '1px solid var(--border, #ddd)', borderRadius: 4, padding: 4 }}>
        {shown.map((o) => (
          <label key={o.id} style={{ display: 'block', fontWeight: 'normal' }}>
            <input type="checkbox" checked={sel.includes(o.id)} onChange={() => toggle(o.id)} /> {o.code ? `${o.code} · ` : ''}{o.name}{o.status !== 'ACTIVE' ? ' (inactivo, se conserva)' : ''}
          </label>
        ))}
        {!shown.length && <small className="hint">Sin elementos en el catálogo.</small>}
      </span>
      <small className="hint">{sel.length} seleccionado(s)</small>
      {sel.length > 0 && (
        <span role="list" aria-label={`${label}: seleccionados`} style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {sel.map((id) => { const o = byId.get(id); const src = origin ? (origin.ids.has(id) ? `del ${origin.label.toLowerCase()}` : 'agregada manualmente') : null; return (
            <span role="listitem" key={id} className="badge" style={{ display: 'inline-flex', gap: 4, alignItems: 'center', fontWeight: 'normal' }} title={src ?? undefined}>
              {o ? `${o.code ?? ''} ${o.name ?? ''}`.trim() : id}{src ? <em style={{ opacity: 0.75 }}> · {src}</em> : null}
              <button type="button" className="btn-link" aria-label={`Quitar ${o?.code ?? id}`} onClick={() => onChange(sel.filter((x) => x !== id).join(','))}>×</button>
            </span>); })}
        </span>
      )}
    </span>
  );
}

/** Campos del formulario (mismo diseño y validaciones de navegador que el mantenedor). */
export function MaintainerFields({ fields, form, setForm, options, addon, reload }: { fields: FieldConfig[]; form: Record<string, string>; setForm: (f: Record<string, string>) => void; options: Record<string, any[]>; addon?: FieldAddon; reload?: () => void }) {
  // POS-04: origen de cada elemento de una selección múltiple alimentada por otra opción (p. ej. competencias del perfil).
  const originOf = (target: string) => {
    const src = fields.find((x) => x.fills?.target === target);
    if (!src?.fills || !form[src.key]) return undefined;
    return { ids: new Set(fillIds((options[src.key] ?? []).find((o) => o.id === form[src.key]), src.fills.attribute)), label: src.label };
  };
  return (
    <>
      {fields.map((f) => {
        const extra = addon?.(f, form, setForm, reload ?? (() => {}), options);
        const control = f.type === 'multiselect' ? (
            <MultiCatalog value={form[f.key] ?? ''} items={scoped(f, form, options[f.key] ?? [])} label={f.label} origin={originOf(f.key)} onChange={(v) => setForm({ ...form, [f.key]: v })} />
          ) : f.type === 'select' || f.type === 'boolean' ? (
            <select required={f.required} style={extra ? { flex: '1 1 0', minWidth: 0, width: 'auto' } : undefined} value={form[f.key] ?? ''} onChange={(e) => {
              const next = { ...form, [f.key]: e.target.value };
              if (f.fills) {
                const list = options[f.key] ?? [];
                const prev = fillIds(list.find((o) => o.id === form[f.key]), f.fills.attribute);
                const add = e.target.value ? fillIds(list.find((o) => o.id === e.target.value), f.fills.attribute) : [];
                if (prev.length || add.length) next[f.fills.target] = replaceIds(form[f.fills.target] ?? '', prev, add);
              }
              setForm(next);
            }}>
              {f.type === 'select' && <option value="">-- Seleccionar --</option>}
              {(f.type === 'boolean'
                ? [{ value: 'true', label: 'Activo' }, { value: 'false', label: 'Inactivo' }]
                : (f.staticOptions ?? scoped(f, form, options[f.key] ?? []).map((o) => ({ value: o[f.options?.valueKey ?? 'id'], label: o.code && f.options?.labelKey !== 'code' ? `${o.code} · ${o[f.options?.labelKey ?? 'name']}` : o[f.options?.labelKey ?? 'name'] })))
              ).map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
            </select>
          ) : f.type === 'textarea' ? (
            <textarea rows={f.rows} style={{ resize: 'vertical', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }} value={form[f.key] ?? ''} maxLength={f.maxLength} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />
          ) : (
            <input
              type={f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text'}
              step={f.type === 'number' ? 'any' : undefined}
              required={f.required}
              maxLength={f.maxLength}
              value={form[f.key] ?? ''}
              onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
            />
          );
        return (
        <label key={f.key} style={f.type === 'textarea' || f.type === 'multiselect' ? { gridColumn: '1 / -1' } : undefined}>
          {f.label}{f.required ? ' *' : ''}
          {extra ? <span style={{ display: 'flex', gap: 4, minWidth: 0, alignItems: 'center' }}>{control}{extra}</span> : control}
          {f.type === 'select' && f.fills && (
            <small className="hint">{f.fills.hint ?? 'Al elegir una opción se agregan sus elementos asociados.'}
              {form[f.key] ? ` (${fillIds((options[f.key] ?? []).find((o) => o.id === form[f.key]), f.fills.attribute).length} asociados a la opción elegida)` : ''}</small>
          )}
        </label>
        );
      })}
    </>
  );
}

/** POS-04: con `scopeByEntity`, solo los elementos comunes o de la empresa del formulario (los ya elegidos se conservan). */
function scoped(f: FieldConfig, form: Record<string, string>, items: any[]): any[] {
  const sel = new Set((form[f.key] ?? '').split(',').filter(Boolean));
  const keep = (o: any) => sel.has(o[f.options?.valueKey ?? 'id']);
  let out = items;
  if (f.scopeByEntity && form.legalEntityId) out = out.filter((o) => !o.legalEntityId || o.legalEntityId === form.legalEntityId || keep(o));
  if (f.filterBy && form[f.filterBy.field]) out = out.filter((o) => o[f.filterBy!.prop] === form[f.filterBy!.field] || keep(o));
  return out;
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

type Dependencies = { eliminable: boolean; mensaje: string; bloqueos: Array<{ detalle: string }>; puedeDesactivar: boolean; codigo: string | null; nombre: string | null };
const PAGE_SIZES = [25, 50, 100];
const todayIso = () => new Date().toLocaleDateString('en-CA');
/** Vigencia de un registro respecto de hoy (sin fechas de vigencia: null). */
function validity(row: any): 'vigente' | 'futura' | 'vencida' | null {
  const from = row.effectiveFrom ?? row.validFrom ?? null, to = row.effectiveTo ?? row.validTo ?? null;
  if (!from && !to) return null;
  const t = todayIso();
  if (from && String(from).slice(0, 10) > t) return 'futura';
  if (to && String(to).slice(0, 10) < t) return 'vencida';
  return 'vigente';
}

export function OrgMaintainerPage({ title, resource, columns, fields, canWrite, rowLabel, historyEntity, listResource, orgKind, toForm, toPayload, fieldAddon }: OrgMaintainerConfig) {
  const [orgDelete, setOrgDelete] = useState<string | null>(null);
  // MNT-01: operaciones permitidas según la API (roles y permisos del endpoint oficial o permisos granulares).
  const { def: md } = useMaintainerFor(resource);
  const can = {
    create: md ? md.can.create : canWrite, update: md ? md.can.update : canWrite, status: md ? md.can.status : canWrite,
    delete: md ? md.can.delete : canWrite, import: !!md?.can.import, export: !!md?.can.export,
  };
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [validityFilter, setValidityFilter] = useState('');
  const [entityFilter, setEntityFilter] = useState('');
  const [entities, setEntities] = useState<Array<{ id: string; name: string }>>([]);
  const [importing, setImporting] = useState(false);
  const [deps, setDeps] = useState<{ row: any; data: Dependencies } | null>(null);
  const [ops, setOps] = useState<any[] | null>(null);
  const [items, setItems] = useState<any[]>([]);
  const { cache: optionsCache, reload: reloadOptions } = useFieldOptions(fields);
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
  const hasValidity = items.some((r) => 'effectiveFrom' in r || 'validFrom' in r);
  const hasEntity = items.some((r) => 'legalEntityId' in r);
  useEffect(() => { if (hasEntity) api.get<Array<{ id: string; name: string }>>('/legal-entities').then(setEntities).catch(() => setEntities([])); }, [hasEntity]);
  const filtered = items.filter((row) => {
    if (stateFilter && String(isEnabled(row)) !== stateFilter) return false;
    if (validityFilter && validity(row) !== validityFilter) return false;
    if (entityFilter === '__COMMON__' && row.legalEntityId) return false;
    if (entityFilter && entityFilter !== '__COMMON__' && row.legalEntityId !== entityFilter) return false;
    const q = search.trim().toLowerCase();
    return !q || columns.some((c) => cellText(c, row).toLowerCase().includes(q));
  });
  const sorted = sort ? [...filtered].sort((a, b) => {
    const col = columns.find((c) => c.key === sort.key)!;
    const va = getPath(a, col.key), vb = getPath(b, col.key);
    const na = typeof va === 'number' || (va !== null && va !== '' && !Number.isNaN(Number(va)) && typeof va !== 'boolean') ? Number(va) : null;
    const nb = typeof vb === 'number' || (vb !== null && vb !== '' && !Number.isNaN(Number(vb)) && typeof vb !== 'boolean') ? Number(vb) : null;
    if (na !== null && nb !== null) return (na - nb) * sort.dir;
    return cellText(col, a).localeCompare(cellText(col, b), 'es', { numeric: true }) * sort.dir;
  }) : filtered;
  const pages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const current = Math.min(page, pages - 1);
  const shown = sorted.slice(current * pageSize, current * pageSize + pageSize);
  useEffect(() => { setPage(0); }, [search, stateFilter, validityFilter, entityFilter, pageSize]);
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
    reloadOptions(); // AUT-01: los selectores muestran siempre los registros vigentes (creados en otra pantalla, ventana o importación)
    setForm(blankForm(fields));
    setEditing({});
  }

  function openEdit(row: any) {
    reloadOptions();
    const initial: Record<string, string> = {};
    fields.forEach((f) => {
      const v = getPath(row, f.key);
      initial[f.key] = f.type === 'multiselect' ? (Array.isArray(v) ? v.join(',') : '') : f.type === 'date' && v ? String(v).slice(0, 10) : v == null ? '' : String(v);
    });
    setForm({ ...initial, ...(toForm ? toForm(row) : {}) });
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
    let payload = buildPayload(fields, form);
    if (form.effectiveFrom && form.effectiveTo && form.effectiveTo < form.effectiveFrom) {
      setError('«Vigencia hasta» no puede ser anterior a «Vigencia desde»');
      setSaving(false);
      return;
    }
    // Al editar, un campo vaciado se envía como null para que realmente se borre (p. ej. «Vigencia hasta»).
    if (editing?.id) for (const f of fields) if (f.type !== 'multiselect' && form[f.key] === '' && getPath(editing, f.key) != null) payload[f.key] = null;
    if (toPayload) payload = toPayload(payload, form, editing?.id ? editing : null, optionsCache);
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
    if (md) {
      // MNT-01: verificación previa de dependencias; si hay, se informan y se ofrece desactivar.
      setError(null); setNotice(null);
      try { setDeps({ row, data: await api.get<Dependencies>(`/master-data/${encodeURIComponent(md.key)}/dependencies/${row.id}`) }); }
      catch (err) { setError(err instanceof ApiError ? [err.message, ...err.details].join(' · ') : 'No se pudieron verificar las dependencias'); }
      return;
    }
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

  async function confirmDelete() {
    if (!deps || !md) return;
    const row = deps.row;
    const why = window.prompt(`Motivo de la eliminación definitiva de "${label(row)}"`);
    if (why === null) return;
    setError(null); setNotice(null);
    try {
      if (md.deleteMode === 'generic') await api.delete(`/master-data/${encodeURIComponent(md.key)}/records/${row.id}`, undefined, reasonHeader(why));
      else await api.delete(`${resource}/${row.id}`, undefined, reasonHeader(why));
      setDeps(null);
      setNotice('Registro eliminado definitivamente.');
      await load();
    } catch (err) {
      setDeps(null);
      setError(err instanceof ApiError ? [err.message, ...err.details].join(' · ') : 'No se pudo eliminar el registro');
    }
  }

  async function exportList(format: 'xlsx' | 'csv') {
    if (!md) return;
    setError(null);
    try {
      const r = await api.post<{ fileName: string; mime: string; base64: string; registros: number }>(`/master-data/${encodeURIComponent(md.key)}/export`, { format, ids: sorted.map((x) => x.id) });
      downloadBase64(r.base64, r.fileName, r.mime);
      setNotice(`Exportados ${r.registros} registro(s) con los filtros aplicados.`);
    } catch (err) { setError(err instanceof ApiError ? err.message : 'No se pudo exportar'); }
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

  // PDF-01: listado resumido (columnas de la grilla) y, donde los datos son extensos, listado detallado (todos los campos).
  const hasLongData = fields.some((f) => f.type === 'textarea' || f.type === 'multiselect') || columns.length > 6;
  async function handlePdf(mode: 'resumen' | 'detalle') {
    setError(null);
    const filters = [
      search.trim() && `Búsqueda: «${search.trim()}»`,
      stateFilter && `Estado: ${stateFilter === 'true' ? 'Activos' : 'Inactivos'}`,
      validityFilter && `Vigencia: ${({ vigente: 'Vigentes hoy', futura: 'Futuras', vencida: 'Vencidas' } as Record<string, string>)[validityFilter]}`,
      entityFilter && `Empresa: ${entityFilter === '__COMMON__' ? 'Comunes a todas' : entities.find((e) => e.id === entityFilter)?.name ?? entityFilter}`,
      sort && `Orden: ${columns.find((c) => c.key === sort.key)?.label ?? sort.key} ${sort.dir === 1 ? 'ascendente' : 'descendente'}`,
    ].filter((x): x is string => !!x);
    // LOGO-01: las columnas de acción (clave «__…», p. ej. «Logotipo corporativo») no forman parte del informe.
    const summary = columns.filter((c) => !c.key.startsWith('__')).map((c) => ({ header: c.label, accessor: (row: unknown) => cellText(c, row) }));
    try {
      downloadListPdf(title, summary, sorted, {
        mode, filters, company: await activeCompanyName(entities, optionsCache.legalEntityId),
        detailFields: mode === 'detalle' ? detailColumns(fields, columns.filter((c) => !c.key.startsWith('__')), optionsCache) : undefined,
        recordTitle: (row) => [getPath(row, 'code'), label(row)].filter((x) => x != null && x !== '').join(' - '),
      });
    } catch { setError('No se pudo generar el PDF'); }
  }

  return (
    <div>
      <div className="page-header">
        <h1>{title}</h1>
        <div className="row-actions">
          <button onClick={() => void handlePdf('resumen')}>{hasLongData ? 'PDF resumido' : 'Generar PDF'}</button>
          {hasLongData && <button onClick={() => void handlePdf('detalle')}>PDF detallado</button>}
          {can.export && <button onClick={() => void exportList('xlsx')}>Exportar Excel</button>}
          {can.export && <button onClick={() => void exportList('csv')}>Exportar CSV</button>}
          {can.import && <button onClick={() => setImporting(true)}>Importar Excel</button>}
          {md && (can.import || can.export) && <button onClick={() => api.get<any[]>(`/master-data/${encodeURIComponent(md.key)}/operations`).then(setOps).catch(() => setOps([]))}>Bitácora de cargas</button>}
          {can.create && <button onClick={openCreate}>Agregar</button>}
        </div>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="success" role="status">{notice}</p>}
      <div className="row-actions">
        <label>Buscar <input type="search" aria-label="Buscar" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
        {canToggle && <label>Estado <select aria-label="Filtrar por estado" value={stateFilter} onChange={(e) => setStateFilter(e.target.value)}><option value="">Todos</option><option value="true">Activos</option><option value="false">Inactivos</option></select></label>}
        {hasValidity && <label>Vigencia <select aria-label="Filtrar por vigencia" value={validityFilter} onChange={(e) => setValidityFilter(e.target.value)}><option value="">Todas</option><option value="vigente">Vigentes hoy</option><option value="futura">Futuras</option><option value="vencida">Vencidas</option></select></label>}
        {hasEntity && <label>Empresa <select aria-label="Filtrar por empresa" value={entityFilter} onChange={(e) => setEntityFilter(e.target.value)}><option value="">Todas</option><option value="__COMMON__">Comunes a todas</option>{entities.map((le) => <option key={le.id} value={le.id}>{le.name}</option>)}</select></label>}
        <label>Por página <select aria-label="Registros por página" value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))}>{PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
        <small className="hint">{filtered.length} de {items.length} registro(s)</small>
      </div>

      {editing && (editing.id ? can.update : can.create) && (
        <form className="card form-grid" onSubmit={handleSubmit}>
          <MaintainerFields fields={fields} form={form} setForm={setForm} options={optionsCache} addon={fieldAddon} reload={reloadOptions} />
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
              <th key={c.key} aria-sort={sort?.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
                <button type="button" title="Ordenar" style={{ background: 'none', border: 0, padding: 0, font: 'inherit', color: 'inherit', cursor: 'pointer', fontWeight: 'inherit' }} onClick={() => setSort(sort?.key === c.key ? (sort.dir === 1 ? { key: c.key, dir: -1 } : null) : { key: c.key, dir: 1 })}>
                  {c.label}{sort?.key === c.key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                </button>
              </th>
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
                  {can.update && <button onClick={() => openEdit(row)}>Editar</button>}
                  {can.status && canToggle && <button onClick={() => handleDeactivate(row)}>{isEnabled(row) ? 'Desactivar' : 'Reactivar'}</button>}
                  {showHistory && <button onClick={() => void openHistory(row)}>Historial</button>}
                  {can.delete && (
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
      {pages > 1 && (
        <div className="row-actions" aria-label="Paginación">
          <button type="button" disabled={current === 0} onClick={() => setPage(0)}>«</button>
          <button type="button" disabled={current === 0} onClick={() => setPage(current - 1)}>‹ Anterior</button>
          <span>Página {current + 1} de {pages}</span>
          <button type="button" disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>Siguiente ›</button>
          <button type="button" disabled={current >= pages - 1} onClick={() => setPage(pages - 1)}>»</button>
        </div>
      )}
      {importing && md && <MasterDataImportModal def={md} onClose={() => setImporting(false)} onDone={() => { void load(); void loadRegistry(); }} />}
      {deps && (
        <Modal title={`Eliminar · ${label(deps.row)}`} onClose={() => setDeps(null)}>
          <p>{deps.data.mensaje}</p>
          {deps.data.bloqueos.length > 0 && <ul>{deps.data.bloqueos.map((b, i) => <li key={i}>{b.detalle}</li>)}</ul>}
          <div className="row-actions">
            {deps.data.eliminable && <button className="danger-btn" onClick={() => void confirmDelete()}>Eliminar definitivamente</button>}
            {!deps.data.eliminable && deps.data.puedeDesactivar && can.status && canToggle && <button onClick={() => { const r = deps.row; setDeps(null); void handleDeactivate(r); }}>Desactivar</button>}
            <button onClick={() => setDeps(null)}>Cancelar</button>
          </div>
        </Modal>
      )}
      {ops && (
        <Modal title={`Bitácora de cargas · ${title}`} onClose={() => setOps(null)}>
          <table className="table"><thead><tr><th>Fecha</th><th>Operación</th><th>Usuario</th><th>Resultado</th></tr></thead>
            <tbody>{ops.map((o) => <tr key={o.id}><td>{new Date(o.performedAt).toLocaleString('es-CL')}</td><td>{o.action === 'IMPORTACION' ? `Importación (${o.changes?.modalidad ?? ''})` : `Exportación ${String(o.changes?.formato ?? '').toUpperCase()}`}</td><td>{o.performedBy}</td>
              <td><small>{o.action === 'IMPORTACION' ? `${o.changes?.exitosas ?? 0} ok · ${o.changes?.fallidas ?? 0} con error (creadas ${o.changes?.creadas ?? 0}, actualizadas ${o.changes?.actualizadas ?? 0})` : `${o.changes?.registros ?? 0} registro(s)${o.changes?.filtrado ? ' filtrados' : ''}`}</small></td></tr>)}
              {!ops.length && <tr><td colSpan={4} className="empty">Sin importaciones ni exportaciones registradas.</td></tr>}</tbody></table>
        </Modal>
      )}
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
          <dl className="compact">{columns.filter((c) => !c.key.startsWith('__')).map((c) => <div key={c.key}><dt>{c.label}</dt><dd>{cellText(c, detail)}</dd></div>)}</dl>
        </Modal>
      )}
    </div>
  );
}

export { STATUS_OPTIONS };
