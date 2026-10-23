import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { ProcedureSheet, type ProcedureSheetData } from './ProcedureSheet';

type Status = 'DRAFT' | 'TESTING' | 'PENDING_APPROVAL' | 'APPROVED' | 'ACTIVE' | 'INACTIVE' | 'REJECTED';
interface Condition { code: string; label: string; expression: string }
interface Operation { code: string; label: string; condition?: string | null; expression: string; output: 'VARIABLE' | 'LINE'; conceptCode?: string | null; employerCost?: boolean; emit?: 'IF_POSITIVE' | 'ALWAYS'; rounding?: string }
type Kind = 'APPLICABILITY' | 'DEFINITION' | 'DOCUMENTATION';
interface Documentation { functional: string; normativeBasis: string[]; references?: Array<{ title: string; url?: string }> }
interface Version {
  id: string; procedureCode: string; version: number; status: Status; kind: Kind; definition: ({ operations: Operation[] } & Partial<Documentation>) | null; effectiveFrom: string; effectiveTo: string | null;
  coverage: Record<string, string[]>; conditions: Condition[]; exclusionNote: string | null; notes: string | null;
  createdBy: string | null; approvedBy: string | null; approvedAt: string | null; activatedBy: string | null;
}
interface Procedure {
  code: string; version: number; kind: string; description: string; regimes: string[]; dependsOn: string[]; concepts: string[]; parameterCodes: string[];
  applicabilityConfigurable: boolean; activeVersionId: string | null; versions: Version[];
  definitionEditable: boolean; activeDefinitionId: string | null; inputs: Array<{ code: string; description: string; source: string }>; definitionTemplate: { operations: Operation[] } | null; sheet: ProcedureSheetData | null;
}
interface Option { id: string; code: string; name: string; laborRegimeId?: string }
interface Catalog {
  procedures: Procedure[]; configurableFormulasActive: number;
  configurable: Array<{ formulaId: string; conceptCode: string; conceptName: string; type: string; version: number; status: string; regime: string; from: string; to: string | null; expression: string; dependsOn: string[]; proportional: boolean; legalInstrument: string | null }>; coverageCriteria: Array<{ key: string; label: string; item: string }>;
  regimes: Option[]; contractTypes: Option[]; categories: Option[]; functions: Array<{ code: string; description: string; params: Array<{ name: string }> }>; temporal: string[];
}
interface Process { id: string; type: string; status: string; payrollPeriod: { year: number; month: number }; legalEntity: { name: string }; laborRegime: { name: string } }
interface Check { kind: string; code: string; label: string; result: string; detail: string }
interface Simulation {
  id: string; version: number; period: string; scope: string; kind?: Kind;
  summary: { evaluated: number; contracts: number; applicable: number; excluded: number; notVerifiable: number; withoutLegalEngine: number; changedEmployees: number; currentTotal: string; simulatedTotal: string; difference: string; equivalent: boolean };
  results: Array<{ employeeId: string; name: string; outcome: string; legalEngine: boolean; message: string | null; applicability: Array<{ contractId: string; applicable: boolean; verdict: string; reason: string | null; checks: Check[] }>; lines: Array<{ conceptCode: string; contractId: string | null; current: string; simulated: string; difference: string }> }>;
}

const STATUS: Record<Status, string> = { DRAFT: 'Borrador', TESTING: 'En prueba', PENDING_APPROVAL: 'Pendiente de aprobación', APPROVED: 'Aprobada', ACTIVE: 'Activa', INACTIVE: 'Inactiva', REJECTED: 'Rechazada' };
const VKIND: Record<Kind, string> = { APPLICABILITY: 'Aplicabilidad', DEFINITION: 'Definición (sombra)', DOCUMENTATION: 'Documentación' };
const KIND: Record<string, string> = { LEGAL: 'Legal', CORE: 'Antecedentes', CONFIGURABLE: 'Conceptos configurables' };
const money = (v: string) => Number(v).toLocaleString('es-CL');
const emptyDraft = () => ({ kind: 'APPLICABILITY' as Kind, operations: [] as Operation[], functional: '', normativeBasis: '', references: '', effectiveFrom: '', effectiveTo: '', coverage: { laborRegimeIds: [], contractTypeIds: [], staffCategoryIds: [] } as Record<string, string[]>, conditions: [] as Condition[], exclusionNote: '', notes: '' });

function Checklist({ label, options, value, onChange }: { label: string; options: Option[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <fieldset className="check-grid" style={{ border: '1px solid var(--border)', borderRadius: 6, padding: '0.5rem 0.75rem' }}>
      <legend>{label} {value.length ? `(${value.length})` : '(sin restricción)'}</legend>
      {options.map((o) => (
        <label key={o.id}><input type="checkbox" checked={value.includes(o.id)} onChange={(e) => onChange(e.target.checked ? [...value, o.id] : value.filter((x) => x !== o.id))} /> {o.name}</label>
      ))}
    </fieldset>
  );
}

/**
 * PROC-001 — Procedimientos de cálculo: catálogo del motor (legales, antecedentes y conceptos
 * configurables) y, para los procedimientos legales configurables, versiones de aplicabilidad
 * por régimen jurídico, tipo de contrato, estamento y condiciones; simulación con comparación
 * frente al comportamiento vigente; aprobación, activación con vigencia y trazabilidad.
 * La regla legal del procedimiento no se edita aquí: solo a quién aplica.
 */
export function ProceduresTab({ isAdmin }: { isAdmin: boolean }) {
  const [cat, setCat] = useState<Catalog | null>(null);
  const [processes, setProcesses] = useState<Process[]>([]);
  const [code, setCode] = useState('CT-06');
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [draft, setDraft] = useState(emptyDraft());
  const [processId, setProcessId] = useState('');
  const [sim, setSim] = useState<Simulation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [editorMsg, setEditorMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const fail = (err: unknown) => setError(err instanceof ApiError ? err.message : 'Acción no permitida');

  async function load() { setCat(await api.get<Catalog>('/calculation-procedures')); }
  useEffect(() => {
    void load().catch(fail);
    api.get<Process[]>('/payroll-processes').then((p) => setProcesses(p.filter((x) => x.type === 'REGULAR'))).catch(() => undefined);
  }, []);

  const proc = cat?.procedures.find((p) => p.code === code);
  const name = (list: Option[], ids: string[] | undefined) => (ids ?? []).map((id) => list.find((o) => o.id === id)?.name ?? id).join(', ');

  async function run(action: () => Promise<unknown>, ok: string) {
    setError(null); setInfo(null);
    try { await action(); setInfo(ok); await load(); } catch (err) { fail(err); }
  }
  function startNew(from?: Version, kind: Kind = from?.kind ?? 'APPLICABILITY') {
    setEditing('new');
    setEditorMsg(null);
    if (kind === 'DOCUMENTATION') {
      const base = from?.definition ?? proc?.sheet?.documentation;
      setDraft({ ...emptyDraft(), kind, functional: base?.functional ?? '', normativeBasis: (base?.normativeBasis ?? []).join('\n'), references: (base?.references ?? []).map((r) => (r.url ? `${r.title} | ${r.url}` : r.title)).join('\n') });
      return;
    }
    if (kind === 'DEFINITION') { setDraft({ ...emptyDraft(), kind, operations: (from?.definition ?? proc?.definitionTemplate)?.operations.map((o) => ({ ...o })) ?? [] }); return; }
    setDraft(from ? { ...emptyDraft(), kind: 'APPLICABILITY', operations: [], effectiveFrom: '', effectiveTo: '', coverage: { laborRegimeIds: [], contractTypeIds: [], staffCategoryIds: [], ...from.coverage }, conditions: from.conditions, exclusionNote: from.exclusionNote ?? '', notes: '' } : emptyDraft());
  }
  function startEdit(v: Version) {
    setEditing(v.id);
    setEditorMsg(null);
    setDraft({ ...emptyDraft(), kind: v.kind ?? 'APPLICABILITY', functional: v.definition?.functional ?? '', normativeBasis: (v.definition?.normativeBasis ?? []).join('\n'), references: (v.definition?.references ?? []).map((r) => (r.url ? `${r.title} | ${r.url}` : r.title)).join('\n'), operations: v.definition?.operations?.map((o) => ({ ...o })) ?? [], effectiveFrom: v.effectiveFrom, effectiveTo: v.effectiveTo ?? '', coverage: { laborRegimeIds: [], contractTypeIds: [], staffCategoryIds: [], ...v.coverage }, conditions: v.conditions, exclusionNote: v.exclusionNote ?? '', notes: v.notes ?? '' });
  }
  const docBody = () => ({
    functional: draft.functional,
    normativeBasis: draft.normativeBasis.split('\n').map((x) => x.trim()).filter(Boolean),
    references: draft.references.split('\n').map((x) => x.trim()).filter(Boolean).map((x) => { const [title, url] = x.split('|').map((y) => y.trim()); return url ? { title, url } : { title }; }),
  });
  const body = () => (draft.kind === 'DOCUMENTATION'
    ? { kind: draft.kind, effectiveFrom: draft.effectiveFrom, effectiveTo: draft.effectiveTo || null, definition: docBody(), notes: draft.notes || undefined }
    : draft.kind === 'DEFINITION'
    ? { kind: draft.kind, effectiveFrom: draft.effectiveFrom, effectiveTo: draft.effectiveTo || null, definition: { operations: draft.operations }, notes: draft.notes || undefined }
    : { effectiveFrom: draft.effectiveFrom, effectiveTo: draft.effectiveTo || null, coverage: draft.coverage, conditions: draft.conditions.filter((c) => c.expression.trim()), exclusionNote: draft.exclusionNote || undefined, notes: draft.notes || undefined });
  const save = () => run(async () => {
    if (editing === 'new') await api.post('/calculation-procedures/versions', { procedureCode: code, ...body() });
    else { const { kind: _k, ...rest } = body() as Record<string, unknown>; void _k; await api.patch(`/calculation-procedures/versions/${editing}`, rest); }
    setEditing(null);
  }, 'Versión guardada en borrador.');
  async function validate() {
    setError(null); setInfo(null); setEditorMsg(null);
    try {
      const r = await api.post<{ errors: string[] }>('/calculation-procedures/validate', { procedureCode: code, ...body(), kind: draft.kind ?? 'APPLICABILITY' });
      const text = r.errors.length ? r.errors.join(' · ') : 'Definición válida.';
      if (r.errors.length) setError(text); else setInfo(text);
      setEditorMsg({ ok: !r.errors.length, text });
    } catch (err) { fail(err); setEditorMsg({ ok: false, text: err instanceof ApiError ? err.message : 'No se pudo validar' }); }
  }
  async function simulate(v: Version) {
    setError(null); setInfo(null); setSim(null);
    if (!processId) { setError('Seleccione el proceso de nómina sobre el que simular'); return; }
    try { setSim(await api.post<Simulation>(`/calculation-procedures/versions/${v.id}/simulate`, { processId, scope: 'GLOBAL' })); await load(); } catch (err) { fail(err); }
  }
  const act = (v: Version, step: string, ok: string) => run(() => (step === 'delete' ? api.delete(`/calculation-procedures/versions/${v.id}`) : api.post(`/calculation-procedures/versions/${v.id}/${step}`, {})), ok);

  if (!cat) return <p>{error ?? 'Cargando procedimientos…'}</p>;
  return (
    <div>
      <p className="hint">
        Procedimientos del motor de cálculo. Los legales calculan los conceptos normativos con su regla fija; aquí se configura, versiona
        y aprueba <strong>a quién aplican</strong> (régimen jurídico, tipo de contrato, estamento y condiciones). Sin versión activa, el
        procedimiento se ejecuta como hasta ahora. Los conceptos configurables ({cat.configurableFormulasActive} fórmulas activas) se
        administran en el Maestro de conceptos y en la pestaña Fórmulas.
      </p>
      {error && <p className="error">{error}</p>}
      {info && <p className="hint">{info}</p>}

      <table className="table">
        <thead><tr><th>Procedimiento</th><th>Tipo</th><th>Conceptos</th><th>Depende de</th><th>Aplicabilidad</th></tr></thead>
        <tbody>
          {cat.procedures.map((p) => (
            <tr key={p.code} onClick={() => { setCode(p.code); setEditing(null); setSim(null); }} style={{ cursor: 'pointer', background: p.code === code ? '#eef2ff' : undefined }}>
              <td><strong>{p.code}</strong> v{p.version}<div className="hint">{p.description}</div></td>
              <td>{KIND[p.kind] ?? p.kind}</td>
              <td>{p.concepts.join(', ') || '—'}</td>
              <td>{p.dependsOn.join(', ') || '—'}</td>
              <td>{p.applicabilityConfigurable ? (p.activeVersionId ? `Configurada (v${p.versions.find((v) => v.id === p.activeVersionId)?.version})` : 'Configurable — sin versión (original)') : 'No configurable (etapa siguiente)'}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3>Procedimientos configurables (conceptos del Maestro)</h3>
      <p className="hint">Se crean y versionan en el Maestro de conceptos (fórmula, condiciones, cobertura, dependencias, proporcionalidad y redondeo) y el motor los ejecuta en CORE-FORMULAS. <a href="/concept-master">Crear o modificar un procedimiento configurable</a></p>
      <table className="table">
        <thead><tr><th>Concepto</th><th>Versión</th><th>Régimen</th><th>Vigencia</th><th>Fórmula</th><th>Depende de</th><th>Estado</th></tr></thead>
        <tbody>
          {cat.configurable.map((f) => (
            <tr key={f.formulaId}>
              <td><strong>{f.conceptCode}</strong> {f.conceptName}{f.legalInstrument && <div className="hint">{f.legalInstrument}</div>}</td>
              <td>v{f.version}{f.proportional ? <div className="hint">proporcional</div> : null}</td>
              <td>{f.regime}</td>
              <td>{f.from} a {f.to ?? 'vigente'}</td>
              <td style={{ fontFamily: 'monospace' }}>{f.expression}</td>
              <td>{f.dependsOn.join(', ') || '—'}</td>
              <td>{STATUS[f.status as Status] ?? f.status}</td>
            </tr>
          ))}
          {!cat.configurable.length && <tr><td colSpan={7} className="empty">Sin procedimientos configurables.</td></tr>}
        </tbody>
      </table>

      {proc?.sheet && <ProcedureSheet sheet={proc.sheet} />}

      {proc && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>{proc.code} — {proc.description}</h3>
          <p className="hint">Parámetros legales: {proc.parameterCodes.join(', ') || '—'} · Regímenes del motor: {proc.regimes.join(', ')}</p>
          {!proc.applicabilityConfigurable && !proc.definitionEditable && <p className="hint">Este procedimiento admite versiones de documentación; la aplicabilidad y la definición configurable se habilitan progresivamente.</p>}
          {(

            <>
              <div className="form-grid">
                <label>Proceso para simular
                  <select value={processId} onChange={(e) => setProcessId(e.target.value)}>
                    <option value="">Seleccione…</option>
                    {processes.map((p) => <option key={p.id} value={p.id}>{p.payrollPeriod.month}/{p.payrollPeriod.year} · {p.laborRegime.name} · {p.legalEntity.name}</option>)}
                  </select>
                </label>
              </div>
              <table className="table">
                <thead><tr><th>Versión</th><th>Vigencia</th><th>Aplica a / Definición</th><th>Condiciones / operaciones</th><th>Estado</th><th></th></tr></thead>
                <tbody>
                  {proc.versions.map((v) => (
                    <tr key={v.id}>
                      <td>v{v.version}<div className="hint">{VKIND[v.kind ?? 'APPLICABILITY']}</div></td>
                      <td>{v.effectiveFrom} a {v.effectiveTo ?? 'vigente'}</td>
                      <td>
                        {v.coverage.laborRegimeIds?.length ? <div>Régimen: {name(cat.regimes, v.coverage.laborRegimeIds)}</div> : null}
                        {v.coverage.contractTypeIds?.length ? <div>Tipo de contrato: {name(cat.contractTypes, v.coverage.contractTypeIds)}</div> : null}
                        {v.coverage.staffCategoryIds?.length ? <div>Estamento: {name(cat.categories, v.coverage.staffCategoryIds)}</div> : null}
                        {v.exclusionNote && <div className="hint">Exclusión: {v.exclusionNote}</div>}
                        {v.kind === 'DEFINITION' && <div>{v.definition?.operations?.filter((o) => o.output === 'LINE').map((o) => o.conceptCode).join(', ')}</div>}
                        {v.kind === 'DOCUMENTATION' && <div>{v.definition?.functional}</div>}
                      </td>
                      <td style={{ fontFamily: 'monospace' }}>{v.conditions.map((c) => <div key={c.code}>{c.code}: {c.expression}</div>)}{v.definition?.operations?.map((o) => <div key={o.code}>{o.code} = {o.expression}</div>)}{v.kind === 'DOCUMENTATION' && v.definition?.normativeBasis?.map((n, i) => <div key={i} style={{ fontFamily: 'inherit' }}>{n}</div>)}{!v.conditions.length && !v.definition && '—'}</td>
                      <td>{STATUS[v.status]}{v.approvedBy && <div className="hint">Aprobada por {v.approvedBy}</div>}{v.activatedBy && <div className="hint">Activada por {v.activatedBy}</div>}</td>
                      <td className="row-actions">
                        {v.status === 'DRAFT' && <><button onClick={() => startEdit(v)}>Editar</button><button onClick={() => act(v, 'submit-test', 'Versión en prueba.')}>Pasar a prueba</button><button onClick={() => act(v, 'delete', 'Borrador eliminado.')}>Eliminar</button></>}
                        {v.kind !== 'DOCUMENTATION' && ['DRAFT', 'TESTING', 'PENDING_APPROVAL', 'APPROVED', 'ACTIVE'].includes(v.status) && <button onClick={() => simulate(v)}>Simular</button>}
                        {v.status === 'TESTING' && <button onClick={() => act(v, 'submit-approval', 'Enviada a aprobación.')}>Enviar a aprobación</button>}
                        {isAdmin && v.status === 'PENDING_APPROVAL' && <><button onClick={() => act(v, 'approve', 'Versión aprobada.')}>Aprobar</button><button onClick={() => act(v, 'reject', 'Versión rechazada.')}>Rechazar</button></>}
                        {isAdmin && v.status === 'APPROVED' && <button onClick={() => act(v, 'activate', 'Versión activa: rige desde su vigencia.')}>Activar</button>}
                        {isAdmin && v.status === 'ACTIVE' && <button onClick={() => act(v, 'deactivate', 'Versión desactivada.')}>Desactivar</button>}
                        <button onClick={() => startNew(v)}>Nueva versión desde esta</button>
                      </td>
                    </tr>
                  ))}
                  {!proc.versions.length && <tr><td colSpan={6} className="empty">Sin versiones: el procedimiento se ejecuta con su comportamiento original.</td></tr>}
                </tbody>
              </table>
              {!editing && (
                <div className="row-actions">
                  {proc.applicabilityConfigurable && <button onClick={() => startNew(undefined, 'APPLICABILITY')}>Nueva versión de aplicabilidad</button>}
                  {proc.definitionEditable && <button onClick={() => startNew(undefined, 'DEFINITION')}>Nueva definición (desde la regla legal)</button>}
                  <button onClick={() => startNew(undefined, 'DOCUMENTATION')}>Nueva versión de documentación</button>
                </div>
              )}
              {proc.definitionEditable && <p className="hint">Una definición se evalúa en paralelo al algoritmo legal y se compara línea a línea (traza y simulación). Los montos oficiales siguen siendo los del algoritmo legal hasta demostrar equivalencia.</p>}

              {editing && (
                <div className="card">
                  <h3 style={{ marginTop: 0 }}>{editing === 'new' ? `${draft.kind === 'DEFINITION' ? 'Nueva definición' : draft.kind === 'DOCUMENTATION' ? 'Nueva versión de documentación' : 'Nueva versión de aplicabilidad'} — ${proc.code}` : 'Editar borrador'}</h3>
                  <div className="form-grid">
                    <label>Vigente desde<input type="date" value={draft.effectiveFrom} onChange={(e) => setDraft({ ...draft, effectiveFrom: e.target.value })} /></label>
                    <label>Vigente hasta (vacío = vigente)<input type="date" value={draft.effectiveTo} onChange={(e) => setDraft({ ...draft, effectiveTo: e.target.value })} /></label>
                    {(draft.kind === 'APPLICABILITY' || !draft.kind) && <label style={{ gridColumn: '1 / -1' }}>Fundamento o motivo de exclusión (queda en la traza)<input value={draft.exclusionNote} maxLength={500} onChange={(e) => setDraft({ ...draft, exclusionNote: e.target.value })} /></label>}
                  </div>
                  {draft.kind === 'DOCUMENTATION' && (
                    <div className="form-grid">
                      <label style={{ gridColumn: '1 / -1' }}>Documentación funcional<textarea rows={3} value={draft.functional} onChange={(e) => setDraft({ ...draft, functional: e.target.value })} /></label>
                      <label style={{ gridColumn: '1 / -1' }}>Fundamento normativo (una referencia por línea)<textarea rows={3} value={draft.normativeBasis} onChange={(e) => setDraft({ ...draft, normativeBasis: e.target.value })} /></label>
                      <label style={{ gridColumn: '1 / -1' }}>Referencias (una por línea: título | URL opcional)<textarea rows={2} value={draft.references} onChange={(e) => setDraft({ ...draft, references: e.target.value })} /></label>
                    </div>
                  )}
                  {draft.kind === 'DEFINITION' && (
                    <>
                      <p className="hint">Entradas: {proc.inputs.map((i) => `${i.code} (${i.source}): ${i.description}`).join(' · ')} · Parámetros del procedimiento: {proc.parameterCodes.map((p) => `PARAM('${p}')`).join(', ')} · Consultas: {cat.functions.map((f) => f.code).join(', ')}</p>
                      <table className="table">
                        <thead><tr><th>Código</th><th>Descripción</th><th>Condición</th><th>Expresión</th><th>Salida</th><th></th></tr></thead>
                        <tbody>
                          {draft.operations.map((o, i) => {
                            const set = (patch: Partial<Operation>) => { const ops = [...draft.operations]; ops[i] = { ...o, ...patch }; setDraft({ ...draft, operations: ops }); };
                            return (
                              <tr key={i}>
                                <td><input value={o.code} onChange={(e) => set({ code: e.target.value.toUpperCase() })} style={{ width: 130 }} /></td>
                                <td><input value={o.label} onChange={(e) => set({ label: e.target.value })} /></td>
                                <td><input value={o.condition ?? ''} style={{ fontFamily: 'monospace' }} onChange={(e) => set({ condition: e.target.value })} /></td>
                                <td><textarea rows={2} value={o.expression} style={{ fontFamily: 'monospace', minWidth: 280 }} onChange={(e) => set({ expression: e.target.value })} /></td>
                                <td>
                                  <select value={o.output} onChange={(e) => set({ output: e.target.value as Operation['output'] })}><option value="VARIABLE">Variable</option><option value="LINE">Línea</option></select>
                                  {o.output === 'LINE' && (
                                    <>
                                      <select value={o.conceptCode ?? ''} onChange={(e) => set({ conceptCode: e.target.value })}><option value="">Concepto…</option>{proc.concepts.map((c) => <option key={c} value={c}>{c}</option>)}</select>
                                      <select value={o.emit ?? 'IF_POSITIVE'} onChange={(e) => set({ emit: e.target.value as Operation['emit'] })}><option value="IF_POSITIVE">Solo si es positivo</option><option value="ALWAYS">Siempre</option></select>
                                      <label className="hint"><input type="checkbox" checked={!!o.employerCost} onChange={(e) => set({ employerCost: e.target.checked })} /> Aporte empleador</label>
                                    </>
                                  )}
                                </td>
                                <td><button type="button" onClick={() => setDraft({ ...draft, operations: draft.operations.filter((_, j) => j !== i) })}>Quitar</button></td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                      <div className="row-actions">
                        <button type="button" onClick={() => setDraft({ ...draft, operations: [...draft.operations, { code: `OP${draft.operations.length + 1}`, label: '', expression: '', output: 'VARIABLE' }] })}>Agregar operación</button>
                        {proc.definitionTemplate && <button type="button" onClick={() => setDraft({ ...draft, operations: proc.definitionTemplate!.operations.map((o) => ({ ...o })) })}>Restaurar plantilla de la regla legal</button>}
                      </div>
                    </>
                  )}
                  {draft.kind === 'APPLICABILITY' || !draft.kind ? <>
                  <Checklist label="Regímenes jurídicos a los que aplica" options={cat.regimes} value={draft.coverage.laborRegimeIds ?? []} onChange={(v) => setDraft({ ...draft, coverage: { ...draft.coverage, laborRegimeIds: v } })} />
                  <Checklist label="Tipos de contrato a los que aplica" options={cat.contractTypes} value={draft.coverage.contractTypeIds ?? []} onChange={(v) => setDraft({ ...draft, coverage: { ...draft.coverage, contractTypeIds: v } })} />
                  <Checklist label="Estamentos a los que aplica" options={cat.categories} value={draft.coverage.staffCategoryIds ?? []} onChange={(v) => setDraft({ ...draft, coverage: { ...draft.coverage, staffCategoryIds: v } })} />
                  <h4>Condiciones de aplicabilidad (todas deben cumplirse)</h4>
                  {draft.conditions.map((c, i) => (
                    <div key={i} className="form-grid">
                      <label>Código<input value={c.code} onChange={(e) => { const x = [...draft.conditions]; x[i] = { ...c, code: e.target.value }; setDraft({ ...draft, conditions: x }); }} /></label>
                      <label>Descripción<input value={c.label} onChange={(e) => { const x = [...draft.conditions]; x[i] = { ...c, label: e.target.value }; setDraft({ ...draft, conditions: x }); }} /></label>
                      <label style={{ gridColumn: 'span 2' }}>Expresión<input style={{ fontFamily: 'monospace' }} value={c.expression} onChange={(e) => { const x = [...draft.conditions]; x[i] = { ...c, expression: e.target.value }; setDraft({ ...draft, conditions: x }); }} /></label>
                      <button type="button" onClick={() => setDraft({ ...draft, conditions: draft.conditions.filter((_, j) => j !== i) })}>Quitar</button>
                    </div>
                  ))}
                  <button type="button" onClick={() => setDraft({ ...draft, conditions: [...draft.conditions, { code: `C${draft.conditions.length + 1}`, label: '', expression: '' }] })}>Agregar condición</button>
                  <p className="hint">Consultas disponibles: {cat.functions.map((f) => `${f.code}(${f.params.map((p) => p.name).join(', ')})`).join(' · ')} · Palabras temporales: {cat.temporal.join(', ')}</p>
                  </> : null}
                  <label>Observaciones<input value={draft.notes} maxLength={500} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} /></label>
                  {editorMsg && <p className={editorMsg.ok ? 'hint' : 'error'} role="status">{editorMsg.text}</p>}
                  <div className="row-actions">
                    <button type="button" onClick={validate}>Validar</button>
                    <button type="button" disabled={!draft.effectiveFrom} onClick={save}>Guardar borrador</button>
                    <button type="button" onClick={() => setEditing(null)}>Cancelar</button>
                  </div>
                </div>
              )}

              {sim && (
                <div className="card">
                  <h3 style={{ marginTop: 0 }}>Simulación v{sim.version} — {sim.period} · {sim.scope}</h3>
                  <p>
                    {sim.summary.equivalent ? <strong>{sim.kind === 'DEFINITION' ? 'Equivalente al algoritmo legal (sin diferencias).' : 'Equivalente al comportamiento vigente (sin diferencias).'}</strong> : <strong>Con diferencias: {money(sim.summary.difference)}.</strong>}{' '}
                    Contratos: {sim.summary.contracts} · aplica: {sim.summary.applicable} · excluidos: {sim.summary.excluded} · no verificables: {sim.summary.notVerifiable}
                    {sim.summary.withoutLegalEngine ? ` · sin motor legal del régimen: ${sim.summary.withoutLegalEngine}` : ''} · total vigente {money(sim.summary.currentTotal)} → simulado {money(sim.summary.simulatedTotal)}
                  </p>
                  <table className="table">
                    <thead><tr><th>Colaborador</th><th>{sim.kind === 'DEFINITION' ? 'Resultado por contrato' : 'Aplicabilidad por contrato'}</th><th>Concepto</th><th>{sim.kind === 'DEFINITION' ? 'Legal (oficial)' : 'Vigente'}</th><th>{sim.kind === 'DEFINITION' ? 'Configurable' : 'Simulado'}</th><th>Diferencia</th></tr></thead>
                    <tbody>
                      {sim.results.map((r) => (
                        <tr key={r.employeeId}>
                          <td>{r.name}{r.message && <div className="hint">{r.message}</div>}</td>
                          <td>{r.applicability.map((a) => <div key={a.contractId}><span className={`badge ${a.applicable ? 'active' : a.verdict === 'NO VERIFICABLE' ? 'open' : 'inactive'}`}>{a.applicable ? 'Aplica' : a.verdict === 'NO VERIFICABLE' ? 'No verificable' : 'No aplica'}</span>{a.reason && <div className="hint">{a.reason}</div>}</div>)}{!r.applicability.length && '—'}</td>
                          <td>{r.lines.map((l) => <div key={`${l.conceptCode}${l.contractId}`}>{l.conceptCode}</div>)}{!r.lines.length && '—'}</td>
                          <td>{r.lines.map((l) => <div key={`${l.conceptCode}${l.contractId}`}>{money(l.current)}</div>)}</td>
                          <td>{r.lines.map((l) => <div key={`${l.conceptCode}${l.contractId}`}>{money(l.simulated)}</div>)}</td>
                          <td>{r.lines.map((l) => <div key={`${l.conceptCode}${l.contractId}`}>{l.difference === '0' ? '—' : money(l.difference)}</div>)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
