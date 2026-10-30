import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';

interface Member { id?: string; selector: string; value: string; include: boolean; sign: number; factor: string | number; notes?: string | null }
interface Version { id: string; version: number; status: string; effectiveFrom: string; effectiveTo: string | null; rounding: string; notes: string | null; createdBy: string | null; activatedBy: string | null; activatedAt: string | null; members: Member[] }
interface Accumulator { id: string; code: string; name: string; description: string | null; kind: 'SISTEMA' | 'CONFIGURABLE'; category: string; source: string | null; isSystem: boolean; isActive: boolean; versions: Version[] }
interface Dependency { code: string; kind: string; source: string | null; feeds: string[]; dependsOn: string[]; readers: Array<{ concept: string; version: number; status: string; stage: string }> }

const SELECTORS: Record<string, string> = { CONCEPTO: 'Concepto', MARCA: 'Marca', TIPO: 'Tipo de línea', ACUMULADOR: 'Otro acumulador' };
const FLAGS: Record<string, string> = { IMPONIBLE: 'Imponible (AFP)', SALUD: 'Afecto a salud', AFC: 'Afecto a seguro de cesantía', TRIBUTABLE: 'Tributable', LEGAL: 'Descuento legal' };
const TYPES: Record<string, string> = { HABER: 'Haber', DESCUENTO: 'Descuento', APORTE: 'Aporte del empleador' };
const CATEGORIES = ['HABERES', 'DESCUENTOS', 'BASE', 'TOTAL', 'APORTES', 'INFORMATIVO'];
const STATUS: Record<string, string> = { DRAFT: 'Borrador', ACTIVE: 'Activa', INACTIVE: 'Inactiva' };
const day = (d: string | null) => (d ? d.slice(0, 10) : '—');

/** Motor parametrizable — mantenedor de acumuladores: sistema (bases legales) y configurables (miembros). */
export function AccumulatorsPage() {
  const [list, setList] = useState<Accumulator[]>([]);
  const [deps, setDeps] = useState<Dependency[]>([]);
  const [concepts, setConcepts] = useState<Array<{ code: string; name: string }>>([]);
  const [selected, setSelected] = useState<Accumulator | null>(null);
  const [form, setForm] = useState({ code: '', name: '', description: '', category: 'HABERES' });
  const [draft, setDraft] = useState<{ id: string | null; effectiveFrom: string; rounding: string; notes: string; members: Member[] }>({ id: null, effectiveFrom: '', rounding: 'NINGUNO', notes: '', members: [] });
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const load = async (keep?: string) => {
    const [a, d] = await Promise.all([api.get<Accumulator[]>('/accumulators'), api.get<Dependency[]>('/accumulators/dependencies')]);
    setList(a); setDeps(d);
    if (keep) { const s = a.find((x) => x.id === keep) ?? null; setSelected(s); if (s) edit(s); }
  };
  useEffect(() => {
    load().catch((e) => setError(e instanceof ApiError ? e.message : 'No se pudo cargar'));
    api.get<Array<{ code: string; name: string }>>('/payroll-concepts').then(setConcepts).catch(() => undefined);
  }, []);
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setError(null); setInfo(null);
    try { await fn(); if (ok) setInfo(ok); } catch (e) { setError(e instanceof ApiError ? e.message : 'Operación no permitida'); }
  };
  function edit(a: Accumulator) {
    const d = a.versions.find((v) => v.status === 'DRAFT');
    const base = d ?? a.versions.find((v) => v.status === 'ACTIVE') ?? a.versions[0];
    setDraft({ id: d?.id ?? null, effectiveFrom: d ? day(d.effectiveFrom) : '', rounding: base?.rounding ?? 'NINGUNO', notes: d?.notes ?? '', members: (base?.members ?? []).map((m) => ({ selector: m.selector, value: m.value, include: m.include, sign: m.sign, factor: String(m.factor), notes: m.notes })) });
  }
  const setMember = (i: number, m: Partial<Member> | null) => setDraft({ ...draft, members: m ? draft.members.map((x, j) => (j === i ? { ...x, ...m } : x)) : draft.members.filter((_, j) => j !== i) });
  const valueOptions = (sel: string) => (sel === 'CONCEPTO' ? concepts.map((c) => ({ id: c.code, label: `${c.code} — ${c.name}` })) : sel === 'MARCA' ? Object.entries(FLAGS).map(([id, label]) => ({ id, label })) : sel === 'TIPO' ? Object.entries(TYPES).map(([id, label]) => ({ id, label })) : list.filter((a) => a.code !== selected?.code).map((a) => ({ id: a.code, label: `${a.code} — ${a.name}` })));
  const dep = (code: string) => deps.find((d) => d.code === code);

  return (
    <div>
      <h1>Acumuladores</h1>
      <p className="hint">Los acumuladores del sistema proyectan las bases y totales legales del motor (solo lectura; no son equivalentes entre sí). Los configurables suman las líneas de los conceptos que cumplen sus miembros (cada línea una vez), con versiones y vigencia. En las fórmulas se leen como ACUM_CODIGO en la etapa POST.</p>
      {error && <p className="error">{error}</p>}
      {info && <p className="hint">{info}</p>}
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Nuevo acumulador configurable</h3>
        <div className="form-grid">
          <label>Código<input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} maxLength={40} /></label>
          <label>Nombre<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label>Categoría<select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></label>
          <label>Descripción<input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
        </div>
        <button type="button" onClick={() => run(async () => { const a = await api.post<Accumulator>('/accumulators', form); setForm({ code: '', name: '', description: '', category: 'HABERES' }); await load(a.id); }, 'Acumulador creado: defina sus miembros y active la versión.')}>Crear acumulador</button>
      </div>
      <table className="table">
        <thead><tr><th>Código</th><th>Nombre</th><th>Tipo</th><th>Origen / miembros vigentes</th><th>Lo alimentan</th><th>Lo leen</th><th></th></tr></thead>
        <tbody>
          {list.map((a) => {
            const active = a.versions.find((v) => v.status === 'ACTIVE');
            const d = dep(a.code);
            return (
              <tr key={a.id} style={{ background: selected?.id === a.id ? '#eef2ff' : undefined }}>
                <td>{a.code}</td><td>{a.name}<div className="hint">{a.category}</div></td><td>{a.kind === 'SISTEMA' ? 'Sistema (legal)' : 'Configurable'}</td>
                <td className="hint">{a.kind === 'SISTEMA' ? `Motor: ${a.source}` : active ? `v${active.version}: ${active.members.map((m) => `${m.include ? '+' : '−'} ${SELECTORS[m.selector]} ${m.value}${Number(m.factor) !== 1 ? ` × ${m.factor}` : ''}${m.sign === -1 ? ' (resta)' : ''}`).join('; ')}` : 'sin versión activa'}</td>
                <td className="hint">{a.kind === 'SISTEMA' ? 'Reglas legales del régimen' : (d?.feeds ?? []).join(', ') || '—'}{d?.dependsOn.length ? ` · acumuladores: ${d.dependsOn.join(', ')}` : ''}</td>
                <td className="hint">{(d?.readers ?? []).map((r) => `${r.concept} v${r.version} (${r.stage})`).join(', ') || '—'}</td>
                <td><button type="button" onClick={() => { setSelected(a); edit(a); }}>Ver</button></td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {selected && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>{selected.code} — {selected.name}</h2>
          <h3>Versiones</h3>
          <table className="table nested">
            <thead><tr><th>Versión</th><th>Vigencia</th><th>Miembros</th><th>Estado</th><th>Auditoría</th><th></th></tr></thead>
            <tbody>{selected.versions.map((v) => (
              <tr key={v.id}><td>v{v.version}</td><td>{day(v.effectiveFrom)} a {v.effectiveTo ? day(v.effectiveTo) : 'vigente'}</td>
                <td className="hint">{v.members.map((m) => `${m.include ? '+' : '−'} ${m.selector}:${m.value}`).join('; ') || (selected.kind === 'SISTEMA' ? `proyección de ${selected.source}` : '—')}</td>
                <td>{STATUS[v.status] ?? v.status}</td><td className="hint">Creada por {v.createdBy ?? '—'}{v.activatedAt ? ` · activada por ${v.activatedBy ?? '—'} el ${day(v.activatedAt)}` : ''}</td>
                <td>{v.status === 'DRAFT' && <button type="button" onClick={() => run(async () => { await api.post(`/accumulators/versions/${v.id}/activate`, {}); await load(selected.id); }, 'Versión activada (la anterior rige hasta el día previo).')}>Activar</button>}</td></tr>
            ))}</tbody>
          </table>
          {selected.kind === 'SISTEMA' ? <p className="hint">Acumulador del sistema: su valor lo calcula la ruta legal del régimen ({selected.source}). No admite miembros.</p> : (
            <>
              <h3>{draft.id ? 'Editar borrador' : 'Nueva versión'}</h3>
              <div className="form-grid">
                <label>Vigente desde<input type="date" value={draft.effectiveFrom} onChange={(e) => setDraft({ ...draft, effectiveFrom: e.target.value })} /></label>
                <label>Redondeo<select value={draft.rounding} onChange={(e) => setDraft({ ...draft, rounding: e.target.value })}><option value="NINGUNO">Sin redondeo (centavos)</option><option value="PESO">Al peso</option></select></label>
                <label style={{ gridColumn: 'span 2' }}>Observaciones<input value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} /></label>
              </div>
              <table className="table nested">
                <thead><tr><th>Regla</th><th>Selector</th><th>Valor</th><th>Signo</th><th>Factor</th><th></th></tr></thead>
                <tbody>{draft.members.map((m, i) => (
                  <tr key={i}>
                    <td><select value={m.include ? 'IN' : 'EX'} onChange={(e) => setMember(i, { include: e.target.value === 'IN' })}><option value="IN">Incluir</option><option value="EX">Excluir</option></select></td>
                    <td><select value={m.selector} onChange={(e) => setMember(i, { selector: e.target.value, value: '' })}>{Object.entries(SELECTORS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></td>
                    <td><select value={m.value} onChange={(e) => setMember(i, { value: e.target.value })}><option value="">Seleccionar…</option>{valueOptions(m.selector).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></td>
                    <td><select value={m.sign} onChange={(e) => setMember(i, { sign: Number(e.target.value) })}><option value={1}>+ suma</option><option value={-1}>− resta</option></select></td>
                    <td><input type="number" step="any" value={m.factor} onChange={(e) => setMember(i, { factor: e.target.value })} style={{ width: 90 }} /></td>
                    <td><button type="button" className="secondary" onClick={() => setMember(i, null)}>Quitar</button></td>
                  </tr>
                ))}</tbody>
              </table>
              <div className="row-actions">
                <button type="button" onClick={() => setDraft({ ...draft, members: [...draft.members, { selector: 'CONCEPTO', value: '', include: true, sign: 1, factor: '1' }] })}>Agregar miembro</button>
                <button type="button" onClick={() => run(async () => {
                  const body = { effectiveFrom: draft.effectiveFrom, rounding: draft.rounding, notes: draft.notes || undefined, members: draft.members.map((m) => ({ selector: m.selector, value: m.value, include: m.include, sign: Number(m.sign), factor: Number(m.factor) })) };
                  if (draft.id) await api.patch(`/accumulators/versions/${draft.id}`, body); else await api.post(`/accumulators/${selected.id}/versions`, body);
                  await load(selected.id);
                }, 'Versión guardada como borrador.')}>Guardar borrador</button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
