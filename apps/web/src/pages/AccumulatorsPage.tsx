import { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../api/client';

/**
 * ACUM-01 — Nómina › Acumuladores. Mantenedor integral: LEGALES (cuatro cuadrantes de la clasificación legal de
 * haberes), del SISTEMA (bases y totales del motor, solo lectura), CONFIGURABLES comunes y LOCALES por empresa.
 * Composición por versiones con fecha efectiva; circuito Borrador › En validación › Aprobada (otra persona) ›
 * Activa; simulación e impacto; dependencias; historial y auditoría. Las reglas las impone el backend.
 */
interface Member { selector: string; value: string; include: boolean; sign: number; factor: string | number; notes?: string | null }
interface Version {
  id: string; version: number; status: string; stage: string; effectiveFrom: string; effectiveTo: string | null; rounding: string; notes: string | null;
  createdBy: string | null; submittedBy: string | null; submittedAt: string | null; approvedBy: string | null; approvedAt: string | null; rejectedBy: string | null; rejectionReason: string | null;
  activatedBy: string | null; activatedAt: string | null; inactivatedBy: string | null; inactivationReason: string | null; members: Member[];
}
type Kind = 'LEGAL' | 'SISTEMA' | 'CONFIGURABLE' | 'LOCAL';
interface Ref { id: string; code: string; name: string }
interface Accumulator {
  id: string; code: string; name: string; description: string | null; purpose: string | null; kind: Kind; category: string; source: string | null; isSystem: boolean; isActive: boolean;
  legalEntityId: string | null; legalEntity: Ref | null; laborRegimeId: string | null; laborRegime: Ref | null; targetGroupId: string | null; targetGroup: Ref | null; copiedFromId: string | null; versions: Version[];
}
interface Dependency { id: string; code: string; kind: string; stage: string | null; feeds: string[]; dependsOn: string[]; readers: Array<{ concept: string; status: string; stage: string }> }
interface Concept { id: string; code: string; name: string; type: string; isActive?: boolean; pensionTaxable?: boolean; incomeTaxable?: boolean; isEmployerContribution?: boolean }
interface Check { errors: string[]; warnings: string[] }
interface Simulation {
  value: string | null; reason: string | null; included: Array<{ conceptCode: string; amount: string; member: string }>; excluded: Array<{ conceptCode: string; amount: string; member: string }>;
  notSelected: Array<{ conceptCode: string; amount: string }>; nested: Array<{ code: string; value: string | null }>;
  readers: Array<{ concept: string; status: string; stage: string; expression: string; simulated: string | null; note: string | null }>;
  dependencies: { direct: { accumulators: string[]; concepts: string[] }; indirect: string[]; dependents: string[] };
  diff: { previous: { version: number } | null; added: string[]; removed: string[]; changed: string[]; stageChanged: string | null };
  processes: Array<{ id: string; period: string; type: string; status: string; affected: boolean }>;
}
interface Audit { id: string; action: string; performedBy: string | null; createdAt: string; versionId: string | null; detail: Record<string, unknown> | null }

const KIND: Record<Kind, { label: string; color: string; hint: string }> = {
  LEGAL: { label: 'Legal', color: '#1d4ed8', hint: 'Clasificación legal primaria de haberes: cada haber en exactamente un cuadrante' },
  SISTEMA: { label: 'Sistema', color: '#6b7280', hint: 'Base o total calculado por la ruta legal del régimen (solo lectura)' },
  CONFIGURABLE: { label: 'Común', color: '#7c3aed', hint: 'Configurable común a todas las empresas' },
  LOCAL: { label: 'Local', color: '#047857', hint: 'Definido por la empresa (prefijo LOC_)' },
};
const SELECTORS: Record<string, string> = { CONCEPTO: 'Concepto', CUADRANTE: 'Cuadrante legal', MARCA: 'Marca', TIPO: 'Tipo de línea', ACUMULADOR: 'Otro acumulador' };
const FLAGS: Record<string, string> = { IMPONIBLE: 'Imponible (AFP)', SALUD: 'Afecto a salud', AFC: 'Afecto a seguro de cesantía', TRIBUTABLE: 'Tributable', LEGAL: 'Descuento legal' };
const TYPES: Record<string, string> = { HABER: 'Haber', DESCUENTO: 'Descuento', APORTE: 'Aporte del empleador' };
const QUADRANTS: Record<string, string> = { IMP_TRIB: 'Imponible y tributable', IMP_NO_TRIB: 'Imponible y no tributable', NO_IMP_TRIB: 'No imponible y tributable', NO_IMP_NO_TRIB: 'No imponible y no tributable' };
const STAGES: Record<string, string> = { PRE: 'PRE — lo leen fórmulas PRE y POST (solo conceptos explícitos calculados antes)', POST: 'POST — lo leen fórmulas POST (después de bases, cotizaciones e impuesto)', FINAL: 'FINAL — solo resultado, control y reportes' };
const STATUS: Record<string, { label: string; color: string }> = {
  DRAFT: { label: 'Borrador', color: '#e5e7eb' }, PENDING_APPROVAL: { label: 'En validación', color: '#fef9c3' }, APPROVED: { label: 'Aprobada', color: '#dbeafe' },
  ACTIVE: { label: 'Activa', color: '#dcfce7' }, INACTIVE: { label: 'Histórica', color: '#f3f4f6' }, REJECTED: { label: 'Rechazada', color: '#fee2e2' },
};
const CATEGORIES = ['HABERES', 'DESCUENTOS', 'BASE', 'TOTAL', 'APORTES', 'INFORMATIVO'];
const day = (d: string | null | undefined) => (d ? d.slice(0, 10) : '—');
const money = (v: string | number | null | undefined) => (v === null || v === undefined || v === '' ? '—' : Number(v).toLocaleString('es-CL', { maximumFractionDigits: 2 }));
const Badge = ({ text, color, fg }: { text: string; color: string; fg?: string }) => <span className="badge" style={{ background: color, color: fg ?? (color.startsWith('#') && color.length === 7 && parseInt(color.slice(1, 3), 16) < 140 ? '#fff' : '#1f2937') }}>{text}</span>;
const emptyDraft = { id: null as string | null, effectiveFrom: '', stage: 'POST', rounding: 'NINGUNO', notes: '', members: [] as Member[] };

export function AccumulatorsPage() {
  const [list, setList] = useState<Accumulator[]>([]);
  const [deps, setDeps] = useState<Dependency[]>([]);
  const [concepts, setConcepts] = useState<Concept[]>([]);
  const [entities, setEntities] = useState<Ref[]>([]);
  const [regimes, setRegimes] = useState<Ref[]>([]);
  const [groups, setGroups] = useState<Ref[]>([]);
  const [selected, setSelected] = useState<Accumulator | null>(null);
  const [tab, setTab] = useState<'composicion' | 'simulacion' | 'versiones' | 'dependencias' | 'historial'>('composicion');
  const [filter, setFilter] = useState({ kind: 'ALL', entity: 'ALL', q: '' });
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ code: '', name: '', description: '', purpose: '', category: 'BASE', legalEntityId: '', laborRegimeId: '', targetGroupId: '' });
  const [draft, setDraft] = useState(emptyDraft);
  const [check, setCheck] = useState<Check | null>(null);
  const [pick, setPick] = useState({ q: '', codes: [] as string[] });
  const [sim, setSim] = useState<{ amounts: Record<string, string>; payrollResultId: string; result: Simulation | null }>({ amounts: {}, payrollResultId: '', result: null });
  const [copy, setCopy] = useState({ open: false, code: '', name: '', legalEntityId: '', effectiveFrom: '' });
  const [inact, setInact] = useState({ open: false, effectiveTo: '', reason: '' });
  const [history, setHistory] = useState<{ audits: Audit[]; usage: Array<{ versionId: string; results: number }> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const load = async (keep?: string) => {
    const [a, d] = await Promise.all([api.get<Accumulator[]>('/accumulators'), api.get<Dependency[]>('/accumulators/dependencies').catch(() => [] as Dependency[])]);
    setList(a); setDeps(d);
    if (keep) { const s = a.find((x) => x.id === keep) ?? null; setSelected(s); if (s) edit(s); }
  };
  useEffect(() => {
    load().catch((e) => setError(e instanceof ApiError ? e.message : 'No se pudo cargar'));
    api.get<Concept[]>('/payroll-concepts').then(setConcepts).catch(() => undefined);
    api.get<Ref[]>('/legal-entities').then(setEntities).catch(() => undefined);
    api.get<Ref[]>('/labor-regimes').then(setRegimes).catch(() => undefined);
    api.get<Ref[]>('/target-groups').then(setGroups).catch(() => undefined);
  }, []);
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setError(null); setInfo(null);
    try { await fn(); if (ok) setInfo(ok); } catch (e) { setError(e instanceof ApiError ? e.message : 'Operación no permitida'); }
  };
  function edit(a: Accumulator) {
    const pending = a.versions.find((v) => v.status === 'DRAFT');
    const base = pending ?? a.versions.find((v) => v.status === 'ACTIVE') ?? a.versions[0];
    setDraft({ id: pending?.id ?? null, effectiveFrom: pending ? day(pending.effectiveFrom) : '', stage: base?.stage ?? (a.kind === 'LOCAL' ? 'PRE' : 'POST'), rounding: base?.rounding ?? 'NINGUNO', notes: pending?.notes ?? '', members: (base?.members ?? []).map((m) => ({ selector: m.selector, value: m.value, include: m.include, sign: m.sign, factor: String(m.factor), notes: m.notes })) });
    setCheck(null); setSim({ amounts: {}, payrollResultId: '', result: null }); setHistory(null);
  }
  const open = (a: Accumulator) => { setSelected(a); edit(a); setTab('composicion'); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const conceptName = (code: string) => concepts.find((c) => c.code === code)?.name ?? code;
  const setMember = (i: number, m: Partial<Member> | null) => { setDraft({ ...draft, members: m ? draft.members.map((x, j) => (j === i ? { ...x, ...m } : x)) : draft.members.filter((_, j) => j !== i) }); setCheck(null); };
  const valueOptions = (sel: string) => (sel === 'CONCEPTO' ? concepts.filter((c) => c.isActive !== false).map((c) => ({ id: c.code, label: `${c.code} — ${c.name}` }))
    : sel === 'MARCA' ? Object.entries(FLAGS).map(([id, label]) => ({ id, label }))
    : sel === 'TIPO' ? Object.entries(TYPES).map(([id, label]) => ({ id, label }))
    : sel === 'CUADRANTE' ? Object.entries(QUADRANTS).map(([id, label]) => ({ id, label }))
    : list.filter((a) => a.code !== selected?.code && (!a.legalEntityId || a.legalEntityId === selected?.legalEntityId)).map((a) => ({ id: a.code, label: `${a.code} — ${a.name}` })));
  const dep = (code: string, entity: string | null) => deps.find((d) => d.code === code && (d as unknown as { legalEntityId: string | null }).legalEntityId === entity) ?? deps.find((d) => d.code === code);
  const shown = useMemo(() => list.filter((a) => (filter.kind === 'ALL' || a.kind === filter.kind) && (filter.entity === 'ALL' || (filter.entity === 'COMUN' ? !a.legalEntityId : a.legalEntityId === filter.entity))
    && (!filter.q || `${a.code} ${a.name} ${a.purpose ?? ''}`.toLowerCase().includes(filter.q.toLowerCase()))), [list, filter]);
  const body = () => ({ effectiveFrom: draft.effectiveFrom, stage: draft.stage, rounding: draft.rounding, notes: draft.notes || undefined, members: draft.members.map((m) => ({ selector: m.selector, value: m.value, include: m.include, sign: Number(m.sign), factor: Number(m.factor) })) });
  const earnings = useMemo(() => concepts.filter((c) => c.type === 'EARNING' && c.isActive !== false && !c.isEmployerContribution), [concepts]);
  const pickable = earnings.filter((c) => !pick.q || `${c.code} ${c.name}`.toLowerCase().includes(pick.q.toLowerCase())).slice(0, 60);
  const pendingVersion = selected?.versions.find((v) => ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'].includes(v.status));
  const active = selected?.versions.find((v) => v.status === 'ACTIVE');
  const simConcepts = [...new Set(draft.members.filter((m) => m.selector === 'CONCEPTO').map((m) => m.value))];

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 style={{ marginBottom: 4 }}>Acumuladores</h1>
          <p className="hint" style={{ maxWidth: 980 }}>
            Bases de cálculo de la nómina. En las fórmulas se leen como <code>ACUM_CODIGO</code>. Cada cambio de composición es una versión nueva con fecha efectiva; las nóminas ya calculadas conservan la versión que usaron.
            Incluir un concepto en un acumulador no cambia su imponibilidad, tributabilidad ni clasificación contable.
          </p>
        </div>
        <button type="button" onClick={() => { setCreating(!creating); setForm({ ...form, legalEntityId: form.legalEntityId || entities[0]?.id || '' }); }}>{creating ? 'Cerrar' : 'Crear acumulador'}</button>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        {(Object.keys(KIND) as Kind[]).map((k) => <span key={k} title={KIND[k].hint}><Badge text={`${KIND[k].label}: ${list.filter((a) => a.kind === k).length}`} color={KIND[k].color} /></span>)}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {info && <p className="success">{info}</p>}

      {creating && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Nuevo acumulador local</h3>
          <p className="hint">Pertenece a una empresa y solo lo leen fórmulas de esa empresa. El prefijo <strong>LOC_</strong> se agrega automáticamente y evita colisiones con los acumuladores legales y del sistema.</p>
          <div className="form-grid">
            <label>Código<div style={{ display: 'flex', alignItems: 'center', gap: 4 }}><span className="muted">LOC_</span><input value={form.code.replace(/^LOC_/, '')} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_') })} maxLength={36} placeholder="BASE_AGUINALDO_NAVIDAD" /></div></label>
            <label>Nombre<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={150} /></label>
            <label>Empresa<select value={form.legalEntityId} onChange={(e) => setForm({ ...form, legalEntityId: e.target.value })}><option value="">Seleccionar…</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
            <label>Régimen laboral (opcional)<select value={form.laborRegimeId} onChange={(e) => setForm({ ...form, laborRegimeId: e.target.value })}><option value="">Todos los regímenes</option>{regimes.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
            <label>Grupo objetivo (opcional)<select value={form.targetGroupId} onChange={(e) => setForm({ ...form, targetGroupId: e.target.value })}><option value="">Sin restricción</option>{groups.map((x) => <option key={x.id} value={x.id}>{x.code} — {x.name}</option>)}</select></label>
            <label>Categoría<select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></label>
            <label style={{ gridColumn: 'span 2' }}>Finalidad<input value={form.purpose} onChange={(e) => setForm({ ...form, purpose: e.target.value })} maxLength={300} placeholder="Base del aguinaldo de Navidad, bono de vacaciones, control interno…" /></label>
            <label style={{ gridColumn: 'span 2' }}>Descripción<input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} maxLength={500} /></label>
          </div>
          <div className="row-actions">
            <button type="button" onClick={() => run(async () => {
              const a = await api.post<Accumulator>('/accumulators', { kind: 'LOCAL', code: form.code, name: form.name, description: form.description || undefined, purpose: form.purpose || undefined, category: form.category, legalEntityId: form.legalEntityId, laborRegimeId: form.laborRegimeId || undefined, targetGroupId: form.targetGroupId || undefined });
              setCreating(false); setForm({ code: '', name: '', description: '', purpose: '', category: 'BASE', legalEntityId: form.legalEntityId, laborRegimeId: '', targetGroupId: '' });
              await load(a.id); setTab('composicion');
            }, 'Acumulador creado: defina su composición, guárdela como borrador y envíela a validación.')}>Crear</button>
          </div>
        </div>
      )}

      {selected && (
        <div className="card" style={{ borderLeft: `4px solid ${KIND[selected.kind].color}` }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <h2 style={{ margin: 0 }}>{selected.code} <Badge text={KIND[selected.kind].label} color={KIND[selected.kind].color} /> {active && <Badge text={`v${active.version} activa · ${active.stage}`} color="#dcfce7" />}</h2>
              <div>{selected.name}{selected.purpose ? <span className="hint"> · {selected.purpose}</span> : null}</div>
              <div className="hint">{selected.legalEntity ? `Empresa: ${selected.legalEntity.name}` : 'Común a todas las empresas'}{selected.laborRegime ? ` · Régimen: ${selected.laborRegime.name}` : ''}{selected.targetGroup ? ` · Grupo objetivo: ${selected.targetGroup.code}` : ''} · Categoría {selected.category}</div>
            </div>
            <div className="row-actions">
              {selected.kind !== 'SISTEMA' && <button type="button" className="secondary" onClick={() => setCopy({ open: !copy.open, code: '', name: `Copia de ${selected.name}`, legalEntityId: selected.legalEntityId ?? entities[0]?.id ?? '', effectiveFrom: '' })}>Copiar</button>}
              {(selected.kind === 'LOCAL' || selected.kind === 'CONFIGURABLE') && active && <button type="button" className="secondary" onClick={() => setInact({ ...inact, open: !inact.open })}>Inactivar con fecha</button>}
              <button type="button" className="secondary" onClick={() => setSelected(null)}>Cerrar</button>
            </div>
          </div>
          {selected.kind === 'SISTEMA' && <p className="hint">Acumulador del sistema: proyecta <strong>{selected.source}</strong>, que calcula la ruta legal del régimen (topes, impuesto y totales). No suma conceptos ni admite miembros; sus bases legales no se modifican desde el mantenedor.</p>}
          {selected.kind === 'LEGAL' && <p className="hint">Acumulador legal primario: editable por versiones con aprobación de otra persona, pero cada haber queda en exactamente uno de los cuatro cuadrantes y en el que corresponde a sus atributos. Para mover un haber de cuadrante, reclasifíquelo en <em>Definición técnica de haberes</em>.</p>}
          {copy.open && (
            <div className="inline-form" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end', margin: '8px 0' }}>
              <label>Código nuevo<input value={copy.code} onChange={(e) => setCopy({ ...copy, code: e.target.value.toUpperCase() })} placeholder="LOC_…" /></label>
              <label>Nombre<input value={copy.name} onChange={(e) => setCopy({ ...copy, name: e.target.value })} /></label>
              <label>Empresa<select value={copy.legalEntityId} onChange={(e) => setCopy({ ...copy, legalEntityId: e.target.value })}>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
              <label>Vigente desde<input type="date" value={copy.effectiveFrom} onChange={(e) => setCopy({ ...copy, effectiveFrom: e.target.value })} /></label>
              <button type="button" onClick={() => run(async () => { const a = await api.post<Accumulator>(`/accumulators/${selected.id}/copy`, copy); setCopy({ ...copy, open: false }); await load(a.id); }, 'Copia creada como acumulador local con un borrador v1.')}>Crear copia</button>
            </div>
          )}
          {inact.open && (
            <div className="inline-form" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end', margin: '8px 0' }}>
              <label>Rige hasta<input type="date" value={inact.effectiveTo} onChange={(e) => setInact({ ...inact, effectiveTo: e.target.value })} /></label>
              <label style={{ minWidth: 320 }}>Motivo<input value={inact.reason} onChange={(e) => setInact({ ...inact, reason: e.target.value })} /></label>
              <button type="button" className="danger-btn" onClick={() => run(async () => { await api.post(`/accumulators/${selected.id}/inactivate`, { effectiveTo: inact.effectiveTo, reason: inact.reason }); setInact({ open: false, effectiveTo: '', reason: '' }); await load(selected.id); }, 'Acumulador inactivado con fecha efectiva (la historia se conserva).')}>Inactivar</button>
            </div>
          )}

          <div className="tabs" style={{ marginTop: 12 }}>
            {([['composicion', 'Composición'], ['simulacion', 'Simulación e impacto'], ['versiones', 'Versiones'], ['dependencias', 'Dependencias'], ['historial', 'Historial y auditoría']] as const).map(([k, l]) => (
              <button key={k} type="button" className={tab === k ? 'active' : ''} onClick={() => { setTab(k); if (k === 'historial') api.get<{ audits: Audit[]; usage: Array<{ versionId: string; results: number }> }>(`/accumulators/${selected.id}/history`).then(setHistory).catch(() => undefined); }}>{l}</button>
            ))}
          </div>

          {tab === 'composicion' && (selected.kind === 'SISTEMA' ? <p className="hint">Sin composición editable.</p> : (
            <>
              <h3>{draft.id ? `Editar borrador v${selected.versions.find((v) => v.id === draft.id)?.version}` : pendingVersion ? `Versión v${pendingVersion.version} ${STATUS[pendingVersion.status]?.label.toLowerCase()}: complétela o recházela para crear otra` : 'Nueva versión'}</h3>
              <div className="form-grid">
                <label>Vigente desde<input type="date" value={draft.effectiveFrom} onChange={(e) => setDraft({ ...draft, effectiveFrom: e.target.value })} /></label>
                <label>Etapa de evaluación<select value={draft.stage} onChange={(e) => { setDraft({ ...draft, stage: e.target.value }); setCheck(null); }}>{Object.entries(STAGES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
                <label>Política de redondeo<select value={draft.rounding} onChange={(e) => setDraft({ ...draft, rounding: e.target.value })}><option value="NINGUNO">Sin redondeo (centavos)</option><option value="PESO">Al peso</option></select></label>
                <label>Observaciones<input value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} /></label>
              </div>
              <table className="table nested">
                <thead><tr><th>Regla</th><th>Selector</th><th>Valor</th><th>Signo</th><th>Factor</th><th></th></tr></thead>
                <tbody>
                  {draft.members.map((m, i) => (
                    <tr key={i} style={{ background: m.include ? undefined : '#fff7ed' }}>
                      <td><select value={m.include ? 'IN' : 'EX'} onChange={(e) => setMember(i, { include: e.target.value === 'IN' })}><option value="IN">Incluir</option><option value="EX">Excluir</option></select></td>
                      <td><select value={m.selector} onChange={(e) => setMember(i, { selector: e.target.value, value: '' })}>{Object.entries(SELECTORS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></td>
                      <td><select value={m.value} onChange={(e) => setMember(i, { value: e.target.value })} style={{ maxWidth: 420 }}><option value="">Seleccionar…</option>{valueOptions(m.selector).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></td>
                      <td><select value={m.sign} onChange={(e) => setMember(i, { sign: Number(e.target.value) })}><option value={1}>+ suma</option><option value={-1}>− resta</option></select></td>
                      <td><input type="number" step="any" min="0" value={m.factor} onChange={(e) => setMember(i, { factor: e.target.value })} style={{ width: 90 }} /></td>
                      <td><button type="button" className="secondary" onClick={() => setMember(i, null)}>Quitar</button></td>
                    </tr>
                  ))}
                  {!draft.members.length && <tr><td colSpan={6} className="hint">Sin miembros: agregue conceptos del maestro o reglas.</td></tr>}
                </tbody>
              </table>
              <div className="panel" style={{ margin: '8px 0', padding: 8, border: '1px dashed #cbd5e1', borderRadius: 8 }}>
                <strong>Agregar haberes desde el Maestro de Conceptos</strong>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '6px 0' }}>
                  <input placeholder="Buscar por código o nombre" value={pick.q} onChange={(e) => setPick({ ...pick, q: e.target.value })} style={{ maxWidth: 320 }} />
                  <button type="button" disabled={!pick.codes.length} onClick={() => { setDraft({ ...draft, members: [...draft.members, ...pick.codes.filter((c) => !draft.members.some((m) => m.selector === 'CONCEPTO' && m.value === c)).map((c) => ({ selector: 'CONCEPTO', value: c, include: true, sign: 1, factor: '1' }))] }); setPick({ q: '', codes: [] }); setCheck(null); }}>Agregar {pick.codes.length || ''} seleccionado(s)</button>
                  <button type="button" className="secondary" onClick={() => setDraft({ ...draft, members: [...draft.members, { selector: 'CONCEPTO', value: '', include: true, sign: 1, factor: '1' }] })}>Agregar regla</button>
                </div>
                <div style={{ maxHeight: 200, overflow: 'auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: '4px 12px' }}>
                  {pickable.map((c) => (
                    <label key={c.code} style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 400 }} title={c.pensionTaxable ? (c.incomeTaxable ? QUADRANTS.IMP_TRIB : QUADRANTS.IMP_NO_TRIB) : c.incomeTaxable ? QUADRANTS.NO_IMP_TRIB : QUADRANTS.NO_IMP_NO_TRIB}>
                      <input type="checkbox" checked={pick.codes.includes(c.code)} disabled={draft.members.some((m) => m.selector === 'CONCEPTO' && m.value === c.code && m.include)} onChange={(e) => setPick({ ...pick, codes: e.target.checked ? [...pick.codes, c.code] : pick.codes.filter((x) => x !== c.code) })} />
                      <span><code>{c.code}</code> <span className="hint">{c.name}</span></span>
                    </label>
                  ))}
                </div>
              </div>
              {check && (
                <div style={{ margin: '8px 0' }}>
                  {check.errors.length ? <div className="error"><strong>No se puede guardar:</strong><ul>{check.errors.map((e) => <li key={e}>{e}</li>)}</ul></div> : <p className="success">Composición válida{check.warnings.length ? ' con advertencias' : ''}.</p>}
                  {!!check.warnings.length && <ul className="hint">{check.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
                </div>
              )}
              <div className="row-actions">
                <button type="button" className="secondary" onClick={() => run(async () => setCheck(await api.post<Check>(`/accumulators/${selected.id}/validate`, body())))}>Validar</button>
                <button type="button" disabled={!draft.id && !!pendingVersion} onClick={() => run(async () => {
                  if (draft.id) await api.patch(`/accumulators/versions/${draft.id}`, body()); else await api.post(`/accumulators/${selected.id}/versions`, body());
                  await load(selected.id);
                }, 'Versión guardada como borrador.')}>Guardar borrador</button>
                {draft.id && <button type="button" onClick={() => run(async () => { await api.post(`/accumulators/versions/${draft.id}/submit`, {}); await load(selected.id); }, 'Enviada a validación: debe aprobarla otra persona.')}>Enviar a validación</button>}
              </div>
            </>
          ))}

          {tab === 'versiones' && (
            <table className="table nested">
              <thead><tr><th>Versión</th><th>Vigencia</th><th>Etapa</th><th>Composición</th><th>Estado</th><th>Trazabilidad</th><th>Acciones</th></tr></thead>
              <tbody>{selected.versions.map((v) => (
                <tr key={v.id}>
                  <td>v{v.version}</td><td>{day(v.effectiveFrom)} a {v.effectiveTo ? day(v.effectiveTo) : 'vigente'}</td><td>{v.stage}</td>
                  <td className="hint">{v.members.map((m) => `${m.include ? '+' : '−'} ${SELECTORS[m.selector] ?? m.selector} ${m.selector === 'CUADRANTE' ? QUADRANTS[m.value] : m.value}${Number(m.factor) !== 1 ? ` × ${Number(m.factor)}` : ''}${m.sign === -1 ? ' (resta)' : ''}`).join('; ') || (selected.kind === 'SISTEMA' ? `proyección de ${selected.source}` : '—')}</td>
                  <td><Badge text={STATUS[v.status]?.label ?? v.status} color={STATUS[v.status]?.color ?? '#e5e7eb'} /></td>
                  <td className="hint">Preparó {v.createdBy ?? '—'}{v.submittedBy ? ` · envió ${v.submittedBy}` : ''}{v.approvedBy ? ` · aprobó ${v.approvedBy}` : ''}{v.rejectedBy ? ` · rechazó ${v.rejectedBy}: ${v.rejectionReason}` : ''}{v.activatedAt ? ` · activó ${v.activatedBy ?? '—'} el ${day(v.activatedAt)}` : ''}{v.inactivatedBy ? ` · inactivó ${v.inactivatedBy}: ${v.inactivationReason}` : ''}</td>
                  <td>
                    {v.status === 'DRAFT' && <button type="button" onClick={() => run(async () => { await api.post(`/accumulators/versions/${v.id}/submit`, {}); await load(selected.id); }, 'Enviada a validación.')}>Enviar</button>}
                    {v.status === 'PENDING_APPROVAL' && <>
                      <button type="button" onClick={() => run(async () => { await api.post(`/accumulators/versions/${v.id}/approve`, {}); await load(selected.id); }, 'Versión aprobada.')}>Aprobar</button>{' '}
                      <button type="button" className="secondary" onClick={() => { const reason = window.prompt('Motivo del rechazo'); if (reason) run(async () => { await api.post(`/accumulators/versions/${v.id}/reject`, { reason }); await load(selected.id); }, 'Versión rechazada.'); }}>Rechazar</button>
                    </>}
                    {(v.status === 'APPROVED' || (v.status === 'DRAFT' && selected.kind === 'CONFIGURABLE')) && <button type="button" onClick={() => run(async () => { await api.post(`/accumulators/versions/${v.id}/activate`, {}); await load(selected.id); }, 'Versión activada (la anterior rige hasta el día previo).')}>Activar</button>}
                  </td>
                </tr>
              ))}</tbody>
            </table>
          )}

          {tab === 'simulacion' && (selected.kind === 'SISTEMA' ? <p className="hint">Los acumuladores del sistema se consultan en la trazabilidad de cada liquidación.</p> : (
            <>
              <p className="hint">Simula la composición del editor (borrador o versión vigente) sin modificar nóminas: con importes de prueba por concepto o con las líneas de una liquidación existente (solo lectura).</p>
              <div className="form-grid">
                {simConcepts.map((c) => <label key={c}>{c}<span className="hint"> {conceptName(c)}</span><input type="number" value={sim.amounts[c] ?? ''} onChange={(e) => setSim({ ...sim, amounts: { ...sim.amounts, [c]: e.target.value } })} /></label>)}
                <label>O bien, Id de una liquidación<input value={sim.payrollResultId} onChange={(e) => setSim({ ...sim, payrollResultId: e.target.value })} placeholder="opcional" /></label>
              </div>
              <button type="button" disabled={!selected.versions.length} onClick={() => run(async () => {
                const v = selected.versions.find((x) => x.id === draft.id) ?? pendingVersion ?? active ?? selected.versions[0];
                const result = await api.post<Simulation>(`/accumulators/versions/${v.id}/simulate`, sim.payrollResultId ? { payrollResultId: sim.payrollResultId, members: body().members, stage: draft.stage, rounding: draft.rounding } : { lines: Object.entries(sim.amounts).filter(([, a]) => a !== '').map(([conceptCode, amount]) => ({ conceptCode, amount: Number(amount) })), members: body().members, stage: draft.stage, rounding: draft.rounding });
                setSim({ ...sim, result });
              })}>Simular</button>
              {sim.result && (
                <div style={{ marginTop: 12 }}>
                  <div className="kpi-grid" style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                    <div className="kpi-card" style={{ padding: 12, border: '1px solid #e5e7eb', borderRadius: 8 }}><div className="kpi-label">Resultado simulado</div><div className="kpi-value" style={{ fontSize: 24, fontWeight: 700 }}>$ {money(sim.result.value)}</div>{sim.result.reason && <div className="hint">{String(sim.result.reason)}</div>}</div>
                    {sim.result.readers.map((r) => <div key={r.concept} className="kpi-card" style={{ padding: 12, border: '1px solid #e5e7eb', borderRadius: 8 }}><div className="kpi-label">{r.concept} ({r.stage}, {r.status})</div><div className="kpi-value" style={{ fontSize: 20, fontWeight: 700 }}>{r.simulated !== null ? `$ ${money(r.simulated)}` : '—'}</div><div className="hint"><code>{r.expression}</code>{r.note ? ` · ${r.note}` : ''}</div></div>)}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))', gap: 12, marginTop: 12 }}>
                    <div><strong>Conceptos incorporados</strong><ul>{sim.result.included.map((l, i) => <li key={i}>{l.conceptCode}: $ {money(l.amount)} <span className="hint">({l.member})</span></li>)}{sim.result.nested.map((n) => <li key={n.code}>{n.code}: $ {money(n.value)} <span className="hint">(acumulador)</span></li>)}</ul></div>
                    <div><strong>Conceptos excluidos</strong><ul>{sim.result.excluded.map((l, i) => <li key={i}>{l.conceptCode}: $ {money(l.amount)} <span className="hint">({l.member})</span></li>)}{sim.result.notSelected.map((l, i) => <li key={`n${i}`} className="hint">{l.conceptCode}: no seleccionado</li>)}{!sim.result.excluded.length && !sim.result.notSelected.length && <li className="hint">—</li>}</ul></div>
                    <div><strong>Diferencias con la versión anterior</strong>{sim.result.diff.previous ? <ul>{sim.result.diff.added.map((x) => <li key={x}>Agregado {x}</li>)}{sim.result.diff.removed.map((x) => <li key={x}>Quitado {x}</li>)}{sim.result.diff.changed.map((x) => <li key={x}>Cambiado {x}</li>)}{sim.result.diff.stageChanged && <li>Etapa {sim.result.diff.stageChanged}</li>}{!sim.result.diff.added.length && !sim.result.diff.removed.length && !sim.result.diff.changed.length && <li className="hint">Sin cambios</li>}</ul> : <p className="hint">Primera versión.</p>}</div>
                    <div><strong>Dependencias</strong><p className="hint">Directas: {[...sim.result.dependencies.direct.concepts, ...sim.result.dependencies.direct.accumulators].join(', ') || '—'}<br />Indirectas: {sim.result.dependencies.indirect.map((x) => x.slice(2)).join(', ') || '—'}<br />Dependientes (fórmulas y acumuladores): {sim.result.dependencies.dependents.map((x) => x.slice(2)).join(', ') || '—'}</p></div>
                    <div><strong>Procesos de nómina potencialmente afectados</strong><ul>{sim.result.processes.map((p) => <li key={p.id}>{p.period} {p.type} — {p.status}{p.affected ? '' : ' (cerrado: no se recalcula)'}</li>)}{!sim.result.processes.length && <li className="hint">Ninguno desde la vigencia</li>}</ul></div>
                  </div>
                </div>
              )}
            </>
          ))}

          {tab === 'dependencias' && (() => { const d = dep(selected.code, selected.legalEntityId); return (
            <div className="hint">
              <p><strong>Lo alimentan:</strong> {selected.kind === 'SISTEMA' ? 'Reglas legales del régimen' : d?.feeds.join(', ') || '—'}</p>
              <p><strong>Acumuladores miembros:</strong> {d?.dependsOn.join(', ') || '—'}</p>
              <p><strong>Fórmulas que lo leen:</strong> {d?.readers.map((r) => `${r.concept} (${r.stage}, ${r.status})`).join(', ') || '—'}</p>
              <p><strong>Acumuladores que lo incluyen:</strong> {deps.filter((x) => x.dependsOn.includes(selected.code)).map((x) => x.code).join(', ') || '—'}</p>
            </div>
          ); })()}

          {tab === 'historial' && (
            history ? (
              <table className="table nested">
                <thead><tr><th>Fecha</th><th>Acción</th><th>Usuario</th><th>Versión</th><th>Detalle</th></tr></thead>
                <tbody>{history.audits.map((a) => (
                  <tr key={a.id}><td>{new Date(a.createdAt).toLocaleString('es-CL')}</td><td>{a.action}</td><td>{a.performedBy ?? '—'}</td><td>{selected.versions.find((v) => v.id === a.versionId)?.version ? `v${selected.versions.find((v) => v.id === a.versionId)!.version}` : '—'}</td><td className="hint" style={{ maxWidth: 520, wordBreak: 'break-word' }}>{a.detail ? JSON.stringify(a.detail).slice(0, 300) : ''}</td></tr>
                ))}</tbody>
                <tfoot><tr><td colSpan={5} className="hint">Uso en liquidaciones: {history.usage.map((u) => `v${selected.versions.find((v) => v.id === u.versionId)?.version ?? '?'}: ${u.results}`).join(' · ') || 'ninguno'} (las versiones usadas no se modifican ni se eliminan).</td></tr></tfoot>
              </table>
            ) : <p className="hint">Cargando…</p>
          )}
        </div>
      )}

      <div className="card">
        <div className="form-grid">
          <label>Clase<select value={filter.kind} onChange={(e) => setFilter({ ...filter, kind: e.target.value })}><option value="ALL">Todas</option>{(Object.keys(KIND) as Kind[]).map((k) => <option key={k} value={k}>{KIND[k].label}</option>)}</select></label>
          <label>Ámbito<select value={filter.entity} onChange={(e) => setFilter({ ...filter, entity: e.target.value })}><option value="ALL">Todos</option><option value="COMUN">Comunes</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <label>Buscar<input value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} placeholder="Código, nombre o finalidad" /></label>
        </div>
        <table className="table">
          <thead><tr><th>Código</th><th>Nombre</th><th>Clase</th><th>Ámbito</th><th>Versión vigente</th><th>Lo alimentan</th><th>Lo leen</th><th></th></tr></thead>
          <tbody>
            {shown.map((a) => {
              const act = a.versions.find((v) => v.status === 'ACTIVE');
              const pend = a.versions.find((v) => ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'].includes(v.status));
              const d = dep(a.code, a.legalEntityId);
              return (
                <tr key={a.id} style={{ background: selected?.id === a.id ? '#eef2ff' : undefined }}>
                  <td><code>{a.code}</code></td><td>{a.name}<div className="hint">{a.purpose ?? a.category}</div></td>
                  <td><Badge text={KIND[a.kind].label} color={KIND[a.kind].color} /></td>
                  <td className="hint">{a.legalEntity?.name ?? 'Común'}{a.laborRegime ? ` · ${a.laborRegime.code}` : ''}</td>
                  <td className="hint">{act ? `v${act.version} · ${act.stage} · desde ${day(act.effectiveFrom)}${act.effectiveTo ? ` hasta ${day(act.effectiveTo)}` : ''}` : 'sin versión activa'}{pend ? <div><Badge text={`v${pend.version} ${STATUS[pend.status].label.toLowerCase()}`} color={STATUS[pend.status].color} /></div> : null}</td>
                  <td className="hint">{a.kind === 'SISTEMA' ? `Motor: ${a.source}` : (d?.feeds ?? []).slice(0, 6).join(', ') + ((d?.feeds.length ?? 0) > 6 ? ` y ${d!.feeds.length - 6} más` : '') || '—'}</td>
                  <td className="hint">{(d?.readers ?? []).map((r) => r.concept).join(', ') || '—'}</td>
                  <td><button type="button" onClick={() => open(a)}>Ver</button></td>
                </tr>
              );
            })}
            {!shown.length && <tr><td colSpan={8} className="hint">Sin acumuladores para el filtro.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
