import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import type { ApsTrainingActivity, LegalEntity } from '../api/types';
import { ActForm, emptyAct, isActComplete, type Act } from '../components/aps/ActForm';

/**
 * APS-01 — Carrera APS (Ley 19.378): Matriz de carrera (puntajes → nivel), Escala de sueldos base (44 h) y
 * validación técnica de cursos. Cada acción la autoriza el backend según el permiso, la identidad (RUN) y la segregación.
 */
type Kind = 'carrera' | 'escala';
const CATS = ['A', 'B', 'C', 'D', 'E', 'F'] as const;
const LEVELS = Array.from({ length: 15 }, (_, i) => i + 1); // 1 (superior) … 15 (inicial)
const ESTADO: Record<string, string> = { BORRADOR: 'Borrador', PENDIENTE_VALIDACION: 'Pendiente de validación', VALIDADA: 'Validada', APROBADA: 'Aprobada (2 niveles)', ACTIVA: 'Activa', RECHAZADA: 'Rechazada', REEMPLAZADA: 'Reemplazada' };

interface Header {
  id: string; legalEntityId: string; version: number; validFrom: string; validTo: string | null; status: string; reason: string; createdBy: string;
  technicalValidatedBy?: string | null; controlledBy?: string | null; resolutionNumber?: string | null; councilAgreement?: string | null;
  maxExperiencePoints?: string; maxTrainingPoints?: string; pointsPerBiennium?: string; maxBienniums?: number; jornadaRule?: string; roundingRule?: string;
  /** APS-03: plantilla referencial (sin empleador en GPR). */
  kind?: 'ENTIDAD' | 'REFERENCIAL'; name?: string | null; originEmployerName?: string | null; currency?: string; referenceDate?: string | null;
  sourceUrl?: string | null; sourceDocument?: string | null; sourceSha256?: string | null; contentHash?: string | null; importedBy?: string | null; importedAt?: string | null;
  importObservations?: string[] | null; supersedesId?: string | null;
}
interface Check { code: string; ok: boolean; blocking: boolean; message: string }
interface Detail { header: Header; cells: Array<{ category: string; level: number; min?: string; max?: string | null; amount?: string; weeklyHours?: number }>; checks: Check[] }
interface Impact { affected: number; rows: Array<{ contractId: string; category: string | null; approvedLevel: number | null; currentBaseSalary: string; simulatedBaseSalary: string | null; monthlyDifference: string | null }> }

const day = (v?: string | null) => (v ? v.slice(0, 10) : '—');
const clp = (v?: string | null) => (v === null || v === undefined ? '—' : `$${Number(v).toLocaleString('es-CL')}`);
const toNum = (v: string) => Number(String(v).replace(/\./g, '').replace(',', '.'));

function useEntities() {
  const [rows, setRows] = useState<LegalEntity[]>([]);
  useEffect(() => { api.get<LegalEntity[]>('/legal-entities').then(setRows).catch(() => setRows([])); }, []);
  return rows;
}

function MatrixEditor({ kind, entities, onCreated }: { kind: Kind; entities: LegalEntity[]; onCreated: (id: string) => void }) {
  const [head, setHead] = useState({ legalEntityId: '', validFrom: '', maxExperiencePoints: '', maxTrainingPoints: '', pointsPerBiennium: '', maxBienniums: '15', reason: '', jornadaRule: 'PROPORCIONAL_44', roundingRule: 'PESO_MITAD_ARRIBA' });
  const [grid, setGrid] = useState<Record<string, { min: string; max: string; amount: string }>>({});
  const [error, setError] = useState<string | null>(null);
  const cell = (c: string, l: number) => grid[`${c}-${l}`] ?? { min: '', max: '', amount: '' };
  const setCell = (c: string, l: number, k: 'min' | 'max' | 'amount', v: string) => setGrid((g) => ({ ...g, [`${c}-${l}`]: { ...cell(c, l), [k]: v } }));
  /** Ayuda de digitación: distribuye el total en 15 tramos contiguos iguales (editable). No reemplaza el reglamento. */
  const distribute = () => {
    const total = toNum(head.maxExperiencePoints) + toNum(head.maxTrainingPoints);
    if (!total) { setError('Indique primero los máximos de experiencia y de capacitación'); return; }
    const step = total / 15;
    const next: typeof grid = {};
    for (const c of CATS) for (const l of LEVELS) next[`${c}-${l}`] = { min: String(Math.round(step * (15 - l) * 10000) / 10000), max: String(Math.round(step * (16 - l) * 10000) / 10000), amount: '' };
    setGrid(next);
  };
  const save = async () => {
    setError(null);
    try {
      const cells = CATS.flatMap((c) => LEVELS.map((l) => ({ c, l, v: cell(c, l) })));
      const body = kind === 'carrera'
        ? { legalEntityId: head.legalEntityId, validFrom: head.validFrom, maxExperiencePoints: toNum(head.maxExperiencePoints), maxTrainingPoints: toNum(head.maxTrainingPoints), pointsPerBiennium: toNum(head.pointsPerBiennium), maxBienniums: Number(head.maxBienniums), reason: head.reason,
            cells: cells.filter((x) => x.v.min !== '').map((x) => ({ category: x.c, level: x.l, minimumPoints: toNum(x.v.min), ...(x.v.max !== '' ? { maximumPoints: toNum(x.v.max) } : {}) })) }
        : { legalEntityId: head.legalEntityId, validFrom: head.validFrom, jornadaRule: head.jornadaRule, roundingRule: head.roundingRule, reason: head.reason,
            cells: cells.filter((x) => x.v.amount !== '').map((x) => ({ category: x.c, level: x.l, amount: toNum(x.v.amount) })) };
      const r = await api.post<{ id: string }>(`/aps-career/matrices/${kind}`, body);
      onCreated(r.id);
    } catch (e) { setError(e instanceof ApiError ? e.message : 'No se pudo guardar el borrador'); }
  };
  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Nueva versión ({kind === 'carrera' ? 'Matriz de carrera: puntajes por nivel' : 'Escala de sueldos base, 44 horas'})</h3>
      <p className="hint">Se guarda como BORRADOR. Cambiar una celda de una versión vigente exige una versión nueva completa; la anterior se conserva.</p>
      {error && <p className="error">{error}</p>}
      <div className="form-grid">
        <label>Entidad administradora<select value={head.legalEntityId} onChange={(e) => setHead({ ...head, legalEntityId: e.target.value })}><option value="">Seleccionar…</option>{entities.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></label>
        <label>Rige desde<input type="date" value={head.validFrom} onChange={(e) => setHead({ ...head, validFrom: e.target.value })} /></label>
        {kind === 'carrera' ? (<>
          <label>Máximo de experiencia (art. 26)<input value={head.maxExperiencePoints} onChange={(e) => setHead({ ...head, maxExperiencePoints: e.target.value })} /></label>
          <label>Máximo de capacitación (art. 26)<input value={head.maxTrainingPoints} onChange={(e) => setHead({ ...head, maxTrainingPoints: e.target.value })} /></label>
          <label>Puntaje por bienio<input value={head.pointsPerBiennium} onChange={(e) => setHead({ ...head, pointsPerBiennium: e.target.value })} /></label>
          <label>Máximo de bienios<input type="number" min={1} max={15} value={head.maxBienniums} onChange={(e) => setHead({ ...head, maxBienniums: e.target.value })} /></label>
        </>) : (<>
          <label>Regla de jornada<select value={head.jornadaRule} onChange={(e) => setHead({ ...head, jornadaRule: e.target.value })}><option value="PROPORCIONAL_44">Proporcional a 44 horas</option><option value="TABLA_POR_JORNADA">Tabla por jornada</option></select><span className="hint">La jornada parcial sigue bloqueada hasta resolver PVJ-21.</span></label>
          <label>Redondeo<select value={head.roundingRule} onChange={(e) => setHead({ ...head, roundingRule: e.target.value })}><option value="PESO_MITAD_ARRIBA">Al peso (mitad hacia arriba)</option><option value="PESO_TRUNCADO">Al peso (truncado)</option></select></label>
        </>)}
        <label style={{ gridColumn: '1 / -1' }}>Motivo de la versión<input value={head.reason} onChange={(e) => setHead({ ...head, reason: e.target.value })} placeholder="Reglamento de carrera, reajuste, corrección…" /></label>
      </div>
      {kind === 'carrera' && <div className="form-actions"><button type="button" className="secondary" onClick={distribute}>Prellenar 15 tramos iguales (editable)</button></div>}
      <div style={{ overflowX: 'auto' }}>
        <table className="table">
          <thead><tr><th>Nivel</th>{CATS.map((c) => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>
            {LEVELS.map((l) => (
              <tr key={l}>
                <td><strong>{l}</strong>{l === 15 ? ' (inicial)' : l === 1 ? ' (superior)' : ''}</td>
                {CATS.map((c) => (
                  <td key={c} style={{ minWidth: kind === 'carrera' ? 150 : 110 }}>
                    {kind === 'carrera' ? (
                      <div style={{ display: 'flex', gap: 4 }}>
                        <input aria-label={`${c}-${l} mínimo`} style={{ width: 64 }} value={cell(c, l).min} onChange={(e) => setCell(c, l, 'min', e.target.value)} placeholder="desde" />
                        <input aria-label={`${c}-${l} máximo`} style={{ width: 64 }} value={cell(c, l).max} onChange={(e) => setCell(c, l, 'max', e.target.value)} placeholder="hasta" />
                      </div>
                    ) : (
                      <input aria-label={`${c}-${l} sueldo`} style={{ width: 100 }} value={cell(c, l).amount} onChange={(e) => setCell(c, l, 'amount', e.target.value)} placeholder="$" />
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint">{kind === 'carrera' ? 'Cada tramo es [desde, hasta): el nivel 15 parte en 0 y el nivel 1 debe llegar al máximo total.' : 'Montos mensuales para 44 horas; deben crecer del nivel 15 al 1 y respetar el SBMN y los arts. 41 y 42.'}</p>
      <div className="form-actions"><button type="button" onClick={() => void save()}>Guardar borrador</button></div>
    </div>
  );
}

function MatrixDetail({ kind, id, onChanged }: { kind: Kind; id: string; onChanged: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [impact, setImpact] = useState<Impact | null>(null);
  const [act, setAct] = useState<Act>(emptyAct);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.get<Detail>(`/aps-career/matrices/${kind}/${id}`).then(setD).catch((e) => setErr(e instanceof ApiError ? e.message : 'No se pudo cargar'));
  useEffect(() => { void load(); setImpact(null); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [kind, id]);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null); setErr(null);
    try { await fn(); setMsg(ok); await load(); onChanged(); } catch (e) { setErr(e instanceof ApiError ? e.message : 'Operación no realizada'); }
  };
  const decide = (path: string, ok: string) => {
    const approve = window.confirm('¿Aprobar? (Cancelar para rechazar con motivo)');
    let comment: string | undefined;
    if (!approve) { comment = window.prompt('Motivo del rechazo (mínimo 10 caracteres):') ?? undefined; if (!comment) return; }
    void run(() => api.post(path, { decision: approve ? 'APROBAR' : 'RECHAZAR', ...(comment ? { comment } : {}) }), approve ? ok : 'Versión rechazada');
  };
  if (!d) return err ? <p className="error">{err}</p> : <p className="hint">Cargando…</p>;
  const h = d.header;
  const cellOf = (c: string, l: number) => d.cells.find((x) => x.category === c && x.level === l && (kind === 'carrera' || x.weeklyHours === 44));
  const bad = d.checks.filter((c) => c.blocking && !c.ok);
  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>{kind === 'carrera' ? 'Matriz de carrera' : 'Escala de sueldos'} v{h.version} — {ESTADO[h.status] ?? h.status}</h3>
      <p className="hint">Rige desde {day(h.validFrom)}{h.validTo ? ` hasta ${day(h.validTo)}` : ''} · Preparó {h.createdBy}{h.technicalValidatedBy ? ` · Validó ${h.technicalValidatedBy}` : ''}{h.controlledBy ? ` · Activó ${h.controlledBy}` : ''}{h.resolutionNumber ? ` · Acto ${h.resolutionNumber}` : ''}{h.councilAgreement ? ` · ${h.councilAgreement}` : ''}</p>
      <p className="hint">Motivo: {h.reason}{kind === 'carrera' ? ` · Máximos: experiencia ${h.maxExperiencePoints}, capacitación ${h.maxTrainingPoints}; ${h.pointsPerBiennium} pts por bienio (máx. ${h.maxBienniums})` : ` · Jornada ${h.jornadaRule}; redondeo ${h.roundingRule}`}</p>
      {msg && <p className="hint">{msg}</p>}
      {err && <p className="error">{err}</p>}

      <h4>Validaciones (se recalculan siempre)</h4>
      <table className="table"><tbody>
        {d.checks.map((c) => <tr key={c.code}><td style={{ width: 70 }}><strong>{c.code}</strong></td><td style={{ width: 40 }}>{c.ok ? '✔' : c.blocking ? '✖' : '!'}</td><td>{c.message}</td></tr>)}
      </tbody></table>
      {bad.length > 0 && <p className="error">{bad.length} validación(es) bloqueante(s): la versión no puede avanzar.</p>}

      <div style={{ overflowX: 'auto' }}>
        <table className="table">
          <thead><tr><th>Nivel</th>{CATS.map((c) => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>{LEVELS.map((l) => (
            <tr key={l}><td><strong>{l}</strong></td>{CATS.map((c) => { const x = cellOf(c, l); return <td key={c}>{!x ? <span className="error">falta</span> : kind === 'carrera' ? `${Number(x.min)} – ${x.max === null || x.max === undefined ? '…' : Number(x.max)}` : clp(x.amount)}</td>; })}</tr>
          ))}</tbody>
        </table>
      </div>

      {h.kind === 'REFERENCIAL' && (
        <div className="card">
          <h4 style={{ marginTop: 0 }}>Plantilla REFERENCIAL — {h.originEmployerName}</h4>
          <p className="hint">No pertenece a un empleador de GPR: permanece en BORRADOR, sus montos no se modifican, no se aprueba, no se activa y no se usa en cálculos. La Asignación de Atención Primaria no se importa: el sistema la calcula (100% del sueldo base aplicable).</p>
          <table className="table"><tbody>
            <tr><td>Denominación</td><td>{h.name}</td></tr>
            <tr><td>Fecha de referencia</td><td>{day(h.referenceDate)}</td></tr>
            <tr><td>Moneda / jornada</td><td>{h.currency ?? 'CLP'} · 44 horas semanales</td></tr>
            <tr><td>Fuente</td><td>{h.sourceUrl ? <a href={h.sourceUrl} target="_blank" rel="noreferrer">{h.sourceUrl}</a> : '—'}{h.sourceDocument ? <div className="hint">{h.sourceDocument}</div> : null}</td></tr>
            <tr><td>SHA-256 del documento</td><td><code>{h.sourceSha256}</code></td></tr>
            <tr><td>Huella de los 90 montos</td><td><code>{h.contentHash}</code></td></tr>
            <tr><td>Importada</td><td>{h.importedAt ? new Date(h.importedAt).toLocaleString('es-CL') : '—'} por {h.importedBy}</td></tr>
          </tbody></table>
          {(h.importObservations ?? []).length > 0 && <><h4>Observaciones</h4><ul>{(h.importObservations ?? []).map((o, i) => <li key={i} className="hint">{o}</li>)}</ul></>}
        </div>
      )}

      {h.kind !== 'REFERENCIAL' && <h4>Flujo</h4>}
      <div className="form-actions">
        {h.kind !== 'REFERENCIAL' && h.status === 'BORRADOR' &&<button type="button" disabled={bad.length > 0} onClick={() => void run(() => api.post(`/aps-career/matrices/${kind}/${id}/submit`), 'Enviada a validación técnica (contenido fijado)')}>Enviar a validación</button>}
        {h.status === 'PENDIENTE_VALIDACION' && <button type="button" onClick={() => decide(`/aps-career/matrices/${kind}/${id}/validate`, 'Validación técnica registrada')}>Validación técnica</button>}
        {h.status === 'VALIDADA' && <>
          <button type="button" onClick={() => decide(`/aps-career/matrices/${kind}/${id}/approve/1`, 'Aprobación de nivel 1 registrada')}>Aprobar nivel 1</button>
          <button type="button" onClick={() => decide(`/aps-career/matrices/${kind}/${id}/approve/2`, 'Aprobación de nivel 2 registrada')}>Aprobar nivel 2</button>
        </>}
        {['VALIDADA', 'APROBADA', 'PENDIENTE_VALIDACION'].includes(h.status) && <button type="button" className="secondary" onClick={() => api.get<Impact>(`/aps-career/matrices/${kind}/${id}/impact`).then(setImpact).catch((e) => setErr(e instanceof ApiError ? e.message : 'Sin simulación'))}>Simular impacto</button>}
      </div>
      {impact && (
        <div>
          <p className="hint">Simulación (no autoriza pagos): {impact.affected} contrato(s) APS afectado(s).</p>
          {impact.rows.length > 0 && <table className="table"><thead><tr><th>Contrato</th><th>Categoría</th><th>Nivel aprobado</th><th>Sueldo actual</th><th>Simulado</th><th>Diferencia mensual</th></tr></thead>
            <tbody>{impact.rows.map((r) => <tr key={r.contractId}><td>{r.contractId}</td><td>{r.category ?? '—'}</td><td>{r.approvedLevel ?? '—'}</td><td>{clp(r.currentBaseSalary)}</td><td>{clp(r.simulatedBaseSalary)}</td><td>{clp(r.monthlyDifference)}</td></tr>)}</tbody></table>}
        </div>
      )}
      {h.status === 'APROBADA' && (
        <div className="card">
          <h4 style={{ marginTop: 0 }}>Control de Remuneraciones y activación</h4>
          <p className="hint">Activar requiere el acto{kind === 'escala' ? ' y el acuerdo del Concejo (art. 39)' : ''}. La versión activa anterior se cerrará el día previo.</p>
          <ActForm value={act} onChange={setAct} full council={kind === 'escala'} />
          <div className="form-actions"><button type="button" disabled={!isActComplete(act, true, kind === 'escala')} onClick={() => void run(() => api.post(`/aps-career/matrices/${kind}/${id}/activate`, act), 'Versión ACTIVA')}>Activar</button></div>
        </div>
      )}
    </div>
  );
}

function MatricesTab({ kind, entities }: { kind: Kind; entities: LegalEntity[] }) {
  const [rows, setRows] = useState<Header[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.get<Header[]>(`/aps-career/matrices/${kind}`).then(setRows).catch((e) => setErr(e instanceof ApiError ? e.message : 'No se pudo cargar'));
  useEffect(() => { void load(); setSelected(null); setCreating(false); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [kind]);
  const entityName = (id: string) => entities.find((e) => e.id === id)?.name ?? id;
  return (
    <div>
      {err && <p className="error">{err}</p>}
      <div className="page-header"><button type="button" onClick={() => { setCreating((v) => !v); setSelected(null); }}>{creating ? 'Cancelar' : 'Nueva versión'}</button></div>
      {creating && <MatrixEditor kind={kind} entities={entities} onCreated={(id) => { setCreating(false); void load(); setSelected(id); }} />}
      <table className="table">
        <thead><tr><th>Entidad</th><th>Versión</th><th>Rige desde</th><th>Hasta</th><th>Estado</th><th>Preparó</th><th></th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} style={{ background: r.id === selected ? '#eef2ff' : undefined }}>
              <td>{entityName(r.legalEntityId)}</td><td>v{r.version}</td><td>{day(r.validFrom)}</td><td>{day(r.validTo)}</td><td>{ESTADO[r.status] ?? r.status}</td><td>{r.createdBy}</td>
              <td><button type="button" onClick={() => setSelected(r.id === selected ? null : r.id)}>{r.id === selected ? 'Cerrar' : 'Ver'}</button></td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={7} className="empty">Sin versiones registradas.</td></tr>}
        </tbody>
      </table>
      {selected && <MatrixDetail kind={kind} id={selected} onChanged={() => void load()} />}
    </div>
  );
}

/** APS-03: escalas publicadas por empleadores que no existen en GPR, importadas como plantillas (siempre BORRADOR). */
function ReferenceScalesTab() {
  const [rows, setRows] = useState<Header[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [form, setForm] = useState({ name: '', originEmployerName: '', referenceDate: '', sourceUrl: '', sourceDocument: '', sourceSha256: '', reason: '', matrix: 'NIVEL;A;B;C;D;E;F\n' });
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.get<Header[]>('/aps-career/reference-scales').then(setRows).catch((e) => setErr(e instanceof ApiError ? e.message : 'No se pudo cargar'));
  useEffect(() => { void load(); }, []);
  const hashFile = async (f: File) => {
    const d = await crypto.subtle.digest('SHA-256', await f.arrayBuffer());
    setForm((x) => ({ ...x, sourceSha256: [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('') }));
  };
  const submit = async () => {
    setMsg(null); setErr(null);
    try {
      const r = await api.post<{ created: boolean; reason?: string; scale: Header; observations: string[] }>('/aps-career/reference-scales/import', { ...form, sourceDocument: form.sourceDocument || undefined });
      setMsg(r.created ? `Importada: ${r.scale.name} v${r.scale.version} (BORRADOR / REFERENCIAL). ${r.observations.length ? `Observaciones: ${r.observations.length}.` : ''}` : r.reason ?? 'Sin cambios');
      setImporting(false); await load(); setSelected(r.scale.id);
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'No se pudo importar'); }
  };
  return (
    <div>
      <p className="hint">Escalas publicadas por empleadores que no existen en GPR (p. ej., para comparar o preparar una escala propia). Se importan sin modificar montos, con su fuente y huella; nunca se activan ni se vinculan a otro empleador. Reimportar el mismo documento con los mismos montos no crea otra versión.</p>
      {msg && <p className="hint">{msg}</p>}
      {err && <p className="error">{err}</p>}
      <div className="page-header"><button type="button" onClick={() => setImporting((v) => !v)}>{importing ? 'Cancelar' : 'Importar escala'}</button></div>
      {importing && (
        <div className="card form-grid">
          <label>Denominación<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label>Empleador de origen<input value={form.originEmployerName} onChange={(e) => setForm({ ...form, originEmployerName: e.target.value })} /></label>
          <label>Fecha de referencia<input type="date" value={form.referenceDate} onChange={(e) => setForm({ ...form, referenceDate: e.target.value })} /></label>
          <label>URL de la fuente<input value={form.sourceUrl} onChange={(e) => setForm({ ...form, sourceUrl: e.target.value })} /></label>
          <label>Documento<input value={form.sourceDocument} onChange={(e) => setForm({ ...form, sourceDocument: e.target.value })} /></label>
          <label>Documento de origen (PDF)<input type="file" onChange={(e) => { const f = e.target.files?.[0]; if (f) void hashFile(f); }} /><span className="hint">{form.sourceSha256 ? `SHA-256: ${form.sourceSha256.slice(0, 16)}…` : 'Se calcula la huella; el archivo no se sube.'}</span></label>
          <label style={{ gridColumn: '1 / -1' }}>Motivo<input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></label>
          <label style={{ gridColumn: '1 / -1' }}>Matriz (NIVEL;A;B;C;D;E;F — 15 filas, enteros CLP sin separadores)<textarea rows={17} style={{ fontFamily: 'monospace' }} value={form.matrix} onChange={(e) => setForm({ ...form, matrix: e.target.value })} /></label>
          <div className="form-actions"><button type="button" onClick={() => void submit()}>Importar como BORRADOR / REFERENCIAL</button></div>
        </div>
      )}
      <table className="table">
        <thead><tr><th>Denominación</th><th>Versión</th><th>Empleador de origen</th><th>Referencia</th><th>Estado</th><th>Importada</th><th></th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} style={{ background: r.id === selected ? '#eef2ff' : undefined }}>
              <td>{r.name}</td><td>v{r.version}</td><td>{r.originEmployerName}</td><td>{day(r.referenceDate)}</td><td>{ESTADO[r.status] ?? r.status} / Referencial</td><td>{r.importedAt ? new Date(r.importedAt).toLocaleDateString('es-CL') : '—'}</td>
              <td><button type="button" onClick={() => setSelected(r.id === selected ? null : r.id)}>{r.id === selected ? 'Cerrar' : 'Ver'}</button></td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={7} className="empty">Sin escalas referenciales.</td></tr>}
        </tbody>
      </table>
      {selected && <MatrixDetail kind="escala" id={selected} onChanged={() => void load()} />}
    </div>
  );
}

function ActivitiesTab() {
  const [rows, setRows] = useState<ApsTrainingActivity[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.get<ApsTrainingActivity[]>('/aps-training-activities').then(setRows).catch((e) => setErr(e instanceof ApiError ? e.message : 'No se pudo cargar'));
  useEffect(() => { void load(); }, []);
  const validate = async (a: ApsTrainingActivity) => {
    if (!window.confirm(`Validar técnicamente «${a.name}» (${a.pedagogicalHours} h)? Una actividad validada ya no cambia sus horas, nivel técnico ni institución.`)) return;
    setMsg(null); setErr(null);
    try { await api.post(`/aps-career/activities/${a.id}/validate`); setMsg('Actividad validada'); await load(); } catch (e) { setErr(e instanceof ApiError ? e.message : 'No se pudo validar'); }
  };
  return (
    <div>
      <p className="hint">Responsable Técnico de Capacitación APS: valida la institución, las horas, el nivel técnico y la inclusión en el Programa Municipal (art. 45) de cada actividad. Las actividades se registran en Utilidades → Cursos e Institución.</p>
      {msg && <p className="hint">{msg}</p>}
      {err && <p className="error">{err}</p>}
      <table className="table">
        <thead><tr><th>Código</th><th>Actividad</th><th>Horas</th><th>Programa Municipal</th><th>Estado</th><th></th></tr></thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.id}><td>{a.code}</td><td>{a.name}</td><td>{a.pedagogicalHours}</td><td>{a.includedInMunicipalProgram ? 'Sí' : 'No'}</td><td>{a.status === 'VALIDADA' ? 'Validada' : a.status}</td>
              <td>{a.status !== 'VALIDADA' && <button type="button" onClick={() => void validate(a)}>Validar técnicamente</button>}</td></tr>
          ))}
          {!rows.length && <tr><td colSpan={6} className="empty">Sin actividades registradas.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

export function ApsCareerPage() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') ?? 'carrera') as Kind | 'cursos' | 'referenciales';
  const entities = useEntities();
  const tabs = useMemo(() => [['carrera', 'Matriz de carrera'], ['escala', 'Escala de sueldos'], ['referenciales', 'Escalas referenciales'], ['cursos', 'Validación de cursos']] as const, []);
  return (
    <div>
      <h1>Carrera APS (Ley 19.378)</h1>
      <p className="hint">Matrices versionadas por entidad administradora: se preparan en borrador, se validan técnicamente, se aprueban en dos niveles (personas distintas, ninguna beneficiaria) y se activan con su acto. Una matriz incompleta o no aprobada no se usa en cálculos.</p>
      <div className="tabs">
        {tabs.map(([k, label]) => (
          <button key={k} type="button" className={tab === k ? 'active' : 'secondary'} onClick={() => setParams({ tab: k })}>{label}</button>
        ))}
      </div>
      {tab === 'cursos' ? <ActivitiesTab /> : tab === 'referenciales' ? <ReferenceScalesTab /> : <MatricesTab kind={tab} entities={entities} />}
    </div>
  );
}
