import { useEffect, useState } from 'react';
import { api, ApiError, isRouteMissing } from '../api/client';
import { useAuth } from '../auth/AuthContext';

/**
 * MREG-05 — Crear Motivos de Eventos (Utilidades): versiones con vigencia y campos que un motivo captura en
 * Contratos o Anexos, con su imputación contractual (centro de costo, posición, jornada, sueldo). Una versión
 * en uso no cambia de significado: se crea una nueva. Los cambios quedan auditados.
 */
type Registry = {
  dataTypes: Record<string, string>; dataSources: Record<string, { label: string; kind: string }>;
  imputationTargets: Record<string, { label: string; dataTypes: string[]; dataSource: string | null }>; scopes: Record<string, string>;
};
type Field = {
  code: string; label: string; dataType: string; sortOrder: number; visible: boolean; required: boolean; editable: boolean; showPrevious: boolean; captureNew: boolean;
  helpText: string | null; dataSource: string | null; impactsContract: boolean; imputationTarget: string | null;
};
type Version = { id: string; versionNumber: number; effectiveFrom: string; effectiveTo: string | null; notes: string | null; inUse: boolean; fields: Field[] };
type Reason = { id: string; code: string; name: string; scope: string; managementMode: string; isActive: boolean; validity: string; eventType: { name: string }; versions?: Version[] };

const emptyField: Field = { code: '', label: '', dataType: 'ENTITY_REFERENCE', sortOrder: 0, visible: true, required: true, editable: true, showPrevious: true, captureNew: true, helpText: null, dataSource: null, impactsContract: true, imputationTarget: null };

export function EventReasonConfigPage() {
  const { user } = useAuth();
  const canManage = user?.role === 'ADMIN' || (user?.permissions ?? []).includes('utilities.manage');
  const [registry, setRegistry] = useState<Registry | null>(null);
  const [reasons, setReasons] = useState<Reason[]>([]);
  const [selected, setSelected] = useState<Reason | null>(null);
  const [editing, setEditing] = useState<{ versionId: string; fields: Field[] } | null>(null);
  const [newVersion, setNewVersion] = useState({ effectiveFrom: '', notes: '' });
  const [filter, setFilter] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const fail = (err: unknown, fallback: string) => setError(isRouteMissing(err) ? 'La API en ejecución aún no publica la configuración de motivos.' : err instanceof ApiError ? err.message : fallback);

  useEffect(() => {
    Promise.all([api.get<Registry>('/event-reason-config/registry'), api.get<Reason[]>('/event-reason-config')])
      .then(([r, l]) => { setRegistry(r); setReasons(l); })
      .catch((e) => fail(e, 'No se pudo cargar la configuración de motivos'));
  }, []);

  async function open(id: string) {
    setError(null); setMsg(null); setEditing(null);
    try { setSelected(await api.get<Reason>(`/event-reason-config/${id}`)); } catch (e) { fail(e, 'No se pudo abrir el motivo'); }
  }

  async function createVersion() {
    if (!selected) return;
    setError(null);
    try {
      const latest = selected.versions?.[0];
      await api.post(`/event-reason-config/${selected.id}/versions`, { effectiveFrom: newVersion.effectiveFrom, notes: newVersion.notes || undefined, ...(latest ? { copyFromVersionId: latest.id } : {}) });
      setMsg('Versión creada.'); setNewVersion({ effectiveFrom: '', notes: '' });
      await open(selected.id);
    } catch (e) { fail(e, 'No se pudo crear la versión'); }
  }

  async function saveFields() {
    if (!editing || !selected) return;
    setError(null);
    try {
      await api.put(`/event-reason-config/versions/${editing.versionId}/fields`, { fields: editing.fields.map((f, i) => ({ ...f, sortOrder: i, code: f.code.trim().toUpperCase() })) });
      setMsg('Campos guardados.'); setEditing(null);
      await open(selected.id);
    } catch (e) { fail(e, 'No se pudieron guardar los campos'); }
  }

  const upd = (i: number, patch: Partial<Field>) => setEditing((e) => (e ? { ...e, fields: e.fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) } : e));
  const shown = reasons.filter((r) => !filter || `${r.code} ${r.name} ${r.eventType.name}`.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div>
      <div className="page-header"><h1>Motivos de eventos — configuración</h1></div>
      <p className="hint">Defina qué datos captura cada motivo en Contratos o Anexos y a qué atributo del contrato se imputan desde la Fecha Efectiva del acuerdo (por ejemplo, el nuevo centro de costo de un traslado o la nueva posición de una promoción). Una versión ya usada no se modifica: cree una versión nueva.</p>
      {error && <p className="error">{error}</p>}
      {msg && <p className="hint" role="status">{msg}</p>}
      <label>Buscar motivo<input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Código, nombre o evento" /></label>
      <table className="table" data-testid="reason-list">
        <thead><tr><th>Evento</th><th>Motivo</th><th>Ámbito</th><th>Vigencia</th><th /></tr></thead>
        <tbody>{shown.map((r) => (
          <tr key={r.id}><td>{r.eventType.name}</td><td>{r.name} <small>({r.code})</small></td><td>{registry?.scopes[r.scope] ?? r.scope}</td><td>{r.validity}</td>
            <td><button type="button" onClick={() => open(r.id)}>Configurar</button></td></tr>
        ))}</tbody>
      </table>

      {selected && registry && (
        <div className="card" data-testid="reason-detail">
          <h3>{selected.eventType.name} · {selected.name}</h3>
          {(selected.versions ?? []).length === 0 && <p className="hint">Sin versiones: el motivo no captura datos.</p>}
          {(selected.versions ?? []).map((v) => (
            <div key={v.id} style={{ marginBottom: 12 }}>
              <h4>Versión {v.versionNumber} — desde {v.effectiveFrom.slice(0, 10)}{v.effectiveTo ? ` hasta ${v.effectiveTo.slice(0, 10)}` : ''} {v.inUse ? '(en uso: no se modifica)' : ''}</h4>
              <table className="table">
                <thead><tr><th>Campo</th><th>Tipo</th><th>Fuente</th><th>Imputa a</th><th>Obligatorio</th></tr></thead>
                <tbody>{v.fields.map((f) => (
                  <tr key={f.code}><td>{f.label} <small>({f.code})</small></td><td>{registry.dataTypes[f.dataType] ?? f.dataType}</td><td>{f.dataSource ? registry.dataSources[f.dataSource]?.label ?? f.dataSource : '—'}</td>
                    <td>{f.impactsContract && f.imputationTarget ? registry.imputationTargets[f.imputationTarget]?.label ?? f.imputationTarget : '—'}</td><td>{f.required ? 'Sí' : 'No'}</td></tr>
                ))}</tbody>
              </table>
              {canManage && !v.inUse && <button type="button" onClick={() => setEditing({ versionId: v.id, fields: v.fields.length ? v.fields : [{ ...emptyField }] })}>Editar campos</button>}
            </div>
          ))}
          {canManage && (
            <div className="form-grid">
              <label>Nueva versión desde<input type="date" value={newVersion.effectiveFrom} onChange={(e) => setNewVersion({ ...newVersion, effectiveFrom: e.target.value })} /></label>
              <label>Notas<input maxLength={500} value={newVersion.notes} onChange={(e) => setNewVersion({ ...newVersion, notes: e.target.value })} /></label>
              <div className="form-actions"><button type="button" disabled={!newVersion.effectiveFrom} onClick={createVersion}>Crear versión</button></div>
            </div>
          )}
          {editing && (
            <div data-testid="reason-fields-editor">
              <h4>Campos de la versión</h4>
              <table className="table">
                <thead><tr><th>Código</th><th>Etiqueta</th><th>Tipo</th><th>Fuente</th><th>Imputa a</th><th>Oblig.</th><th>Muestra anterior</th><th /></tr></thead>
                <tbody>{editing.fields.map((f, i) => (
                  <tr key={i}>
                    <td><input aria-label="Código del campo" value={f.code} maxLength={40} onChange={(e) => upd(i, { code: e.target.value })} /></td>
                    <td><input aria-label="Etiqueta del campo" value={f.label} maxLength={150} onChange={(e) => upd(i, { label: e.target.value })} /></td>
                    <td><select aria-label="Tipo de dato" value={f.dataType} onChange={(e) => upd(i, { dataType: e.target.value })}>{Object.entries(registry.dataTypes).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></td>
                    <td><select aria-label="Fuente de datos" value={f.dataSource ?? ''} onChange={(e) => upd(i, { dataSource: e.target.value || null })}><option value="">—</option>{Object.entries(registry.dataSources).map(([k, d]) => <option key={k} value={k}>{d.label}</option>)}</select></td>
                    <td><select aria-label="Imputación" value={f.imputationTarget ?? ''} onChange={(e) => upd(i, { imputationTarget: e.target.value || null, impactsContract: !!e.target.value, ...(e.target.value && registry.imputationTargets[e.target.value]?.dataSource ? { dataSource: registry.imputationTargets[e.target.value].dataSource, dataType: 'ENTITY_REFERENCE' } : {}) })}>
                      <option value="">— (solo documental)</option>{Object.entries(registry.imputationTargets).map(([k, d]) => <option key={k} value={k}>{d.label}</option>)}</select></td>
                    <td><input aria-label="Obligatorio" type="checkbox" checked={f.required} onChange={(e) => upd(i, { required: e.target.checked })} /></td>
                    <td><input aria-label="Muestra valor anterior" type="checkbox" checked={f.showPrevious} onChange={(e) => upd(i, { showPrevious: e.target.checked })} /></td>
                    <td><button type="button" onClick={() => setEditing({ ...editing, fields: editing.fields.filter((_, j) => j !== i) })}>Quitar</button></td>
                  </tr>
                ))}</tbody>
              </table>
              <div className="row-actions">
                <button type="button" onClick={() => setEditing({ ...editing, fields: [...editing.fields, { ...emptyField }] })}>Agregar campo</button>
                <button type="button" onClick={saveFields}>Guardar campos</button>
                <button type="button" onClick={() => setEditing(null)}>Cancelar</button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
