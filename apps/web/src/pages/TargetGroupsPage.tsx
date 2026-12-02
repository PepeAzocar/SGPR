import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { CriteriaBuilder, describeCriteria, emptyGroup, type CatalogItem, type Group, type Node } from '../components/CriteriaBuilder';
import { useReferenceOptions, withRefLabels } from '../components/useReferenceOptions';
import { todayCivil } from '../lib/datetime';

interface Version { id: string; version: number; status: string; effectiveFrom: string; effectiveTo: string | null; include: Node; exclude: Node | null; dataItems: string[]; notes: string | null; createdBy: string | null; createdAt: string; activatedBy: string | null; activatedAt: string | null; deactivatedBy: string | null; deactivatedAt: string | null }
interface TargetGroup { id: string; code: string; name: string; description: string | null; isActive: boolean; createdBy: string | null; versions: Version[]; formulas: Array<{ id: string; version: number; status: string; concept: { code: string; name: string } }> }
interface PreviewRow { contractId: string; contractNumber: string | null; employee: string; rut: string | null; verdict: string; explanation: string[] }
interface Preview { on: string; total: number; selected: number; unverifiable: number; contracts: PreviewRow[] }

const STATUS: Record<string, string> = { DRAFT: 'Borrador', ACTIVE: 'Activa', INACTIVE: 'Inactiva' };
const day = (d: string | null) => (d ? d.slice(0, 10) : '—');
const asGroup = (n: Node | null | undefined): Group => (n && 'op' in n ? (n as Group) : n ? { op: 'AND', items: [n] } : emptyGroup());

/**
 * Motor parametrizable — mantenedor de Grupos Objetivo: criterios de inclusión y exclusión sobre
 * Clases de Datos, versiones con vigencia, previsualización con explicación e historial.
 */
export function TargetGroupsPage() {
  const [groups, setGroups] = useState<TargetGroup[]>([]);
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [entities, setEntities] = useState<Array<{ id: string; name: string }>>([]);
  const refs = useReferenceOptions();
  const [selected, setSelected] = useState<TargetGroup | null>(null);
  const [form, setForm] = useState({ code: '', name: '', description: '' });
  const [draft, setDraft] = useState<{ id: string | null; effectiveFrom: string; effectiveTo: string; include: Group; exclude: Group; notes: string }>({ id: null, effectiveFrom: '', effectiveTo: '', include: emptyGroup(), exclude: emptyGroup(), notes: '' });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pv, setPv] = useState({ on: todayCivil(), legalEntityId: '' });
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const load = async (keep?: string) => {
    const g = await api.get<TargetGroup[]>('/target-groups');
    setGroups(g);
    if (keep) setSelected(g.find((x) => x.id === keep) ?? null);
  };
  useEffect(() => {
    load().catch((e) => setError(e instanceof ApiError ? e.message : 'No se pudo cargar'));
    api.get<{ items: CatalogItem[]; derived: CatalogItem[] }>('/target-groups/catalog').then((c) => setItems([...c.items, ...c.derived])).catch(() => undefined);
    api.get<Array<{ id: string; name: string }>>('/legal-entities').then(setEntities).catch(() => undefined);
  }, []);
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setError(null); setInfo(null);
    try { await fn(); if (ok) setInfo(ok); } catch (e) { setError(e instanceof ApiError ? e.message : 'Operación no permitida'); }
  };
  const open = (g: TargetGroup) => {
    setSelected(g); setPreview(null); setError(null); setInfo(null);
    const base = g.versions.find((v) => v.status === 'DRAFT') ?? g.versions[0];
    setDraft(base?.status === 'DRAFT'
      ? { id: base.id, effectiveFrom: day(base.effectiveFrom), effectiveTo: base.effectiveTo ? day(base.effectiveTo) : '', include: asGroup(base.include), exclude: asGroup(base.exclude), notes: base.notes ?? '' }
      : { id: null, effectiveFrom: '', effectiveTo: '', include: asGroup(base?.include), exclude: asGroup(base?.exclude), notes: '' });
  };
  const body = () => ({ effectiveFrom: draft.effectiveFrom, effectiveTo: draft.effectiveTo || null, include: draft.include, exclude: draft.exclude.items.length ? draft.exclude : null, notes: draft.notes || null });

  return (
    <div>
      <h1>Grupos Objetivo</h1>
      <p className="hint">Define a quién se aplica un concepto con criterios sobre las Clases de Datos (sin SQL). Cada versión tiene vigencia; la previsualización muestra qué contratos cumplen y por qué.</p>
      {error && <p className="error">{error}</p>}
      {info && <p className="hint">{info}</p>}
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Nuevo grupo</h3>
        <div className="form-grid">
          <label>Código<input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} maxLength={40} /></label>
          <label>Nombre<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label style={{ gridColumn: 'span 2' }}>Descripción<input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
        </div>
        <button type="button" onClick={() => run(async () => { const g = await api.post<TargetGroup>('/target-groups', form); setForm({ code: '', name: '', description: '' }); await load(g.id); open(g); }, 'Grupo creado. Defina su primera versión.')}>Crear grupo</button>
      </div>
      <table className="table">
        <thead><tr><th>Código</th><th>Nombre</th><th>Versión activa</th><th>Criterios</th><th>Conceptos asociados</th><th>Estado</th><th></th></tr></thead>
        <tbody>
          {groups.map((g) => {
            const active = g.versions.find((v) => v.status === 'ACTIVE');
            return (
              <tr key={g.id} style={{ background: selected?.id === g.id ? '#eef2ff' : undefined }}>
                <td>{g.code}</td><td>{g.name}</td><td>{active ? `v${active.version} (${day(active.effectiveFrom)} a ${active.effectiveTo ? day(active.effectiveTo) : 'vigente'})` : '—'}</td>
                <td style={{ maxWidth: 320 }} className="hint">{active ? withRefLabels(describeCriteria(active.include), refs) : '—'}</td>
                <td>{g.formulas.map((f) => `${f.concept.code} v${f.version}`).join(', ') || '—'}</td>
                <td>{g.isActive ? 'Activo' : 'Inactivo'}</td><td><button type="button" onClick={() => open(g)}>Ver</button></td>
              </tr>
            );
          })}
          {!groups.length && <tr><td colSpan={7} className="empty">Sin grupos objetivo.</td></tr>}
        </tbody>
      </table>

      {selected && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>{selected.code} — {selected.name}</h2>
          <div className="row-actions">
            <button type="button" className="secondary" onClick={() => run(async () => { await api.patch(`/target-groups/${selected.id}`, { isActive: !selected.isActive }); await load(selected.id); }, selected.isActive ? 'Grupo desactivado.' : 'Grupo activado.')}>{selected.isActive ? 'Desactivar grupo' : 'Activar grupo'}</button>
          </div>
          <h3>Historial de versiones</h3>
          <table className="table nested">
            <thead><tr><th>Versión</th><th>Vigencia</th><th>Inclusión</th><th>Exclusión</th><th>Estado</th><th>Auditoría</th><th>Acciones</th></tr></thead>
            <tbody>
              {selected.versions.map((v) => (
                <tr key={v.id}>
                  <td>v{v.version}</td><td>{day(v.effectiveFrom)} a {v.effectiveTo ? day(v.effectiveTo) : 'vigente'}</td>
                  <td className="hint">{withRefLabels(describeCriteria(v.include), refs)}</td><td className="hint">{withRefLabels(describeCriteria(v.exclude), refs)}</td><td>{STATUS[v.status] ?? v.status}</td>
                  <td className="hint">Creada por {v.createdBy ?? '—'} el {day(v.createdAt)}{v.activatedAt ? ` · activada por ${v.activatedBy ?? '—'} el ${day(v.activatedAt)}` : ''}{v.deactivatedAt ? ` · desactivada el ${day(v.deactivatedAt)}` : ''}</td>
                  <td className="row-actions">
                    {v.status === 'DRAFT' && <button type="button" onClick={() => run(async () => { await api.post(`/target-groups/versions/${v.id}/activate`, {}); await load(selected.id); }, 'Versión activada.')}>Activar</button>}
                    {v.status === 'ACTIVE' && <button type="button" className="secondary" onClick={() => run(async () => { await api.post(`/target-groups/versions/${v.id}/deactivate`, {}); await load(selected.id); }, 'Versión desactivada.')}>Desactivar</button>}
                    <button type="button" onClick={() => run(async () => setPreview(await api.post<Preview>('/target-groups/preview', { versionId: v.id, on: pv.on, legalEntityId: pv.legalEntityId || undefined })))}>Previsualizar</button>
                  </td>
                </tr>
              ))}
              {!selected.versions.length && <tr><td colSpan={7} className="empty">Sin versiones.</td></tr>}
            </tbody>
          </table>

          <h3>{draft.id ? 'Editar borrador' : 'Nueva versión'}</h3>
          <div className="form-grid">
            <label>Vigente desde<input type="date" value={draft.effectiveFrom} onChange={(e) => setDraft({ ...draft, effectiveFrom: e.target.value })} /></label>
            <label>Vigente hasta<input type="date" value={draft.effectiveTo} onChange={(e) => setDraft({ ...draft, effectiveTo: e.target.value })} /></label>
            <label style={{ gridColumn: 'span 2' }}>Observaciones<input value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} /></label>
          </div>
          <h4>Criterios de inclusión</h4>
          <CriteriaBuilder node={draft.include} items={items} refs={refs} onChange={(g) => setDraft({ ...draft, include: g })} />
          <h4>Criterios de exclusión (opcional)</h4>
          <CriteriaBuilder node={draft.exclude} items={items} refs={refs} onChange={(g) => setDraft({ ...draft, exclude: g })} />
          <div className="row-actions">
            <button type="button" onClick={() => run(async () => {
              if (draft.id) await api.patch(`/target-groups/versions/${draft.id}`, body());
              else await api.post(`/target-groups/${selected.id}/versions`, body());
              const g = (await api.get<TargetGroup[]>('/target-groups')).find((x) => x.id === selected.id)!;
              setGroups((all) => all.map((x) => (x.id === g.id ? g : x))); setSelected(g);
              const d = g.versions.find((v) => v.status === 'DRAFT');
              if (d) setDraft({ ...draft, id: d.id });
            }, 'Versión guardada como borrador.')}>Guardar borrador</button>
            <button type="button" className="secondary" onClick={() => run(async () => setPreview(await api.post<Preview>('/target-groups/preview', { include: draft.include, exclude: draft.exclude.items.length ? draft.exclude : null, on: pv.on, legalEntityId: pv.legalEntityId || undefined })))}>Previsualizar borrador</button>
          </div>

          <h3>Previsualización</h3>
          <div className="form-grid">
            <label>Antecedentes vigentes al<input type="date" value={pv.on} onChange={(e) => setPv({ ...pv, on: e.target.value })} /></label>
            <label>Empleador<select value={pv.legalEntityId} onChange={(e) => setPv({ ...pv, legalEntityId: e.target.value })}><option value="">Todos</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          </div>
          {preview && (
            <>
              <p><strong>{preview.selected}</strong> de {preview.total} contratos cumplen al {preview.on}{preview.unverifiable ? ` · ${preview.unverifiable} no verificables` : ''}.</p>
              <table className="table nested">
                <thead><tr><th>Colaborador</th><th>Contrato</th><th>Resultado</th><th>Explicación</th></tr></thead>
                <tbody>{preview.contracts.map((c) => (
                  <tr key={c.contractId}><td>{c.employee}<div className="hint">{c.rut ?? ''}</div></td><td>{c.contractNumber ?? c.contractId}</td>
                    <td style={{ color: c.verdict === 'CUMPLE' ? '#1d7a46' : c.verdict === 'NO CUMPLE' ? '#a11d2b' : '#9a5b00', fontWeight: 600 }}>{c.verdict}</td>
                    <td className="hint">{c.explanation.map((x, i) => <div key={i}>{withRefLabels(x, refs)}</div>)}</td></tr>
                ))}</tbody>
              </table>
            </>
          )}
        </div>
      )}
    </div>
  );
}
