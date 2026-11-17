import { initialTab, useMasterRegistry } from '../api/masterData';
import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { OrgMaintainerPage, type ColumnConfig, type FieldConfig } from '../components/OrgMaintainer';

/**
 * POS-01 — Catálogos estructurales de posiciones: catálogos tipados (listas desplegables con código,
 * descripción, estado y vigencia) y perfiles sectoriales versionados. Cargos, centros de costo, bandas
 * salariales, profesiones, especialidades y habilitaciones: Gestión de Personas → Estructura Organizacional.
 */
const day = (v: unknown) => (v ? `${String(v).slice(8, 10)}-${String(v).slice(5, 7)}-${String(v).slice(0, 4)}` : '—');
const status = (r: { status?: string }) => (r.status === 'ACTIVE' ? 'Activo' : 'Inactivo');
const OWN_MAINTAINER = ['PROFESSION', 'PROFESSIONAL_SPECIALTY', 'PROFESSIONAL_REQUIREMENT'];
const STATUS = [{ value: 'ACTIVE', label: 'Activo' }, { value: 'INACTIVE', label: 'Inactivo' }];
const CAT_COLUMNS: ColumnConfig[] = [
  { key: 'code', label: 'Código' }, { key: 'name', label: 'Denominación' }, { key: 'description', label: 'Descripción' },
  { key: 'effectiveFrom', label: 'Desde', format: day }, { key: 'effectiveTo', label: 'Hasta', format: day }, { key: 'status', label: 'Estado', render: status },
];
/** DOC-19070: perfil de competencias — relación perfil–competencia y marca de aplicabilidad (attributes del perfil). */
const PROFILE_COLUMNS: ColumnConfig[] = [
  ...CAT_COLUMNS.slice(0, 3),
  { key: 'attributes.competencias', label: 'Competencias del perfil', format: (v) => (Array.isArray(v) && v.length ? `${v.length}: ${v.map((x: { codigo: string }) => x.codigo).join(', ')}` : '—') },
  { key: 'attributes.cargoReferencia', label: 'Cargo · aplicabilidad', format: (v) => { const r = v as { codigo?: string; aplicabilidad?: string; funcionEstatutaria?: string; area?: string } | null; return r?.codigo ? [r.codigo, r.funcionEstatutaria ?? r.area, r.aplicabilidad].filter(Boolean).join(' · ') : '—'; } },
  ...CAT_COLUMNS.slice(3),
];
const CAT_FIELDS: FieldConfig[] = [
  { key: 'code', label: 'Código', type: 'text', required: true, maxLength: 50 }, { key: 'name', label: 'Denominación', type: 'text', required: true, maxLength: 150 },
  { key: 'description', label: 'Descripción', type: 'textarea', maxLength: 500 }, { key: 'legalEntityId', label: 'Empresa (vacío = todas)', type: 'select', options: { resource: '/legal-entities' } },
  { key: 'effectiveFrom', label: 'Vigencia desde', type: 'date', required: true }, { key: 'effectiveTo', label: 'Vigencia hasta', type: 'date' }, { key: 'status', label: 'Estado', type: 'select', staticOptions: STATUS },
];
type Profile = { id: string; code: string; name: string; version: number; description: string | null; schema: { fields: Array<{ key: string; label: string; type: string; options?: string[]; required?: boolean }>; rules?: Array<{ message: string }> }; effectiveFrom: string };

function SectorProfiles({ canWrite }: { canWrite: boolean }) {
  const [rows, setRows] = useState<Profile[]>([]);
  const [all, setAll] = useState(false);
  const [edit, setEdit] = useState<{ code: string; name: string; schema: string } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => api.get<Profile[]>(`/sector-profiles${all ? '?all=true' : ''}`).then(setRows).catch(() => setRows([]));
  useEffect(() => { void load(); }, [all]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    if (!edit) return;
    try { await api.post('/sector-profiles', { code: edit.code, name: edit.name, schema: JSON.parse(edit.schema) }); setMsg({ ok: true, text: 'Nueva versión del perfil publicada' }); setEdit(null); void load(); }
    catch (e) { setMsg({ ok: false, text: e instanceof SyntaxError ? 'El esquema no es JSON válido' : e instanceof ApiError ? e.message : 'No se pudo guardar' }); }
  };
  return (
    <div className="card">
      <h2>Perfiles sectoriales</h2>
      <p><small>Atributos del perfil autorizado de la posición (no son condiciones individuales del contrato). Un perfil publicado no se modifica: se crea una nueva versión.</small></p>
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      <label><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Mostrar todas las versiones</label>{' '}
      {canWrite && <button className="btn" onClick={() => setEdit({ code: '', name: '', schema: '{"fields":[],"rules":[]}' })}>Nuevo perfil</button>}
      <table className="table">
        <thead><tr><th>Perfil</th><th>Versión</th><th>Atributos</th><th>Reglas</th><th>Desde</th><th /></tr></thead>
        <tbody>{rows.map((p) => (
          <tr key={p.id}><td>{p.code} · {p.name}</td><td>v{p.version}</td><td>{p.schema.fields.map((f) => `${f.label}${f.required ? '*' : ''}`).join(', ') || '—'}</td><td>{(p.schema.rules ?? []).map((r) => r.message).join('; ') || '—'}</td><td>{day(p.effectiveFrom)}</td>
            <td>{canWrite && <button className="btn" onClick={() => setEdit({ code: p.code, name: p.name, schema: JSON.stringify(p.schema, null, 2) })}>Nueva versión</button>}</td></tr>
        ))}</tbody>
      </table>
      {edit && (
        <div className="form-grid">
          <label>Código<input value={edit.code} onChange={(e) => setEdit({ ...edit, code: e.target.value.toUpperCase() })} /></label>
          <label>Nombre<input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
          <label style={{ gridColumn: '1 / -1' }}>Esquema (campos: key, label, type text|number|select|multiselect|catalog, options, catalogType, required, min, max; reglas: sum)<textarea rows={12} value={edit.schema} onChange={(e) => setEdit({ ...edit, schema: e.target.value })} /></label>
          <div><button className="btn btn-primary" onClick={save}>Publicar versión</button> <button className="btn" onClick={() => setEdit(null)}>Cancelar</button></div>
        </div>
      )}
    </div>
  );
}

export function PositionCatalogsPage() {
  const { user } = useAuth();
  const canWrite = user?.role === 'ADMIN' || user?.role === 'RRHH' || (user?.permissions ?? []).includes('people.manage');
  const [types, setTypes] = useState<Array<{ code: string; name: string }>>([]);
  const [tab, setTab] = useState<string>(() => initialTab<string>('OCCUPATIONAL_FAMILY'));
  // MNT-01: con permisos granulares (sin people.view) los tipos se toman del registro de mantenedores autorizados.
  const reg = useMasterRegistry();
  useEffect(() => {
    const fromRegistry = () => (reg?.maintainers ?? []).filter((m) => m.key.startsWith('pos.')).map((m) => ({ code: m.key.slice(4), name: m.label }));
    api.get<Array<{ code: string; name: string }>>('/position-catalogs').then((t) => setTypes(t.filter((x) => !OWN_MAINTAINER.includes(x.code))))
      .catch(() => setTypes(fromRegistry().filter((x) => !OWN_MAINTAINER.includes(x.code))));
  }, [reg]);
  return (
    <div className="page">
      <div className="page-header"><h1>Catálogos de posiciones</h1></div>
      <div className="card">
        <label>Catálogo{' '}
          <select value={tab} onChange={(e) => setTab(e.target.value)}>
            <option value="PROFILES">Perfiles sectoriales</option>
            {types.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}
          </select>
        </label>{' '}
        <small>Cargos, centros de costo, bandas salariales, profesiones, especialidades y habilitaciones: Gestión de Personas → Estructura Organizacional.</small>
      </div>
      {tab === 'PROFILES' && <SectorProfiles canWrite={canWrite} />}
      {tab !== 'PROFILES' && <OrgMaintainerPage key={tab} title={types.find((t) => t.code === tab)?.name ?? tab} resource={`/position-catalogs/${tab}`} orgKind={tab === 'WORKPLACE' ? 'workplace' : undefined} columns={tab === 'COMPETENCY_PROFILE' ? PROFILE_COLUMNS : CAT_COLUMNS} fields={CAT_FIELDS} historyEntity="PositionCatalogItem" canWrite={canWrite} />}
    </div>
  );
}
