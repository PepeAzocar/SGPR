import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';

/**
 * SEQ-001 — Define Cálculo Nómina → Secuencia de ejecución. Planes versionados con vigencia; la posición
 * es un número independiente del identificador, las dependencias, la aplicabilidad y la versión.
 * Los algoritmos legales y de núcleo (TypeScript) solo se renumeran sin alterar su orden relativo;
 * los pasos configurables (CFG-*) se insertan en las zonas que el motor interpreta (PRE y POST).
 */
interface StepFormula { id: string; version: number; status: string; stage: string; formulaExpression: string; condition: string | null; dependsOn: string[]; effectiveFrom: string; effectiveTo: string | null; concept: { code: string; name: string; type: string } }
interface Step { id: string; code: string; kind: 'LEGAL' | 'CORE' | 'CONFIGURABLE'; sequence: number; zone: string | null; functionalStage: string | null; name: string | null; description: string | null; dependsOn: string[]; algorithmVersion: number | null; active: boolean; formulas?: StepFormula[] }
interface OrderRow { position: number; code: string; kind: string; sequence: number; zone: string | null; functionalStage: string | null; name: string | null; dependsOn: string[]; formulas: string[]; active: boolean }
interface Process { id: string; type: string; status: string; payrollPeriod: { year: number; month: number }; legalEntity: { name: string }; laborRegime: { name: string } }
interface Comparison { period: string; summary: { employees: number; changed: number; netDelta: number; notCalculatedBefore: number; notCalculatedAfter: number; simulatedFormulas: string[] }; order: string[];
  rows: Array<{ employeeId: string; name: string; before: { status: string; net: string | null; message: string | null; blocks: string[] }; after: { status: string; net: string | null; message: string | null; blocks: string[]; notes: string[] }; netDelta: number | null; changed: boolean; changes: Array<{ conceptCode: string; before: number | null; after: number | null }> }> }
const F_STATUS: Record<string, string> = { DRAFT: 'Borrador', TESTING: 'En pruebas', PENDING_APPROVAL: 'Pendiente de aprobación', APPROVED: 'Aprobada', ACTIVE: 'Activa', INACTIVE: 'Inactiva' };
const clp = (n: number | string | null | undefined) => (n === null || n === undefined ? '—' : Number(n).toLocaleString('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 }));
interface PlanDetail { id: string; version: number; status: string; effectiveFrom: string | null; effectiveTo: string | null; reason: string | null; activatedBy: string | null; steps: Step[];
  validation: { ok: boolean; errors: string[]; warnings: string[]; order: OrderRow[] }; events: Array<{ id: string; action: string; detail: Record<string, unknown> | null; performedBy: string | null; performedAt: string }> }
interface PlanRow { id: string; version: number; status: string; effectiveFrom: string | null; effectiveTo: string | null; reason: string | null; steps: number; configurable: string[] }
interface Catalog { zones: Record<string, { label: string; functionalStages: string[] }> }
interface Simulation { executable: boolean; errors: string[]; warnings: string[]; order: Array<OrderRow & { executes: boolean }> }

const KIND: Record<string, string> = { LEGAL: 'Legal (TypeScript)', CORE: 'Núcleo (TypeScript)', CONFIGURABLE: 'Configurable' };
const STATUS: Record<string, string> = { BORRADOR: 'Borrador', ACTIVO: 'Activo', DESCARTADO: 'Descartado' };
const day = (v: string | null) => (v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : '—');
const msgOf = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);

export function SequenceTab({ isAdmin }: { isAdmin: boolean }) {
  const [plans, setPlans] = useState<PlanRow[]>([]), [sel, setSel] = useState<string | null>(null), [plan, setPlan] = useState<PlanDetail | null>(null);
  const [cat, setCat] = useState<Catalog | null>(null), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null), [sim, setSim] = useState<Simulation | null>(null);
  const [ins, setIns] = useState({ code: 'CFG-', name: '', description: '', zone: 'PRE', functionalStage: 'HABERES', afterCode: '', sequence: '', dependsOn: '' });
  const [effectiveFrom, setEffectiveFrom] = useState('');
  // SEQ-002: edición de un paso configurable, comparación de resultados.
  const [edit, setEdit] = useState<{ code: string; name: string; description: string; zone: string; functionalStage: string; dependsOn: string } | null>(null);
  const [processes, setProcesses] = useState<Process[]>([]), [processId, setProcessId] = useState(''), [cmp, setCmp] = useState<Comparison | null>(null), [comparing, setComparing] = useState(false);
  useEffect(() => { api.get<Process[]>('/payroll-processes').then((p) => setProcesses(p.filter((x) => x.type === 'REGULAR'))).catch(() => setProcesses([])); }, []);

  const loadPlans = () => api.get<PlanRow[]>('/payroll-sequence/plans').then((p) => { setPlans(p); if (!sel && p.length) setSel((p.find((x) => x.status === 'BORRADOR') ?? p.find((x) => x.status === 'ACTIVO') ?? p[0]).id); }).catch((e) => setMsg({ ok: false, text: msgOf(e, 'Sin acceso al secuenciador') }));
  const loadPlan = (id: string) => api.get<PlanDetail>(`/payroll-sequence/plans/${id}`).then((p) => { setPlan(p); setSim(null); }).catch((e) => setMsg({ ok: false, text: msgOf(e, 'No se pudo cargar el plan') }));
  useEffect(() => { void loadPlans(); api.get<Catalog>('/payroll-sequence/catalog').then(setCat).catch(() => setCat(null)); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  useEffect(() => { if (sel) void loadPlan(sel); }, [sel]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try { await fn(); setMsg({ ok: true, text: ok }); await loadPlans(); if (sel) await loadPlan(sel); } catch (e) { setMsg({ ok: false, text: msgOf(e, 'Acción no permitida') }); }
  };
  const draft = plan?.status === 'BORRADOR';
  const newDraft = async () => {
    const reason = window.prompt('Motivo de la nueva versión del plan');
    if (!reason) return;
    try { const p = await api.post<{ id: string }>('/payroll-sequence/plans', { reason, basedOnId: plan?.id }); setSel(p.id); await loadPlans(); setMsg({ ok: true, text: 'Borrador creado como copia del plan seleccionado' }); } catch (e) { setMsg({ ok: false, text: msgOf(e, 'No se pudo crear el borrador') }); }
  };
  const move = (s: Step) => {
    const v = window.prompt(`Nueva posición de ${s.code} (actual ${s.sequence}). También puede escribir «después de CÓDIGO».`);
    if (!v) return;
    const m = v.match(/despu[eé]s de\s+(\S+)/i);
    void act(() => api.patch(`/payroll-sequence/plans/${plan!.id}/steps/${s.code}`, m ? { afterCode: m[1].toUpperCase() } : { sequence: Number(v) }), `${s.code} movido`);
  };
  const insert = () => act(() => api.post(`/payroll-sequence/plans/${plan!.id}/steps`, {
    code: ins.code.trim().toUpperCase(), name: ins.name, description: ins.description || undefined, zone: ins.zone, functionalStage: ins.functionalStage,
    ...(ins.sequence ? { sequence: Number(ins.sequence) } : { afterCode: ins.afterCode }), dependsOn: ins.dependsOn.split(',').map((x) => x.trim().toUpperCase()).filter(Boolean),
  }).then(() => setIns({ ...ins, code: 'CFG-', name: '', description: '', sequence: '', dependsOn: '' })), 'Paso configurable insertado en el borrador');
  const stages = cat?.zones[ins.zone]?.functionalStages ?? [];

  return (
    <div className="card">
      <h2>Secuencia de ejecución</h2>
      <p className="hint">
        El orden real del motor lo fija el plan <strong>activo</strong> vigente al cierre del período, por <strong>posición numérica</strong>. Las dependencias siguen siendo obligatorias: la posición nunca puede contradecirlas.
        Los algoritmos legales y de núcleo están implementados en el motor (TypeScript): no se crean, eliminan ni editan aquí y conservan su orden relativo validado (solo se renumeran).
        Los pasos <strong>configurables (CFG-*)</strong> evalúan fórmulas de conceptos no legales y solo pueden ubicarse donde el motor sabe interpretarlos:
        {cat ? Object.entries(cat.zones).map(([z, d]) => <span key={z}> <strong>{z}</strong>: {d.label}.</span>) : null}
      </p>
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      <table className="table">
        <thead><tr><th>Versión</th><th>Estado</th><th>Vigencia</th><th>Pasos</th><th>Configurables</th><th>Motivo</th></tr></thead>
        <tbody>{plans.map((p) => (
          <tr key={p.id} onClick={() => setSel(p.id)} style={{ cursor: 'pointer', fontWeight: p.id === sel ? 600 : undefined }}>
            <td>v{p.version}</td><td>{STATUS[p.status] ?? p.status}</td><td>{day(p.effectiveFrom)} – {p.effectiveTo ? day(p.effectiveTo) : p.status === 'ACTIVO' ? 'abierta' : '—'}</td><td>{p.steps}</td><td>{p.configurable.join(', ') || '—'}</td><td>{p.reason}</td>
          </tr>))}</tbody>
      </table>
      <p><button className="btn" disabled={!plan} onClick={newDraft}>Nueva versión (copia del plan seleccionado)</button></p>

      {plan && (
        <>
          <h3>Plan v{plan.version} · {STATUS[plan.status] ?? plan.status} {plan.validation.ok ? <span className="badge active">Válido</span> : <span className="badge terminated">Con errores</span>}</h3>
          {plan.validation.errors.map((e) => <div key={e} className="alert alert-error">{e}</div>)}
          {plan.validation.warnings.map((w) => <div key={w} className="alert">{w}</div>)}
          <table className="table">
            <thead><tr><th>Orden</th><th>Posición</th><th>Procedimiento</th><th>Tipo</th><th>Zona / etapa funcional</th><th>Depende de</th><th>Fórmulas ligadas</th>{draft && <th />}</tr></thead>
            <tbody>{plan.validation.order.map((o) => {
              const s = plan.steps.find((x) => x.code === o.code)!;
              return (
                <tr key={o.code} style={o.kind === 'CONFIGURABLE' ? { background: 'var(--surface-alt, #f4f8ff)', opacity: o.active ? 1 : 0.6 } : undefined}>
                  <td>{o.active ? o.position : '—'}</td><td><strong>{o.sequence}</strong></td>
                  <td><strong>{o.code}</strong>{s?.algorithmVersion ? ` v${s.algorithmVersion}` : ''}{!o.active && <> <span className="badge inactive">Desactivado</span></>}<div className="hint">{s?.name ?? s?.description ?? ''}</div></td>
                  <td>{KIND[o.kind] ?? o.kind}</td><td>{o.zone ? `${o.zone} · ${o.functionalStage}` : '—'}</td><td>{o.dependsOn.join(', ') || '—'}</td><td>{o.formulas.join(', ') || '—'}</td>
                  {draft && <td><button className="btn" onClick={() => move(s)}>Mover</button>{o.kind === 'CONFIGURABLE' && <>
                    {' '}<button className="btn" onClick={() => setEdit({ code: s.code, name: s.name ?? '', description: s.description ?? '', zone: s.zone ?? 'PRE', functionalStage: s.functionalStage ?? '', dependsOn: (s.dependsOn ?? []).join(', ') })}>Editar</button>
                    {' '}<button className="btn" onClick={() => act(() => api.patch(`/payroll-sequence/plans/${plan.id}/steps/${o.code}`, { active: !o.active }), `${o.code} ${o.active ? 'desactivado' : 'activado'} en el borrador`)}>{o.active ? 'Desactivar' : 'Activar'}</button>
                    {' '}<button className="btn" onClick={() => { if (window.confirm(`¿Quitar ${o.code} del borrador?`)) void act(() => api.delete(`/payroll-sequence/plans/${plan.id}/steps/${o.code}`), `${o.code} retirado`); }}>Quitar</button></>}</td>}
                </tr>
              );
            })}</tbody>
          </table>

          {edit && draft && (
            <div className="card">
              <h4>Editar paso {edit.code}</h4>
              <div className="form-grid">
                <label>Nombre<input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
                <label>Descripción<input value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></label>
                <label>Zona<select value={edit.zone} onChange={(e) => setEdit({ ...edit, zone: e.target.value, functionalStage: cat?.zones[e.target.value]?.functionalStages[0] ?? '' })}><option value="PRE">PRE</option><option value="POST">POST</option></select></label>
                <label>Etapa funcional<select value={edit.functionalStage} onChange={(e) => setEdit({ ...edit, functionalStage: e.target.value })}>{(cat?.zones[edit.zone]?.functionalStages ?? []).map((x) => <option key={x}>{x}</option>)}</select></label>
                <label>Depende además de (códigos, coma)<input value={edit.dependsOn} onChange={(e) => setEdit({ ...edit, dependsOn: e.target.value })} /></label>
                <div><button className="btn btn-primary" onClick={() => act(() => api.patch(`/payroll-sequence/plans/${plan.id}/steps/${edit.code}`, { name: edit.name, description: edit.description, zone: edit.zone, functionalStage: edit.functionalStage, dependsOn: edit.dependsOn.split(',').map((x) => x.trim().toUpperCase()).filter(Boolean) }).then(() => setEdit(null)), `${edit.code} actualizado`)}>Guardar</button> <button className="btn" onClick={() => setEdit(null)}>Cancelar</button></div>
              </div>
            </div>
          )}

          {plan.steps.some((s) => s.kind === 'CONFIGURABLE') && (
            <>
              <h4>Fórmulas de los pasos configurables</h4>
              <p className="hint">Las fórmulas se crean y modifican como versiones en el Maestro de conceptos (expresión, condiciones, parámetros, dependencias, vigencia y aprobación), eligiendo el «Paso de ejecución». Una fórmula ligada a un paso solo se activa cuando ese paso está activo en el plan vigente.</p>
              <table className="table">
                <thead><tr><th>Paso</th><th>Concepto</th><th>Versión</th><th>Estado</th><th>Vigencia</th><th>Expresión</th><th>Depende de</th><th /></tr></thead>
                <tbody>{plan.steps.filter((s) => s.kind === 'CONFIGURABLE').flatMap((s) => (s.formulas?.length ? s.formulas : [null]).map((f, i) => (
                  <tr key={`${s.code}-${f?.id ?? i}`}>
                    <td>{i === 0 ? <><strong>{s.code}</strong>{!s.active ? ' (desactivado)' : ''}</> : ''}</td>
                    {f ? <><td>{f.concept.code} · {f.concept.name}</td><td>v{f.version}</td><td>{F_STATUS[f.status] ?? f.status}</td><td>{day(f.effectiveFrom)} – {f.effectiveTo ? day(f.effectiveTo) : 'abierta'}</td>
                      <td style={{ fontFamily: 'monospace' }}>{f.formulaExpression}</td><td>{f.dependsOn.join(', ') || '—'}</td><td><a className="btn" href={`/concept-master?concept=${encodeURIComponent(f.concept.code)}`}>Editar fórmula</a></td></>
                      : <td colSpan={7} className="hint">Sin fórmulas ligadas: créelas en el Maestro de conceptos eligiendo el paso {s.code}. <a href="/concept-master">Abrir Maestro de conceptos</a></td>}
                  </tr>)))}</tbody>
              </table>
            </>
          )}

          {draft && (
            <>
              <h4>Insertar procedimiento configurable</h4>
              <div className="form-grid">
                <label>Identificador<input value={ins.code} onChange={(e) => setIns({ ...ins, code: e.target.value.toUpperCase() })} placeholder="CFG-BONO-ESPECIAL" /></label>
                <label>Nombre<input value={ins.name} onChange={(e) => setIns({ ...ins, name: e.target.value })} /></label>
                <label>Descripción<input value={ins.description} onChange={(e) => setIns({ ...ins, description: e.target.value })} /></label>
                <label>Zona<select value={ins.zone} onChange={(e) => setIns({ ...ins, zone: e.target.value, functionalStage: cat?.zones[e.target.value]?.functionalStages[0] ?? '' })}><option value="PRE">PRE — antes de las bases legales</option><option value="POST">POST — después de impuesto y aportes</option></select></label>
                <label>Etapa funcional<select value={ins.functionalStage} onChange={(e) => setIns({ ...ins, functionalStage: e.target.value })}>{stages.map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
                <label>Ubicar después de<select value={ins.afterCode} onChange={(e) => setIns({ ...ins, afterCode: e.target.value, sequence: '' })}><option value="">—</option>{plan.validation.order.map((o) => <option key={o.code} value={o.code}>{o.sequence} · {o.code}</option>)}</select></label>
                <label>o posición exacta<input type="number" min="1" value={ins.sequence} onChange={(e) => setIns({ ...ins, sequence: e.target.value })} /></label>
                <label>Depende además de (códigos, coma)<input value={ins.dependsOn} onChange={(e) => setIns({ ...ins, dependsOn: e.target.value })} placeholder="CT-01L" /></label>
                <div><button className="btn btn-primary" disabled={!/^CFG-[A-Z0-9-]{2,}$/.test(ins.code.trim()) || ins.name.trim().length < 3 || (!ins.afterCode && !ins.sequence)} onClick={insert}>Insertar</button></div>
              </div>
            </>
          )}

          <p>
            <button className="btn" onClick={() => api.get<Simulation>(`/payroll-sequence/plans/${plan.id}/simulate`).then(setSim).catch((e) => setMsg({ ok: false, text: msgOf(e, 'No se pudo simular') }))}>Simular orden de ejecución</button>{' '}
            {draft && isAdmin && <>
              <label style={{ display: 'inline-flex', flexDirection: 'row', gap: 6, alignItems: 'center' }}>Vigente desde <input type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} /></label>{' '}
              <button className="btn btn-primary" disabled={!effectiveFrom || !plan.validation.ok} onClick={() => act(() => api.post(`/payroll-sequence/plans/${plan.id}/activate`, { effectiveFrom }), 'Plan activado')}>Activar</button>{' '}
              <button className="btn" onClick={() => { const reason = window.prompt('Motivo del descarte'); if (reason) void act(() => api.post(`/payroll-sequence/plans/${plan.id}/discard`, { reason }), 'Borrador descartado'); }}>Descartar</button>
            </>}
          </p>
          {sim && (
            <div className="card">
              <h4>Simulación: orden en que el motor ejecutará este plan {sim.executable ? '(ejecutable)' : '(no ejecutable)'}</h4>
              {sim.errors.map((e) => <div key={e} className="alert alert-error">{e}</div>)}
              <ol>{sim.order.map((o) => <li key={o.code}><strong>{o.code}</strong> <span className="hint">posición {o.sequence} · {KIND[o.kind] ?? o.kind}{o.zone ? ` · ${o.zone}` : ''}{o.formulas.length ? ` · fórmulas: ${o.formulas.join(', ')}` : ''}{o.dependsOn.length ? ` · depende de ${o.dependsOn.join(', ')}` : ''}</span></li>)}</ol>
            </div>
          )}
          {plan.status !== 'DESCARTADO' && (
            <div className="card">
              <h4>Simulación previa y comparación de resultados</h4>
              <p className="hint">Calcula el proceso elegido dos veces sin grabar liquidaciones: con el plan vigente y con este plan (incluidas sus fórmulas aún no activas). Muestra las diferencias por colaborador y concepto.</p>
              <div className="form-grid">
                <label>Proceso regular<select value={processId} onChange={(e) => setProcessId(e.target.value)}><option value="">—</option>{processes.map((p) => <option key={p.id} value={p.id}>{p.payrollPeriod.year}-{String(p.payrollPeriod.month).padStart(2, '0')} · {p.legalEntity.name} · {p.laborRegime.name} · {p.status}</option>)}</select></label>
                <div><button className="btn btn-primary" disabled={!processId || comparing} onClick={async () => { setComparing(true); setCmp(null); try { setCmp(await api.post<Comparison>(`/payroll-sequence/plans/${plan.id}/compare`, { processId })); } catch (e) { setMsg({ ok: false, text: msgOf(e, 'No se pudo simular') }); } finally { setComparing(false); } }}>{comparing ? 'Calculando…' : 'Comparar resultados'}</button></div>
              </div>
              {cmp && (
                <>
                  <p><strong>{cmp.period}</strong> · {cmp.summary.employees} colaboradores · {cmp.summary.changed} con cambios · variación del líquido total {clp(cmp.summary.netDelta)} · no calculados antes/después {cmp.summary.notCalculatedBefore}/{cmp.summary.notCalculatedAfter}{cmp.summary.simulatedFormulas.length ? ` · fórmulas simuladas: ${cmp.summary.simulatedFormulas.join(', ')}` : ''}</p>
                  <table className="table">
                    <thead><tr><th>Colaborador</th><th>Antes</th><th>Después</th><th>Líquido antes</th><th>Líquido después</th><th>Diferencia</th><th>Conceptos que cambian</th></tr></thead>
                    <tbody>{cmp.rows.map((r) => (
                      <tr key={r.employeeId} style={r.changed ? undefined : { opacity: 0.6 }}>
                        <td>{r.name}</td><td>{r.before.status}</td><td>{r.after.status}{r.after.blocks.length ? <div className="hint">{r.after.blocks.join(' · ')}</div> : null}{r.after.message ? <div className="hint">{r.after.message}</div> : null}</td>
                        <td>{clp(r.before.net)}</td><td>{clp(r.after.net)}</td><td>{clp(r.netDelta)}</td>
                        <td>{r.changes.map((c) => <div key={c.conceptCode} className="hint">{c.conceptCode}: {clp(c.before)} → {clp(c.after)}</div>)}{r.after.notes.filter((n) => /no calculado/.test(n)).map((n) => <div key={n} className="hint">{n}</div>)}</td>
                      </tr>))}</tbody>
                  </table>
                </>
              )}
            </div>
          )}

          <h4>Bitácora</h4>
          <ul>{plan.events.map((e) => <li key={e.id}><small>{new Date(e.performedAt).toLocaleString('es-CL')} · {e.action} · {e.performedBy ?? ''}{e.detail?.code ? ` · ${String(e.detail.code)}` : ''}{e.detail?.reason ? ` · ${String(e.detail.reason)}` : ''}{e.detail?.effectiveFrom ? ` · desde ${String(e.detail.effectiveFrom)}` : ''}</small></li>)}</ul>
        </>
      )}
    </div>
  );
}
