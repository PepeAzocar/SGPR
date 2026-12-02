import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { downloadFile, errText, upload } from './familyAllowanceShared';
import { todayCivil } from '../lib/datetime';

interface Emp { id: string; rut: string | null; name: string; status: string; members: number }
interface Recognition {
  id: string; administeringEntityType: string; ccafId: string | null; administeringEntityName: string | null; ccaf?: { code: string; legalName: string } | null; causanteTypeCode: string; benefitType: string; valuationType: string;
  resolutionFolio: string | null; resolutionDate: string | null; rightFrom: string; rightTo: string | null; status: string; paymentAuthorized: boolean; paymentFrom: string | null; documentId: string | null;
}
interface Condition { id: string; kind: string; validFrom: string; validTo: string | null; tramo: string | null; averageIncome: string | null; source: string | null; sensitive: boolean; masked?: boolean; notes: string | null }
interface Doc { id: string; documentType: string; originalName: string; sensitive: boolean; masked?: boolean; uploadedAt: string; sha256: string }
interface Member {
  id: string; run: string | null; firstNames: string; paternalLastName: string; maternalLastName: string | null; birthDate: string | null; sex: string | null; relationshipCode: string;
  bondFrom: string; bondTo: string | null; registryStatus: string; extinctionReason: string | null; observations: string | null; recognitions: Recognition[]; conditions: Condition[]; documents: Doc[];
}
interface Change { id: string; entity: string; action: string; reason: string | null; changedBy: string | null; changedAt: string }
type CatalogItem = { code: string; name: string; siagfCode: string | null; validated: boolean; legalBasis?: string | null; attributes?: { relationships?: string[]; valuation?: string; valuations?: string[]; benefit?: string; benefitByValuation?: Record<string, string>; requires?: string; requiresByValuation?: Record<string, string> } | null };
type Catalogs = Record<string, CatalogItem[]>;
interface Ccaf { id: string; code: string; legalName: string; tradeName: string | null }

const d = (v: string | null | undefined) => (v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : '—');
const today = () => todayCivil();
const REC_BADGE: Record<string, string> = { VIGENTE: 'active', EN_TRAMITE: 'open', SUSPENDIDA: 'open', EXTINGUIDA: 'inactive', RECHAZADA: 'inactive' };
const COND: Record<string, string> = { ESTUDIANTE: 'Acreditación estudiantil', INVALIDEZ: 'Acreditación de invalidez', VIVIR_A_EXPENSAS: 'Vive a expensas del beneficiario', TRAMO: 'Tramo de asignación familiar', AUC_VIGENTE: 'Acuerdo de Unión Civil vigente (Registro Civil)', EMBARAZO: 'Embarazo (quinto mes cumplido)' };
const DOC_TYPES: Record<string, string> = { RESOLUCION: 'Resolución de reconocimiento', CERTIFICADO_ALUMNO_REGULAR: 'Certificado de alumno regular', CERTIFICADO_INVALIDEZ: 'Certificado de invalidez (reservado)', DECLARACION_EXPENSAS: 'Declaración de vivir a expensas', CERTIFICADO_NACIMIENTO: 'Certificado de nacimiento', ACREDITACION_TRAMO: 'Acreditación de tramo', CERTIFICADO_AUC: 'Certificado de Acuerdo de Unión Civil (≤30 días)', CERTIFICADO_EMBARAZO: 'Certificado de embarazo', OTRO: 'Otro' };
const emptyMember = { run: '', firstNames: '', paternalLastName: '', maternalLastName: '', birthDate: '', sex: '', relationshipCode: 'HIJO', bondFrom: today(), observations: '' };
const emptyRec = { administeringEntityType: 'CCAF', ccafId: '', administeringEntityName: '', causanteTypeCode: '', benefitType: 'ASIGNACION_FAMILIAR', valuationType: 'SIMPLE', resolutionFolio: '', resolutionDate: '', rightFrom: today(), rightTo: '', status: 'VIGENTE', paymentAuthorized: true, paymentFrom: today(), documentId: '' };
const emptyCond = { kind: 'ESTUDIANTE', familyMemberId: '', validFrom: today(), validTo: '', tramo: 'A', averageIncome: '', source: '', documentId: '' };
const clean = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v !== null && v !== undefined));

/**
 * Gestión de Personas → Grupo Familiar (ASF-02): registro del integrante (independiente del derecho),
 * reconocimiento legal y autorización de pago, condiciones/acreditaciones y documentos de respaldo.
 */
export function FamilyGroupPage({ employeeId: fixedEmployee, personLabel, rut }: { employeeId?: string; personLabel?: string; rut?: string | null } = {}) {
  // FICHA-ACC: con employeeId la pantalla queda fijada a la persona de la ficha (sin buscador ni cambio de
  // colaborador). Integrantes, reconocimientos, condiciones y documentos usan los mismos endpoints y permisos.
  const [q, setQ] = useState('');
  const [emps, setEmps] = useState<Emp[]>([]);
  const [emp, setEmp] = useState<Emp | null>(fixedEmployee ? { id: fixedEmployee, rut: rut ?? null, name: personLabel ?? '', status: '', members: 0 } : null);
  const [data, setData] = useState<{ members: Member[]; tramo: Condition[]; canSeeSensitive: boolean } | null>(null);
  const [cat, setCat] = useState<Catalogs>({});
  const [ccafs, setCcafs] = useState<Ccaf[]>([]);
  const [memberForm, setMemberForm] = useState<typeof emptyMember | null>(null);
  const [editing, setEditing] = useState<Member | null>(null);
  const [recFor, setRecFor] = useState<Member | null>(null);
  const [recForm, setRecForm] = useState(emptyRec);
  const [condForm, setCondForm] = useState<typeof emptyCond | null>(null);
  const [history, setHistory] = useState<Record<string, Change[]>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const label = (type: string, code: string) => cat[type]?.find((c) => c.code === code)?.name ?? code;
  // Tipos de causante SIAGF admitidos para el parentesco (parentesco ≠ condición legal de causante).
  const causantesFor = (rel: string) => (cat.TIPO_CAUSANTE ?? []).filter((c) => c.attributes?.relationships?.includes(rel));
  const recDefaults = (rel: string) => { const c = causantesFor(rel)[0]; return { causanteTypeCode: c?.code ?? '', valuationType: c?.attributes?.valuation ?? 'SIMPLE', benefitType: c?.attributes?.benefit ?? 'ASIGNACION_FAMILIAR' }; };

  useEffect(() => { api.get<Catalogs>('/family-group/catalogs').then(setCat).catch(() => undefined); api.get<Ccaf[]>('/ccafs').then(setCcafs).catch(() => undefined); }, []);
  const search = async (e?: FormEvent) => { e?.preventDefault(); try { setEmps(await api.get<Emp[]>(`/family-group/employees?q=${encodeURIComponent(q)}`)); setMsg(null); } catch (x) { setMsg({ ok: false, text: errText(x, 'No se pudo buscar') }); } };
  const load = async (e = emp) => { if (e) setData(await api.get(`/family-group/employees/${e.id}/members`)); };
  useEffect(() => { load().catch((x) => setMsg({ ok: false, text: errText(x, 'No se pudo cargar') })); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [emp?.id]);
  const act = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); await load(); setMsg({ ok: true, text: ok }); return true; } catch (x) { setMsg({ ok: false, text: errText(x, 'No se pudo completar') }); return false; } };

  const saveMember = async (e: FormEvent) => {
    e.preventDefault();
    if (!memberForm || !emp) return;
    if (editing) {
      const reason = window.prompt('Motivo de la modificación (queda en el historial):');
      if (!reason?.trim()) return;
      const { bondFrom: _b, ...rest } = memberForm;
      if (await act(() => api.patch(`/family-group/members/${editing.id}`, { ...clean(rest), reason }), 'Integrante modificado')) { setMemberForm(null); setEditing(null); }
    } else if (await act(() => api.post(`/family-group/employees/${emp.id}/members`, clean(memberForm)), 'Integrante registrado')) setMemberForm(null);
  };
  const saveRec = async (e: FormEvent) => {
    e.preventDefault();
    if (!recFor) return;
    const body = clean({ ...recForm, ccafId: recForm.administeringEntityType === 'CCAF' ? recForm.ccafId : '', paymentFrom: recForm.paymentAuthorized ? recForm.paymentFrom : '' });
    if (await act(() => api.post(`/family-group/members/${recFor.id}/recognitions`, body), 'Reconocimiento registrado')) setRecFor(null);
  };
  const changeRec = (r: Recognition, change: Record<string, unknown>, text: string) => {
    const reason = window.prompt(`${text}. Motivo (queda en el historial):`);
    if (reason?.trim()) act(() => api.patch(`/family-group/recognitions/${r.id}`, { ...change, reason }), 'Reconocimiento actualizado');
  };
  const saveCond = async (e: FormEvent) => {
    e.preventDefault();
    if (!condForm || !emp) return;
    const body = clean({ ...condForm, tramo: condForm.kind === 'TRAMO' ? condForm.tramo : '', familyMemberId: condForm.kind === 'TRAMO' ? '' : condForm.familyMemberId, averageIncome: condForm.averageIncome ? Number(condForm.averageIncome) : '' });
    if (await act(() => api.post(`/family-group/employees/${emp.id}/conditions`, body), 'Condición registrada')) setCondForm(null);
  };
  const uploadDoc = async (m: Member | null, file: File | null, type: string) => {
    if (!file || !emp) return;
    const fd = new FormData(); fd.append('file', file); fd.append('documentType', type); if (m) fd.append('familyMemberId', m.id);
    await act(() => upload(`/family-group/employees/${emp.id}/documents`, fd), 'Documento incorporado');
  };
  const extinguish = (m: Member) => {
    const date = window.prompt(`Fecha de término del vínculo de ${m.firstNames} (AAAA-MM-DD):`, today()); if (!date) return;
    const reason = window.prompt('Motivo de la extinción:'); if (!reason?.trim()) return;
    act(() => api.post(`/family-group/members/${m.id}/extinguish`, { date, reason }), 'Vínculo extinguido (reconocimientos cerrados; se conserva el historial)');
  };
  const toggleHistory = async (m: Member) => {
    if (history[m.id]) { setHistory(({ [m.id]: _, ...r }) => r); return; }
    setHistory({ ...history, [m.id]: await api.get<Change[]>(`/family-group/members/${m.id}/history`) });
  };
  const members = data?.members ?? [];
  const paying = members.flatMap((m) => m.recognitions).filter((r) => r.status === 'VIGENTE' && r.paymentAuthorized).length;
  const docOptions = (m?: Member) => (m?.documents ?? []).filter((x) => !x.masked);

  return (
    <div>
      {!fixedEmployee && <div className="page-header"><h1>Grupo Familiar</h1></div>}
      <p className="hint">El registro del grupo familiar es independiente del derecho a pago y se conserva históricamente. El reconocimiento legal, la autorización de pago y las acreditaciones se registran por separado. El pago se basa en la valorización oficial de la entidad (Asignación Familiar → Importación Masiva).</p>
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      {!fixedEmployee && <form className="contract-filter" onSubmit={search}>
        <label>Colaborador (RUN o nombre)<input value={q} onChange={(e) => setQ(e.target.value)} placeholder="12.345.678-5 o apellido" /></label>
        <button type="submit">Buscar</button>
        <button type="button" onClick={() => downloadFile('/family-allowance/reports/grupo-familiar?format=xlsx', 'grupo_familiar.xlsx').catch((x) => setMsg({ ok: false, text: errText(x, 'No se pudo exportar') }))}>Exportar grupo familiar (todos)</button>
      </form>}
      {emps.length > 0 && !emp && (
        <table className="table"><thead><tr><th>RUN</th><th>Colaborador</th><th>Integrantes</th><th></th></tr></thead>
          <tbody>{emps.map((e) => <tr key={e.id}><td>{e.rut}</td><td>{e.name}</td><td>{e.members}</td><td><button onClick={() => setEmp(e)}>Abrir</button></td></tr>)}</tbody></table>
      )}
      {emp && data && (
        <div className="card">
          <div className="row-actions" style={{ justifyContent: 'space-between' }}>
            <h2 style={{ margin: 0 }}>{emp.name} <span className="hint">{emp.rut}</span></h2>
            <div className="row-actions">
              <button onClick={() => { setMemberForm({ ...emptyMember }); setEditing(null); }}>Agregar integrante</button>
              <button onClick={() => setCondForm({ ...emptyCond, kind: 'TRAMO' })}>Registrar tramo</button>
              <button onClick={() => downloadFile(`/family-allowance/reports/historico?format=xlsx&employeeId=${emp.id}`, 'historico.xlsx')}>Histórico de beneficios</button>
              {!fixedEmployee && <button onClick={() => { setEmp(null); setData(null); }}>Volver</button>}
            </div>
          </div>
          <p className="hint">{members.length} integrante(s) registrado(s); {members.filter((m) => m.recognitions.some((r) => r.status === 'VIGENTE')).length} con reconocimiento legal vigente como carga; {paying} carga(s) reconocida(s) con pago autorizado. {!data.canSeeSensitive && 'Los antecedentes sensibles (invalidez y documentos reservados) requieren el permiso family_allowance.sensitive.'}</p>
          {data.tramo.length > 0 && <p className="hint">Tramo acreditado: {data.tramo.map((t) => `${t.tramo} (${d(t.validFrom)} → ${t.validTo ? d(t.validTo) : 'vigente'}${t.averageIncome ? `, ingreso promedio $${Number(t.averageIncome).toLocaleString('es-CL')}` : ''}${t.source ? `, ${t.source}` : ''})`).join(' · ')}</p>}

          {memberForm && (
            <form className="card form-grid" onSubmit={saveMember}>
              <h3 className="person-section-title" style={{ gridColumn: '1 / -1' }}>{editing ? 'Modificar integrante' : 'Nuevo integrante'}</h3>
              <label>RUN<input value={memberForm.run} onChange={(e) => setMemberForm({ ...memberForm, run: e.target.value })} placeholder="opcional" /></label>
              <label>Nombres<input value={memberForm.firstNames} onChange={(e) => setMemberForm({ ...memberForm, firstNames: e.target.value })} maxLength={100} required /></label>
              <label>Apellido paterno<input value={memberForm.paternalLastName} onChange={(e) => setMemberForm({ ...memberForm, paternalLastName: e.target.value })} maxLength={60} required /></label>
              <label>Apellido materno<input value={memberForm.maternalLastName} onChange={(e) => setMemberForm({ ...memberForm, maternalLastName: e.target.value })} maxLength={60} /></label>
              <label>Fecha de nacimiento<input type="date" value={memberForm.birthDate} onChange={(e) => setMemberForm({ ...memberForm, birthDate: e.target.value })} /></label>
              <label>Parentesco<select value={memberForm.relationshipCode} onChange={(e) => setMemberForm({ ...memberForm, relationshipCode: e.target.value })}>{(cat.PARENTESCO ?? []).map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></label>
              <label>Sexo (si corresponde)<input value={memberForm.sex} onChange={(e) => setMemberForm({ ...memberForm, sex: e.target.value })} maxLength={20} /></label>
              {!editing && <label>Inicio del vínculo<input type="date" value={memberForm.bondFrom} onChange={(e) => setMemberForm({ ...memberForm, bondFrom: e.target.value })} required /></label>}
              <label style={{ gridColumn: '1 / -1' }}>Observaciones<input value={memberForm.observations} onChange={(e) => setMemberForm({ ...memberForm, observations: e.target.value })} /></label>
              <div className="form-actions row-actions"><button type="submit">Guardar</button><button type="button" onClick={() => { setMemberForm(null); setEditing(null); }}>Cancelar</button></div>
            </form>
          )}

          {recFor && (
            <form className="card form-grid" onSubmit={saveRec}>
              <h3 className="person-section-title" style={{ gridColumn: '1 / -1' }}>Reconocimiento legal — {recFor.firstNames} {recFor.paternalLastName}</h3>
              <label>Entidad administradora<select value={recForm.administeringEntityType} onChange={(e) => setRecForm({ ...recForm, administeringEntityType: e.target.value })}><option value="CCAF">Caja de Compensación</option><option value="IPS">IPS</option><option value="OTRA">Otra</option></select></label>
              {recForm.administeringEntityType === 'CCAF' ? <label>Caja<select value={recForm.ccafId} onChange={(e) => setRecForm({ ...recForm, ccafId: e.target.value })} required><option value="">Seleccionar…</option>{ccafs.map((c) => <option key={c.id} value={c.id}>{c.tradeName ?? c.legalName}</option>)}</select></label>
                : <label>Nombre de la entidad<input value={recForm.administeringEntityName} onChange={(e) => setRecForm({ ...recForm, administeringEntityName: e.target.value })} /></label>}
              <label>Tipo de causante (SIAGF)<select value={recForm.causanteTypeCode} onChange={(e) => { const c = causantesFor(recFor.relationshipCode).find((x) => x.code === e.target.value); setRecForm({ ...recForm, causanteTypeCode: e.target.value, valuationType: c?.attributes?.valuation ?? recForm.valuationType, benefitType: c?.attributes?.benefit ?? recForm.benefitType }); }} required>{causantesFor(recFor.relationshipCode).map((c) => <option key={c.code} value={c.code}>{c.code} · {c.name}{c.attributes?.requires ? ` (requiere: ${(COND[c.attributes.requires] ?? c.attributes.requires).toLowerCase()})` : ''}</option>)}</select></label>
              {causantesFor(recFor.relationshipCode).length === 0 && <p className="error" style={{ gridColumn: '1 / -1' }}>Este parentesco no tiene tipos de causante en el catálogo SIAGF.</p>}
              <label>Beneficio<select value={recForm.benefitType} onChange={(e) => setRecForm({ ...recForm, benefitType: e.target.value })}>{(cat.TIPO_BENEFICIO ?? []).map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></label>
              <label>Valorización<select value={recForm.valuationType} onChange={(e) => { const c = causantesFor(recFor.relationshipCode).find((x) => x.code === recForm.causanteTypeCode); setRecForm({ ...recForm, valuationType: e.target.value, benefitType: c?.attributes?.benefitByValuation?.[e.target.value] ?? c?.attributes?.benefit ?? recForm.benefitType }); }}>{(cat.TIPO_VALORIZACION ?? []).filter((v) => { const c = causantesFor(recFor.relationshipCode).find((x) => x.code === recForm.causanteTypeCode); return !c?.attributes?.valuations || c.attributes.valuations.includes(v.code); }).map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></label>
              <label>Folio de resolución<input value={recForm.resolutionFolio} onChange={(e) => setRecForm({ ...recForm, resolutionFolio: e.target.value })} maxLength={60} /></label>
              <label>Fecha de resolución<input type="date" value={recForm.resolutionDate} onChange={(e) => setRecForm({ ...recForm, resolutionDate: e.target.value })} /></label>
              <label>Derecho desde<input type="date" value={recForm.rightFrom} onChange={(e) => setRecForm({ ...recForm, rightFrom: e.target.value })} required /></label>
              <label>Derecho hasta (vacío = vigente)<input type="date" value={recForm.rightTo} onChange={(e) => setRecForm({ ...recForm, rightTo: e.target.value })} /></label>
              <label>Estado<select value={recForm.status} onChange={(e) => setRecForm({ ...recForm, status: e.target.value, paymentAuthorized: e.target.value === 'VIGENTE' && recForm.paymentAuthorized })}>{(cat.ESTADO_RECONOCIMIENTO ?? []).filter((c) => !['EXTINGUIDA', 'RECHAZADA'].includes(c.code)).map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></label>
              <label className="inline-check"><input type="checkbox" checked={recForm.paymentAuthorized} disabled={recForm.status !== 'VIGENTE'} onChange={(e) => setRecForm({ ...recForm, paymentAuthorized: e.target.checked })} /> Pago autorizado</label>
              {recForm.paymentAuthorized && <label>Inicio del pago<input type="date" value={recForm.paymentFrom} onChange={(e) => setRecForm({ ...recForm, paymentFrom: e.target.value })} required /></label>}
              <label>Documento de respaldo<select value={recForm.documentId} onChange={(e) => setRecForm({ ...recForm, documentId: e.target.value })}><option value="">—</option>{docOptions(recFor).map((x) => <option key={x.id} value={x.id}>{DOC_TYPES[x.documentType] ?? x.documentType}: {x.originalName}</option>)}</select></label>
              <div className="form-actions row-actions"><button type="submit">Registrar reconocimiento</button><button type="button" onClick={() => setRecFor(null)}>Cancelar</button></div>
            </form>
          )}

          {condForm && (
            <form className="card form-grid" onSubmit={saveCond}>
              <h3 className="person-section-title" style={{ gridColumn: '1 / -1' }}>Condición o acreditación</h3>
              <label>Tipo<select value={condForm.kind} onChange={(e) => setCondForm({ ...condForm, kind: e.target.value })}>{Object.entries(COND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
              {condForm.kind !== 'TRAMO'
                ? <label>Integrante<select value={condForm.familyMemberId} onChange={(e) => setCondForm({ ...condForm, familyMemberId: e.target.value })} required><option value="">Seleccionar…</option>{members.filter((m) => m.registryStatus === 'VIGENTE').map((m) => <option key={m.id} value={m.id}>{m.firstNames} {m.paternalLastName}</option>)}</select></label>
                : <><label>Tramo<select value={condForm.tramo} onChange={(e) => setCondForm({ ...condForm, tramo: e.target.value })}>{['A', 'B', 'C', 'D'].map((t) => <option key={t} value={t}>{t}</option>)}</select></label><label>Ingreso promedio considerado<input type="number" min={0} value={condForm.averageIncome} onChange={(e) => setCondForm({ ...condForm, averageIncome: e.target.value })} /></label></>}
              <label>Vigente desde<input type="date" value={condForm.validFrom} onChange={(e) => setCondForm({ ...condForm, validFrom: e.target.value })} required /></label>
              <label>Vigente hasta<input type="date" value={condForm.validTo} onChange={(e) => setCondForm({ ...condForm, validTo: e.target.value })} /></label>
              <label>Fuente documental<input value={condForm.source} onChange={(e) => setCondForm({ ...condForm, source: e.target.value })} maxLength={200} /></label>
              {condForm.kind === 'INVALIDEZ' && <p className="hint" style={{ gridColumn: '1 / -1' }}>Antecedente sensible: solo lo ven usuarios con permiso y cada consulta queda registrada.</p>}
              <div className="form-actions row-actions"><button type="submit">Registrar</button><button type="button" onClick={() => setCondForm(null)}>Cancelar</button></div>
            </form>
          )}

          <table className="table">
            <thead><tr><th>Integrante</th><th>Parentesco / vínculo</th><th>Reconocimientos</th><th>Condiciones</th><th>Documentos</th><th></th></tr></thead>
            <tbody>
              {members.length === 0 && <tr><td colSpan={6} className="empty">{fixedEmployee ? 'La persona no registra integrantes del grupo familiar ni cargas familiares.' : 'Sin integrantes registrados.'}</td></tr>}
              {members.map((m) => (
                <tr key={m.id}>
                  <td><strong>{m.firstNames} {m.paternalLastName} {m.maternalLastName ?? ''}</strong><div className="hint">{m.run ?? 'sin RUN'} · nac. {d(m.birthDate)}</div>
                    {m.registryStatus === 'EXTINGUIDO' && <div><span className="badge inactive">Extinguido {d(m.bondTo)}</span> <span className="hint">{m.extinctionReason}</span></div>}
                    {history[m.id] && <table className="table nested"><tbody>{history[m.id].map((c) => <tr key={c.id}><td className="hint">{c.changedAt.slice(0, 16).replace('T', ' ')} · {c.entity} {c.action}{c.reason ? ` — ${c.reason}` : ''} ({c.changedBy})</td></tr>)}</tbody></table>}
                  </td>
                  <td>{label('PARENTESCO', m.relationshipCode)}<div className="hint">desde {d(m.bondFrom)}{m.bondTo ? ` hasta ${d(m.bondTo)}` : ''}</div></td>
                  <td>
                    {m.recognitions.length === 0 && <span className="hint">Sin reconocimiento (integrante registrado)</span>}
                    {m.recognitions.map((r) => (
                      <div key={r.id} style={{ marginBottom: 4 }}>
                        <span className={`badge ${REC_BADGE[r.status]}`}>{label('ESTADO_RECONOCIMIENTO', r.status)}</span> {r.paymentAuthorized ? <span className="badge active">Pago autorizado desde {d(r.paymentFrom)}</span> : <span className="hint">sin pago autorizado</span>}
                        <div className="hint">{label('TIPO_CAUSANTE', r.causanteTypeCode)} · {label('TIPO_VALORIZACION', r.valuationType)} · {r.ccaf?.legalName ?? r.administeringEntityName ?? r.administeringEntityType} · {d(r.rightFrom)} → {r.rightTo ? d(r.rightTo) : 'vigente'}{r.resolutionFolio ? ` · folio ${r.resolutionFolio}` : ''}</div>
                        {['VIGENTE', 'EN_TRAMITE', 'SUSPENDIDA'].includes(r.status) && <div className="row-actions">
                          {r.status !== 'VIGENTE' && <button onClick={() => changeRec(r, { status: 'VIGENTE' }, 'Marcar como vigente')}>Vigente</button>}
                          {r.status === 'VIGENTE' && !r.paymentAuthorized && <button onClick={() => { const f = window.prompt('Inicio del pago (AAAA-MM-DD):', today()); if (f) changeRec(r, { paymentAuthorized: true, paymentFrom: f }, 'Autorizar pago'); }}>Autorizar pago</button>}
                          {r.paymentAuthorized && <button onClick={() => changeRec(r, { paymentAuthorized: false }, 'Retirar autorización de pago')}>Retirar pago</button>}
                          <button onClick={() => { const f = window.prompt('Fin del derecho (AAAA-MM-DD):', today()); if (f) changeRec(r, { status: 'EXTINGUIDA', rightTo: f, paymentAuthorized: false }, 'Extinguir reconocimiento'); }}>Extinguir</button>
                        </div>}
                      </div>
                    ))}
                  </td>
                  <td>{m.conditions.length === 0 ? '—' : m.conditions.map((c) => <div key={c.id} className="hint">{COND[c.kind]}{c.masked ? ' (reservado)' : ''}: {d(c.validFrom)} → {c.validTo ? d(c.validTo) : 'vigente'}{c.source ? ` · ${c.source}` : ''}</div>)}</td>
                  <td>
                    {m.documents.map((x) => <div key={x.id} className="hint">{x.masked ? 'Documento reservado' : <a href="#" onClick={(e) => { e.preventDefault(); downloadFile(`/family-group/documents/${x.id}`, x.originalName).catch((er) => setMsg({ ok: false, text: errText(er, 'Sin permiso') })); }}>{DOC_TYPES[x.documentType] ?? x.documentType}</a>}</div>)}
                    {m.registryStatus === 'VIGENTE' && <DocUpload onUpload={(f, t) => uploadDoc(m, f, t)} />}
                  </td>
                  <td className="row-actions">
                    {m.registryStatus === 'VIGENTE' && <>
                      <button onClick={() => { setRecFor(m); setRecForm({ ...emptyRec, ...recDefaults(m.relationshipCode) }); }}>Reconocimiento</button>
                      <button onClick={() => setCondForm({ ...emptyCond, familyMemberId: m.id })}>Condición</button>
                      <button onClick={() => { setEditing(m); setMemberForm({ run: m.run ?? '', firstNames: m.firstNames, paternalLastName: m.paternalLastName, maternalLastName: m.maternalLastName ?? '', birthDate: m.birthDate?.slice(0, 10) ?? '', sex: m.sex ?? '', relationshipCode: m.relationshipCode, bondFrom: m.bondFrom.slice(0, 10), observations: m.observations ?? '' }); }}>Modificar</button>
                      <button onClick={() => extinguish(m)}>Extinguir</button>
                    </>}
                    <button onClick={() => toggleHistory(m).catch(() => undefined)}>{history[m.id] ? 'Ocultar historial' : 'Historial'}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function DocUpload({ onUpload }: { onUpload: (f: File, type: string) => void }) {
  const [type, setType] = useState('RESOLUCION');
  return (
    <div className="row-actions">
      <select value={type} onChange={(e) => setType(e.target.value)} style={{ maxWidth: 140 }}>{Object.entries(DOC_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={(e) => { const f = e.target.files?.[0]; if (f) onUpload(f, type); e.target.value = ''; }} style={{ maxWidth: 160 }} />
    </div>
  );
}
