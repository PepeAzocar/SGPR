import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';

/**
 * SG-01 — Parámetros: organizaciones sindicales y gremiales (concepto de descuento propio, cuotas aprobadas
 * versionadas), matriz de elegibilidad por régimen y requisitos de antigüedad para beneficios.
 */
const day = (v: unknown) => (v ? `${String(v).slice(8, 10)}-${String(v).slice(5, 7)}-${String(v).slice(0, 4)}` : '—');
const until = (v: unknown) => (!v || String(v).startsWith('9999') ? 'Abierta' : day(v));
export const ORG_TYPES = [{ value: 'SINDICATO', label: 'Sindicato' }, { value: 'ASOCIACION_FUNCIONARIOS', label: 'Asociación de funcionarios' }, { value: 'ASOCIACION_GREMIAL', label: 'Asociación gremial' }];
export const typeLabel = (t: string) => ORG_TYPES.find((x) => x.value === t)?.label ?? t;
const NATURES = ['SERVICIO_PUBLICO', 'MUNICIPALIDAD', 'CORPORACION_MUNICIPAL', 'SLEP', 'PARTICULAR_SUBVENCIONADO', 'PRIVADO', 'OTRO'];
const BASES = [{ value: 'IMPONIBLE', label: 'Remuneración imponible' }, { value: 'IMPONIBLE_TOPADO', label: 'Imponible con tope' }, { value: 'SUELDO_BASE', label: 'Sueldo base' }, { value: 'TOTAL_HABERES', label: 'Total haberes' }];
const PARTIAL = [{ value: 'PROPORCIONAL', label: 'Proporcional (días comerciales)' }, { value: 'COMPLETA', label: 'Cuota completa' }, { value: 'SIN_COBRO', label: 'Sin cobro en mes parcial' }];

type Ref = { id: string; code?: string; name: string };
type Fee = { id: string; feeKind: string; feeType: string; value: string; percentageBase: string | null; partialMonthRule: string; ufValuationDate: string; effectiveFrom: string; effectiveTo: string | null; approvalReference: string; notes: string | null };
type Org = {
  id: string; code: string; name: string; organizationType: string; rut: string | null; status: string; effectiveFrom: string; effectiveTo: string | null; notes: string | null;
  bankId: string | null; bankAccountNumber: string | null; bankAccountHolderRut: string | null; concept: { code: string; name: string };
  entities: Array<{ legalEntityId: string; legalEntity: Ref }>; regimes: Array<{ laborRegimeId: string; laborRegime: Ref }>; fees: Fee[]; _count?: { affiliations: number };
  history?: Array<{ id: string; action: string; performedAt: string; performedBy: string | null; detail: unknown }>;
};
const feeText = (f: Fee) => `${f.feeKind === 'EXTRAORDINARIA' ? 'Extraord. · ' : ''}${f.feeType === 'PESOS' ? `$${Number(f.value).toLocaleString('es-CL')}` : f.feeType === 'UF' ? `${Number(f.value)} UF` : `${Number(f.value)} % ${BASES.find((b) => b.value === f.percentageBase)?.label.toLowerCase() ?? ''}`}`;
const errText = (e: unknown, fb: string) => (e instanceof ApiError ? e.message : fb);

function useCatalogs() {
  const [c, setC] = useState<{ entities: Ref[]; regimes: Ref[]; banks: Ref[]; contractTypes: Array<Ref & { laborRegimeId?: string }> }>({ entities: [], regimes: [], banks: [], contractTypes: [] });
  useEffect(() => {
    Promise.all([api.get<Ref[]>('/legal-entities'), api.get<Ref[]>('/labor-regimes'), api.get<Ref[]>('/banks').catch(() => []), api.get<Array<Ref & { laborRegimeId?: string }>>('/contract-types').catch(() => [])])
      .then(([entities, regimes, banks, contractTypes]) => setC({ entities, regimes, banks, contractTypes })).catch(() => undefined);
  }, []);
  return c;
}

function Checks({ legend, items, value, onChange }: { legend: string; items: Ref[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <fieldset className="check-grid" style={{ gridColumn: '1 / -1', border: '1px solid var(--border)', borderRadius: 6, padding: '0.5rem 0.75rem', margin: 0 }}>
      <legend style={{ fontSize: '0.85rem' }}>{legend}</legend>
      {items.map((i) => (
        <label key={i.id} style={{ flexDirection: 'row', alignItems: 'center', cursor: 'pointer' }}><input type="checkbox" checked={value.includes(i.id)} onChange={(e) => onChange(e.target.checked ? [...value, i.id] : value.filter((x) => x !== i.id))} />{i.code ? `${i.code} · ` : ''}{i.name}</label>
      ))}
    </fieldset>
  );
}

function Organizations({ canWrite }: { canWrite: boolean }) {
  const cat = useCatalogs();
  const [rows, setRows] = useState<Org[]>([]);
  const [sel, setSel] = useState<Org | null>(null);
  const [form, setForm] = useState<Record<string, any> | null>(null);
  const [fee, setFee] = useState<Record<string, string> | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => api.get<Org[]>('/unions/organizations').then(setRows).catch(() => setRows([]));
  const open = (id: string) => api.get<Org>(`/unions/organizations/${id}`).then(setSel).catch((e) => setMsg({ ok: false, text: errText(e, 'No se pudo abrir') }));
  useEffect(() => { void load(); }, []);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); setMsg({ ok: true, text: ok }); await load(); if (sel) await open(sel.id); return true; } catch (e) { setMsg({ ok: false, text: errText(e, 'No se pudo guardar') }); return false; }
  };
  const save = async () => {
    if (!form) return;
    const common = {
      name: form.name, rut: form.rut || undefined, effectiveFrom: form.effectiveFrom, effectiveTo: form.effectiveTo || null, bankId: form.bankId ?? '',
      bankAccountNumber: form.bankAccountNumber || undefined, bankAccountHolderRut: form.bankAccountHolderRut || undefined, notes: form.notes || undefined,
      legalEntityIds: form.legalEntityIds ?? [], laborRegimeIds: form.laborRegimeIds ?? [],
    };
    if (form.id && (form.reason ?? '').trim().length < 5) { setMsg({ ok: false, text: 'Indique el motivo de la modificación (mínimo 5 caracteres)' }); return; }
    try {
      const r = await (form.id ? api.patch<{ warnings?: string[] }>(`/unions/organizations/${form.id}`, { ...common, status: form.status, reason: form.reason })
        : api.post<{ warnings?: string[] }>('/unions/organizations', { ...common, code: form.code, organizationType: form.organizationType }));
      const w = r?.warnings?.length ? ` · Advertencias: ${r.warnings.join(' · ')}` : '';
      setMsg({ ok: true, text: `${form.id ? 'Organización actualizada (cambio registrado en el historial)' : 'Organización creada con su concepto de descuento'}${w}` });
      setForm(null); await load(); if (form.id) await open(form.id);
    } catch (e) { setMsg({ ok: false, text: errText(e, 'No se pudo guardar') }); }
  };
  const saveFee = async () => {
    if (!sel || !fee) return;
    if (await run(() => api.post(`/unions/organizations/${sel.id}/fees`, { ...fee, effectiveTo: fee.effectiveTo || undefined, percentageBase: fee.feeType === 'PORCENTAJE' ? fee.percentageBase : undefined }), 'Cuota registrada; la anterior se cerró el día previo y se reprocesan los afiliados')) setFee(null);
  };
  const closeFee = (f: Fee) => { const to = window.prompt('Cerrar la vigencia de la cuota al (AAAA-MM-DD):'); if (to) void run(() => api.post(`/unions/fees/${f.id}/close`, { effectiveTo: to }), 'Vigencia de la cuota cerrada'); };
  const remove = (o: Org) => { if (window.confirm(`¿Eliminar ${o.code}? Solo es posible sin cuotas, afiliaciones ni descuentos.`)) void run(() => api.delete(`/unions/organizations/${o.id}`), 'Organización eliminada').then(() => setSel(null)); };
  const current = (o: Org) => o.fees.filter((f) => f.feeKind === 'ORDINARIA' && (!f.effectiveTo || f.effectiveTo.startsWith('9999')))[0];
  return (
    <div className="card">
      <h2>Organizaciones</h2>
      {msg && !form && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      {canWrite && <button className="btn" onClick={() => setForm({ code: '', name: '', organizationType: 'SINDICATO', effectiveFrom: new Date().toISOString().slice(0, 10), legalEntityIds: [], laborRegimeIds: [] })}>Nueva organización</button>}
      <table className="table">
        <thead><tr><th>Código</th><th>Nombre</th><th>Tipo</th><th>RUT</th><th>Empresas</th><th>Concepto</th><th>Cuota ordinaria vigente</th><th>Afiliaciones</th><th>Estado</th><th /></tr></thead>
        <tbody>{rows.map((o) => (
          <tr key={o.id}><td>{o.code}</td><td>{o.name}</td><td>{typeLabel(o.organizationType)}</td><td>{o.rut ?? '—'}</td><td>{o.entities.map((e) => e.legalEntity.name).join(', ') || '—'}</td><td>{o.concept.code}</td>
            <td>{current(o) ? `${feeText(current(o))} desde ${day(current(o).effectiveFrom)}` : <span className="badge">Sin cuota</span>}</td><td>{o._count?.affiliations ?? 0}</td>
            <td><span className={`badge ${o.status === 'ACTIVE' ? 'active' : ''}`}>{o.status === 'ACTIVE' ? 'Activa' : 'Inactiva'}</span></td>
            <td><button className="btn" onClick={() => open(o.id)}>Ver</button></td></tr>
        ))}{!rows.length && <tr><td colSpan={10} className="empty">Sin organizaciones registradas</td></tr>}</tbody>
      </table>
      {form && (
        <div className="form-grid">
          {!form.id && <label>Código<input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} maxLength={30} /></label>}
          <label>Nombre<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={200} /></label>
          {!form.id && <label>Tipo<select value={form.organizationType} onChange={(e) => setForm({ ...form, organizationType: e.target.value })}>{ORG_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select></label>}
          <label>RUT<input value={form.rut ?? ''} onChange={(e) => setForm({ ...form, rut: e.target.value })} maxLength={12} /></label>
          {form.id && <label>Estado<select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}><option value="ACTIVE">Activa</option><option value="INACTIVE">Inactiva</option></select></label>}
          <label>Vigencia desde<input type="date" value={form.effectiveFrom ?? ''} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} /></label>
          <label>Vigencia hasta<input type="date" value={form.effectiveTo ?? ''} onChange={(e) => setForm({ ...form, effectiveTo: e.target.value })} /></label>
          <label>Banco de destino<select value={form.bankId ?? ''} onChange={(e) => setForm({ ...form, bankId: e.target.value })}><option value="">—</option>{cat.banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
          <label>Cuenta de destino<input value={form.bankAccountNumber ?? ''} onChange={(e) => setForm({ ...form, bankAccountNumber: e.target.value })} maxLength={30} /></label>
          <label>RUT titular de la cuenta<input value={form.bankAccountHolderRut ?? ''} onChange={(e) => setForm({ ...form, bankAccountHolderRut: e.target.value })} maxLength={12} /></label>
          <Checks legend="Empresas relacionadas" items={cat.entities} value={form.legalEntityIds ?? []} onChange={(v) => setForm({ ...form, legalEntityIds: v })} />
          <Checks legend="Regímenes admitidos (vacío = según la matriz de elegibilidad)" items={cat.regimes} value={form.laborRegimeIds ?? []} onChange={(v) => setForm({ ...form, laborRegimeIds: v })} />
          <label style={{ gridColumn: '1 / -1' }}>Observaciones<textarea value={form.notes ?? ''} onChange={(e) => setForm({ ...form, notes: e.target.value })} maxLength={500} /></label>
          {form.id && <label style={{ gridColumn: '1 / -1' }}>Motivo de la modificación (obligatorio)<input value={form.reason ?? ''} onChange={(e) => setForm({ ...form, reason: e.target.value })} maxLength={300} /></label>}
          {!form.id && <small style={{ gridColumn: '1 / -1' }}>Se crea el concepto de descuento SIN_{form.code || '<código>'}: identifica la organización en la liquidación.</small>}
          {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`} style={{ gridColumn: '1 / -1' }}>{msg.text}</div>}
          <div><button className="btn btn-primary" onClick={save}>Guardar</button> <button className="btn" onClick={() => setForm(null)}>Cancelar</button></div>
        </div>
      )}
      {sel && (
        <div className="card">
          <h3>{sel.code} · {sel.name} <small>({typeLabel(sel.organizationType)} · concepto {sel.concept.code})</small></h3>
          {canWrite && <p>
            <button className="btn" onClick={() => setForm({ ...sel, effectiveFrom: sel.effectiveFrom.slice(0, 10), effectiveTo: sel.effectiveTo?.slice(0, 10) ?? '', legalEntityIds: sel.entities.map((e) => e.legalEntityId), laborRegimeIds: sel.regimes.map((r) => r.laborRegimeId), reason: '' })}>Modificar</button>{' '}
            <button className="btn" onClick={() => setFee({ feeKind: 'ORDINARIA', feeType: 'PESOS', value: '', percentageBase: 'IMPONIBLE', partialMonthRule: 'PROPORCIONAL', ufValuationDate: 'FIN_PERIODO', effectiveFrom: '', effectiveTo: '', approvalReference: '', notes: '' })}>Nueva cuota</button>{' '}
            <button className="btn" onClick={() => remove(sel)}>Eliminar</button>{' '}<button className="btn" onClick={() => setSel(null)}>Cerrar</button>
          </p>}
          <p><small>Banco: {cat.banks.find((b) => b.id === sel.bankId)?.name ?? '—'} · Cuenta {sel.bankAccountNumber ?? '—'} · Regímenes: {sel.regimes.map((r) => r.laborRegime.code ?? r.laborRegime.name).join(', ') || 'según matriz'} · {sel.notes ?? ''}</small></p>
          <h4>Cuotas aprobadas (no se modifican: se cierra la vigencia y se registra una nueva)</h4>
          <table className="table">
            <thead><tr><th>Clase</th><th>Cuota</th><th>Mes parcial</th><th>UF a</th><th>Desde</th><th>Hasta</th><th>Documento de aprobación</th><th /></tr></thead>
            <tbody>{sel.fees.map((f) => (
              <tr key={f.id}><td>{f.feeKind === 'ORDINARIA' ? 'Ordinaria' : 'Extraordinaria'}</td><td>{feeText(f)}</td><td>{PARTIAL.find((p) => p.value === f.partialMonthRule)?.label}</td><td>{f.feeType === 'UF' ? (f.ufValuationDate === 'FIN_PERIODO' ? 'Fin del período' : 'Inicio del período') : '—'}</td>
                <td>{day(f.effectiveFrom)}</td><td>{until(f.effectiveTo)}</td><td>{f.approvalReference}</td><td>{canWrite && (!f.effectiveTo || f.effectiveTo.startsWith('9999')) && <button className="btn" onClick={() => closeFee(f)}>Cerrar vigencia</button>}</td></tr>
            ))}{!sel.fees.length && <tr><td colSpan={8} className="empty">Sin cuotas: no se descontará hasta registrar una</td></tr>}</tbody>
          </table>
          {fee && (
            <div className="form-grid">
              <label>Clase<select value={fee.feeKind} onChange={(e) => setFee({ ...fee, feeKind: e.target.value })}><option value="ORDINARIA">Ordinaria</option><option value="EXTRAORDINARIA">Extraordinaria</option></select></label>
              <label>Tipo<select value={fee.feeType} onChange={(e) => setFee({ ...fee, feeType: e.target.value })}><option value="PESOS">Pesos</option><option value="PORCENTAJE">Porcentaje</option><option value="UF">UF</option></select></label>
              <label>Valor<input type="number" step="0.0001" value={fee.value} onChange={(e) => setFee({ ...fee, value: e.target.value })} /></label>
              {fee.feeType === 'PORCENTAJE' && <label>Base del porcentaje<select value={fee.percentageBase} onChange={(e) => setFee({ ...fee, percentageBase: e.target.value })}>{BASES.map((b) => <option key={b.value} value={b.value}>{b.label}</option>)}</select></label>}
              {fee.feeType === 'UF' && <label>Valor UF a<select value={fee.ufValuationDate} onChange={(e) => setFee({ ...fee, ufValuationDate: e.target.value })}><option value="FIN_PERIODO">Último día del período</option><option value="INICIO_PERIODO">Primer día del período</option></select></label>}
              <label>Mes parcial<select value={fee.partialMonthRule} onChange={(e) => setFee({ ...fee, partialMonthRule: e.target.value })}>{PARTIAL.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</select></label>
              <label>Periodicidad<select disabled><option>Mensual</option></select></label>
              <label>Vigencia desde<input type="date" value={fee.effectiveFrom} onChange={(e) => setFee({ ...fee, effectiveFrom: e.target.value })} /></label>
              <label>Vigencia hasta{fee.feeKind === 'EXTRAORDINARIA' ? ' (obligatoria)' : ''}<input type="date" value={fee.effectiveTo} onChange={(e) => setFee({ ...fee, effectiveTo: e.target.value })} /></label>
              <label style={{ gridColumn: '1 / -1' }}>Referencia del documento que aprueba la cuota<input value={fee.approvalReference} onChange={(e) => setFee({ ...fee, approvalReference: e.target.value })} maxLength={300} /></label>
              <label style={{ gridColumn: '1 / -1' }}>Observaciones<input value={fee.notes} onChange={(e) => setFee({ ...fee, notes: e.target.value })} maxLength={500} /></label>
              <div><button className="btn btn-primary" onClick={saveFee}>Registrar cuota</button> <button className="btn" onClick={() => setFee(null)}>Cancelar</button></div>
            </div>
          )}
          <h4>Historial de cambios</h4>
          <table className="table"><thead><tr><th>Fecha</th><th>Acción</th><th>Usuario</th><th>Detalle</th></tr></thead>
            <tbody>{(sel.history ?? []).map((h) => <tr key={h.id}><td>{new Date(h.performedAt).toLocaleString('es-CL')}</td><td>{h.action}</td><td>{h.performedBy ?? '—'}</td><td><small>{JSON.stringify(h.detail)}</small></td></tr>)}</tbody></table>
        </div>
      )}
    </div>
  );
}

type Rule = { id: string; laborRegimeId: string; organizationType: string; employerNature: string | null; contractTypeId: string | null; allowed: boolean; singleActivePolicy: boolean; legalBasis: string; validated: boolean; effectiveFrom: string; effectiveTo: string | null; laborRegime: Ref; contractType: Ref | null };
function Eligibility({ canWrite }: { canWrite: boolean }) {
  const cat = useCatalogs();
  const [rows, setRows] = useState<Rule[]>([]);
  const [form, setForm] = useState<Record<string, any> | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => api.get<Rule[]>('/unions/eligibility-rules').then(setRows).catch(() => setRows([]));
  useEffect(() => { void load(); }, []);
  const save = async () => {
    if (!form) return;
    const body = { ...form, id: undefined, laborRegime: undefined, contractType: undefined, createdAt: undefined, updatedAt: undefined, updatedBy: undefined, employerNature: form.employerNature || null, contractTypeId: form.contractTypeId || null, effectiveTo: form.effectiveTo || null };
    try { await (form.id ? api.patch(`/unions/eligibility-rules/${form.id}`, body) : api.post('/unions/eligibility-rules', body)); setMsg({ ok: true, text: 'Regla guardada' }); setForm(null); void load(); }
    catch (e) { setMsg({ ok: false, text: errText(e, 'No se pudo guardar') }); }
  };
  return (
    <div className="card">
      <h2>Matriz de elegibilidad</h2>
      <p><small>Régimen × tipo de organización × naturaleza del empleador × tipo de contrato; prevalece la regla más específica. No restringe por rubro. Un mismo empleo no puede afiliarse a más de un sindicato a la vez (lo garantiza la base); «una afiliación principal» es una política configurable, no una prohibición legal general.</small></p>
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      {canWrite && <button className="btn" onClick={() => setForm({ laborRegimeId: cat.regimes[0]?.id ?? '', organizationType: 'SINDICATO', employerNature: '', contractTypeId: '', allowed: true, singleActivePolicy: false, legalBasis: '', validated: false, effectiveFrom: new Date().toISOString().slice(0, 10), effectiveTo: '' })}>Nueva regla</button>}
      <table className="table">
        <thead><tr><th>Régimen</th><th>Tipo</th><th>Empleador</th><th>Tipo de contrato</th><th>Admitida</th><th>Una afiliación principal</th><th>Fundamento</th><th>Validación jurídica</th><th>Vigencia</th><th /></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.id}><td>{r.laborRegime.code}</td><td>{typeLabel(r.organizationType)}</td><td>{r.employerNature ?? 'Cualquiera'}</td><td>{r.contractType?.name ?? 'Cualquiera'}</td><td>{r.allowed ? 'Sí' : 'No'}</td><td>{r.singleActivePolicy ? 'Sí' : 'No'}</td>
            <td><small>{r.legalBasis}</small></td><td><span className={`badge ${r.validated ? 'active' : ''}`}>{r.validated ? 'Validada' : 'Pendiente'}</span></td><td>{day(r.effectiveFrom)} – {until(r.effectiveTo)}</td>
            <td>{canWrite && <button className="btn" onClick={() => setForm({ ...r, employerNature: r.employerNature ?? '', contractTypeId: r.contractTypeId ?? '', effectiveFrom: r.effectiveFrom.slice(0, 10), effectiveTo: r.effectiveTo?.slice(0, 10) ?? '' })}>Editar</button>}</td></tr>
        ))}</tbody>
      </table>
      {form && (
        <div className="form-grid">
          <label>Régimen<select value={form.laborRegimeId} onChange={(e) => setForm({ ...form, laborRegimeId: e.target.value })}>{cat.regimes.map((r) => <option key={r.id} value={r.id}>{r.code} · {r.name}</option>)}</select></label>
          <label>Tipo de organización<select value={form.organizationType} onChange={(e) => setForm({ ...form, organizationType: e.target.value })}>{ORG_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select></label>
          <label>Naturaleza del empleador<select value={form.employerNature} onChange={(e) => setForm({ ...form, employerNature: e.target.value })}><option value="">Cualquiera</option>{NATURES.map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
          <label>Tipo de contrato<select value={form.contractTypeId} onChange={(e) => setForm({ ...form, contractTypeId: e.target.value })}><option value="">Cualquiera</option>{cat.contractTypes.filter((t) => !t.laborRegimeId || t.laborRegimeId === form.laborRegimeId).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <label><span><input type="checkbox" checked={form.allowed} onChange={(e) => setForm({ ...form, allowed: e.target.checked })} /> Admitida</span></label>
          <label><span><input type="checkbox" checked={form.singleActivePolicy} onChange={(e) => setForm({ ...form, singleActivePolicy: e.target.checked })} /> Política: una afiliación principal por relación laboral</span></label>
          <label><span><input type="checkbox" checked={form.validated} onChange={(e) => setForm({ ...form, validated: e.target.checked })} /> Validada jurídicamente</span></label>
          <label>Vigencia desde<input type="date" value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} /></label>
          <label>Vigencia hasta<input type="date" value={form.effectiveTo} onChange={(e) => setForm({ ...form, effectiveTo: e.target.value })} /></label>
          <label style={{ gridColumn: '1 / -1' }}>Fundamento legal o de política<textarea value={form.legalBasis} onChange={(e) => setForm({ ...form, legalBasis: e.target.value })} maxLength={500} /></label>
          <div><button className="btn btn-primary" onClick={save}>Guardar</button> <button className="btn" onClick={() => setForm(null)}>Cancelar</button></div>
        </div>
      )}
    </div>
  );
}

type Req = { id: string; code: string; name: string; organizationId: string | null; organizationType: string | null; requiredMonths: number; seniorityMode: string; status: string; effectiveFrom: string; effectiveTo: string | null; notes: string | null; organization: Ref | null };
function Requirements({ canWrite }: { canWrite: boolean }) {
  const [rows, setRows] = useState<Req[]>([]);
  const [orgs, setOrgs] = useState<Org[]>([]);
  const [form, setForm] = useState<Record<string, any> | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => api.get<Req[]>('/unions/benefit-requirements').then(setRows).catch(() => setRows([]));
  useEffect(() => { void load(); api.get<Org[]>('/unions/organizations').then(setOrgs).catch(() => setOrgs([])); }, []);
  const save = async () => {
    if (!form) return;
    const body = { code: form.code, name: form.name, organizationId: form.organizationId || null, organizationType: form.organizationId ? null : form.organizationType || null, requiredMonths: Number(form.requiredMonths), seniorityMode: form.seniorityMode, status: form.status, effectiveFrom: form.effectiveFrom, effectiveTo: form.effectiveTo || null, notes: form.notes || undefined };
    try { await (form.id ? api.patch(`/unions/benefit-requirements/${form.id}`, body) : api.post('/unions/benefit-requirements', body)); setMsg({ ok: true, text: 'Requisito guardado' }); setForm(null); void load(); }
    catch (e) { setMsg({ ok: false, text: errText(e, 'No se pudo guardar') }); }
  };
  return (
    <div className="card">
      <h2>Requisitos de antigüedad y carencias</h2>
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      {canWrite && <button className="btn" onClick={() => setForm({ code: '', name: '', organizationId: '', organizationType: 'SINDICATO', requiredMonths: 6, seniorityMode: 'CONTINUA', status: 'ACTIVE', effectiveFrom: new Date().toISOString().slice(0, 10), effectiveTo: '', notes: '' })}>Nuevo requisito</button>}
      <table className="table">
        <thead><tr><th>Código</th><th>Beneficio</th><th>Aplica a</th><th>Meses</th><th>Antigüedad</th><th>Vigencia</th><th>Estado</th><th /></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.id}><td>{r.code}</td><td>{r.name}</td><td>{r.organization ? `${r.organization.code} · ${r.organization.name}` : typeLabel(r.organizationType ?? '')}</td><td>{r.requiredMonths}</td><td>{r.seniorityMode === 'CONTINUA' ? 'Continua' : 'Acumulada'}</td><td>{day(r.effectiveFrom)} – {until(r.effectiveTo)}</td><td>{r.status === 'ACTIVE' ? 'Activo' : 'Inactivo'}</td>
            <td>{canWrite && <button className="btn" onClick={() => setForm({ ...r, organizationId: r.organizationId ?? '', organizationType: r.organizationType ?? '', effectiveFrom: r.effectiveFrom.slice(0, 10), effectiveTo: r.effectiveTo?.slice(0, 10) ?? '' })}>Editar</button>}</td></tr>
        ))}</tbody>
      </table>
      {form && (
        <div className="form-grid">
          <label>Código<input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} maxLength={30} /></label>
          <label>Beneficio<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={150} /></label>
          <label>Organización<select value={form.organizationId} onChange={(e) => setForm({ ...form, organizationId: e.target.value })}><option value="">— por tipo —</option>{orgs.map((o) => <option key={o.id} value={o.id}>{o.code} · {o.name}</option>)}</select></label>
          {!form.organizationId && <label>Tipo de organización<select value={form.organizationType} onChange={(e) => setForm({ ...form, organizationType: e.target.value })}>{ORG_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select></label>}
          <label>Meses requeridos<input type="number" min={1} value={form.requiredMonths} onChange={(e) => setForm({ ...form, requiredMonths: e.target.value })} /></label>
          <label>Antigüedad<select value={form.seniorityMode} onChange={(e) => setForm({ ...form, seniorityMode: e.target.value })}><option value="CONTINUA">Continua</option><option value="ACUMULADA">Acumulada</option></select></label>
          <label>Estado<select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}><option value="ACTIVE">Activo</option><option value="INACTIVE">Inactivo</option></select></label>
          <label>Vigencia desde<input type="date" value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} /></label>
          <label>Vigencia hasta<input type="date" value={form.effectiveTo} onChange={(e) => setForm({ ...form, effectiveTo: e.target.value })} /></label>
          <div><button className="btn btn-primary" onClick={save}>Guardar</button> <button className="btn" onClick={() => setForm(null)}>Cancelar</button></div>
        </div>
      )}
    </div>
  );
}

export function UnionOrganizationsPage() {
  const { user } = useAuth();
  const canWrite = user?.role === 'ADMIN' || user?.role === 'RRHH' || (user?.permissions ?? []).includes('people.manage');
  const [tab, setTab] = useState('ORGS');
  return (
    <div className="page">
      <div className="page-header"><h1>Sindicatos y Gremios</h1></div>
      <div className="card">
        <label>Sección{' '}
          <select value={tab} onChange={(e) => setTab(e.target.value)}>
            <option value="ORGS">Organizaciones y cuotas</option><option value="RULES">Matriz de elegibilidad</option><option value="REQS">Requisitos de antigüedad</option>
          </select>
        </label>{' '}<small>Afiliaciones y reportes: Gestión de Personas → Sindicatos &amp; Gremios.</small>
      </div>
      {tab === 'ORGS' && <Organizations canWrite={canWrite} />}
      {tab === 'RULES' && <Eligibility canWrite={canWrite} />}
      {tab === 'REQS' && <Requirements canWrite={canWrite} />}
    </div>
  );
}
