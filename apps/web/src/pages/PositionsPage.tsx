import { OrgDeleteDialog } from '../components/OrgObjectDialogs';
import { vigentes } from '../lib/vigentes';
import { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { LegalEntity } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { MASTER, QuickCreateModal, RecordDetailModal, type MasterKind } from '../components/MasterData';
import { findByResource, useMasterRegistry } from '../api/masterData';
import { downloadPositionPdf, type PositionDetail } from '../lib/positionPdf';

/**
 * POS-02 — Mantenedor universal de posiciones (cualquier empresa, sector y régimen). La ocupación y la
 * disponibilidad se calculan desde los contratos vigentes; el historial de versiones lo registra GPR.
 */
type Opt = { id: string; code?: string | null; name?: string; title?: string; level?: number; legalEntityId?: string | null; parentId?: string | null; parent?: { name: string } | null; status?: string };
type ProfReq = { catalogItemId: string; mandatory: boolean; notes: string };
/** Lista de opciones y recurso de cada maestro con creación rápida. */
const QUICK: Record<MasterKind, [string, string]> = { cargo: ['cargos', '/cargos'], costCenter: ['costCenters', '/cost-centers'], band: ['bands', '/salary-bands?status=ACTIVE'],
  profession: ['PROFESSION', '/position-catalogs/PROFESSION?status=ACTIVE'], specialty: ['PROFESSIONAL_SPECIALTY', '/position-catalogs/PROFESSIONAL_SPECIALTY?status=ACTIVE'], requirement: ['PROFESSIONAL_REQUIREMENT', '/position-catalogs/PROFESSIONAL_REQUIREMENT?status=ACTIVE'] };
const REQ_KIND: Record<string, string> = { PROFESSION: 'Profesión', PROFESSIONAL_SPECIALTY: 'Especialidad', PROFESSIONAL_REQUIREMENT: 'Requisito / habilitación' };
type Capacity = { authorizedSlots: number; authorizedHours: number | null; referenceHours: number | null; authorizedFte: number | null; occupiedSlots: number; occupiedHours: number; occupiedFte: number | null; availableSlots: number; availableHours: number | null; status: string; overAllocated: boolean;
  contracts: Array<{ id: string; employeeId: string; startDate: string; endDate: string | null; weeklyHours: number }> };
type Pos = Record<string, unknown> & { id: string; code: string | null; title: string; status: string; departmentId: string; department?: { name: string; code: string | null; level: number }; cargo?: { name: string } | null;
  salaryBand?: { code: string; name: string } | null; capacity?: Capacity; versions?: Array<{ id: string; version: number; changeType: string; effectiveDate: string; reason: string | null; performedBy: string | null; performedAt: string }> };
type Profile = { id: string; code: string; name: string; version: number; schema: { fields: Array<{ key: string; label: string; type: string; options?: string[]; catalogType?: string; required?: boolean }> } };
const today = () => new Date().toISOString().slice(0, 10);
const msgOf = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
const CATALOGS = [['positionTypeId', 'POSITION_TYPE', 'Tipo de posición'], ['occupationalFamilyId', 'OCCUPATIONAL_FAMILY', 'Familia ocupacional'], ['responsibilityLevelId', 'RESPONSIBILITY_LEVEL', 'Nivel de responsabilidad'],
  ['gradeId', 'GRADE', 'Grado o clasificación'], ['establishmentId', 'WORKPLACE', 'Establecimiento'], ['workplaceId', 'WORKPLACE', 'Lugar de prestación de servicios'], ['workdayModalityId', 'WORKDAY_MODALITY', 'Modalidad de jornada'],
  ['adminStatusId', 'ADMIN_STATUS', 'Estado administrativo'], ['budgetStatusId', 'BUDGET_STATUS', 'Estado presupuestario']] as const;
const REQS: Array<[string, string, 'text' | 'number' | 'list']> = [['formacion', 'Formación requerida', 'text'], ['titulo', 'Título profesional', 'text'], ['especialidad', 'Especialidad', 'text'], ['experienciaMinimaMeses', 'Experiencia mínima (meses)', 'number'],
  ['habilitaciones', 'Habilitaciones (separadas por ;)', 'list'], ['competencias', 'Competencias (separadas por ;)', 'list'], ['certificaciones', 'Certificaciones (separadas por ;)', 'list'], ['otros', 'Otros requisitos', 'text']];
const blank = (): Record<string, string> => ({ code: '', title: '', description: '', departmentId: '', cargoId: '', costCenterId: '', parentPositionId: '', salaryBandId: '', authorizedSlots: '1', authorizedWeeklyHours: '', referenceWeeklyHours: '', budgetAmount: '',
  occupancyMode: 'INDIVIDUAL', sectorProfileId: '', effectiveFrom: today(), effectiveTo: '', status: 'ACTIVE', reason: '', ...Object.fromEntries(CATALOGS.map(([k]) => [k, ''])) });

export function PositionsPage() {
  const { user } = useAuth();
  const canWrite = user?.role === 'ADMIN';
  const [entities, setEntities] = useState<LegalEntity[]>([]);
  const [f, setF] = useState({ legalEntityId: '', departmentId: '', status: '', q: '' });
  const [rows, setRows] = useState<Pos[]>([]);
  const [units, setUnits] = useState<Opt[]>([]);
  const [opts, setOpts] = useState<Record<string, Opt[]>>({});
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [reqs, setReqs] = useState<Record<string, string>>({});
  const [sector, setSector] = useState<Record<string, string | string[]>>({});
  const [alloc, setAlloc] = useState<Array<{ costCenterId: string; percentage: string }>>([]);
  const [regimes, setRegimes] = useState<string[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [detail, setDetail] = useState<Pos | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [orgDel, setOrgDel] = useState<string | null>(null);
  const [profReqs, setProfReqs] = useState<ProfReq[]>([]);
  const [pick, setPick] = useState({ profession: '', specialty: '', requirement: '' });
  const [quick, setQuick] = useState<{ kind: MasterKind; defaults?: Record<string, string> } | null>(null);
  const [view, setView] = useState<{ kind: MasterKind; row: Opt } | null>(null);
  // MNT-01: la creación rápida exige el permiso de creación del mantenedor (misma regla que la API); sin él no se ofrece.
  const mdReg = useMasterRegistry();
  const canQuick = (kind: MasterKind) => !!findByResource(mdReg, MASTER[kind].resource)?.can.create;
  const quickDefaults = (kind: MasterKind): Record<string, string> => {
    const le = (form?.legalEntityId as string | undefined) || f.legalEntityId;
    return MASTER[kind].fields.some((x) => x.key === 'legalEntityId') && le ? { legalEntityId: le } : {};
  };
  const loadOpt = async (key: string, path: string) => { try { const r = await api.get<Opt[]>(path); setOpts((o) => ({ ...o, [key]: r })); } catch { /* sin acceso */ } };

  useEffect(() => {
    api.get<LegalEntity[]>('/legal-entities').then((e) => { setEntities(e); if (e.length) setF((x) => ({ ...x, legalEntityId: e[0].id })); }).catch(() => setEntities([]));
    const load = async (key: string, path: string) => { try { const r = await api.get<Opt[]>(path); setOpts((o) => ({ ...o, [key]: r })); } catch { /* sin acceso */ } };
    void load('cargos', '/cargos'); void load('costCenters', '/cost-centers'); void load('bands', '/salary-bands?status=ACTIVE'); void load('regimes', '/labor-regimes');
    for (const [, type] of CATALOGS) void load(type, `/position-catalogs/${type}?status=ACTIVE`);
    for (const k of ['profession', 'specialty', 'requirement'] as const) void load(QUICK[k][0], QUICK[k][1]);
    api.get<Profile[]>('/sector-profiles').then(setProfiles).catch(() => setProfiles([]));
  }, []);
  const load = () => {
    if (!f.legalEntityId) return;
    const p = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]);
    api.get<Pos[]>(`/positions?${p.toString()}`).then(setRows).catch((e) => setMsg({ ok: false, text: msgOf(e, 'No se pudieron cargar las posiciones') }));
    api.get<Opt[]>(`/org-units?legalEntityId=${f.legalEntityId}&status=ACTIVE`).then(setUnits).catch(() => setUnits([]));
  };
  useEffect(load, [f.legalEntityId]); // eslint-disable-line react-hooks/exhaustive-deps
  const profile = useMemo(() => profiles.find((p) => p.id === form?.sectorProfileId) ?? null, [profiles, form?.sectorProfileId]);
  const set = (k: string) => (e: { target: { value: string } }) => setForm((x) => (x ? { ...x, [k]: e.target.value } : x));
  const sel = (k: string, label: string, list: Opt[] | undefined, lab: (o: Opt) => string = (o) => `${o.code ?? ''} ${o.name ?? o.title ?? ''}`) => (
    <label>{label}<select value={form?.[k] ?? ''} onChange={set(k)}><option value="">—</option>{vigentes(list, form?.[k]).map((o) => <option key={o.id} value={o.id}>{lab(o)}</option>)}</select></label>);

  // Selector con «+ Nuevo» (creación rápida en modal, sin perder el formulario) y «Ver» (detalle e historial).
  const selPlus = (k: string, label: string, kind: MasterKind) => {
    const list = opts[QUICK[kind][0]];
    const cur = list?.find((o) => o.id === form?.[k]);
    return (
      <label>{label}
        <span style={{ display: 'flex', gap: 4, minWidth: 0, alignItems: 'center' }}>
          <select style={{ flex: '1 1 0', minWidth: 0, width: 'auto' }} value={form?.[k] ?? ''} onChange={set(k)}><option value="">—</option>{vigentes(list, form?.[k]).map((o) => <option key={o.id} value={o.id}>{`${o.code ?? ''} ${o.name ?? ''}`}</option>)}</select>
          {canWrite && canQuick(kind) && <button type="button" className="btn" style={{ flex: 'none', whiteSpace: 'nowrap' }} title={`Crear ${label.toLowerCase()}`} onClick={() => setQuick({ kind, defaults: { __target: k, ...quickDefaults(kind) } })}>+ Nuevo</button>}
          <button type="button" className="btn" style={{ flex: 'none', whiteSpace: 'nowrap' }} disabled={!cur} onClick={() => cur && setView({ kind, row: cur })}>Ver</button>
        </span>
      </label>
    );
  };
  const reqPicker = (kind: 'profession' | 'specialty' | 'requirement', label: string) => {
    const list = (opts[QUICK[kind][0]] ?? []).filter((o) => kind !== 'specialty' || !pick.profession || o.parentId === pick.profession);
    const cur = list.find((o) => o.id === pick[kind]);
    const add = () => { if (pick[kind] && !profReqs.some((r) => r.catalogItemId === pick[kind])) setProfReqs([...profReqs, { catalogItemId: pick[kind], mandatory: true, notes: '' }]); };
    return (
      <label>{label}
        <span style={{ display: 'flex', gap: 4, minWidth: 0, alignItems: 'center' }}>
          <select style={{ flex: '1 1 0', minWidth: 0, width: 'auto' }} value={pick[kind]} onChange={(e) => setPick({ ...pick, [kind]: e.target.value, ...(kind === 'profession' ? { specialty: '' } : {}) })}>
            <option value="">—</option>{list.map((o) => <option key={o.id} value={o.id}>{`${o.code ?? ''} ${o.name ?? ''}${kind === 'specialty' && o.parent ? ` (${o.parent.name})` : ''}`}</option>)}
          </select>
          {canWrite && canQuick(kind) && <button type="button" className="btn" style={{ flex: 'none', whiteSpace: 'nowrap' }} title={`Crear ${label.toLowerCase()}`} onClick={() => setQuick({ kind, defaults: kind === 'specialty' && pick.profession ? { parentId: pick.profession } : {} })}>+ Nuevo</button>}
          <button type="button" className="btn" style={{ flex: 'none', whiteSpace: 'nowrap' }} disabled={!cur} onClick={() => cur && setView({ kind, row: cur })}>Ver</button>
          <button type="button" className="btn" style={{ flex: 'none', whiteSpace: 'nowrap' }} disabled={!pick[kind]} onClick={add}>Agregar</button>
        </span>
      </label>
    );
  };
  const allReqItems = () => [...(opts.PROFESSION ?? []), ...(opts.PROFESSIONAL_SPECIALTY ?? []), ...(opts.PROFESSIONAL_REQUIREMENT ?? [])];
  const reqType = (id: string) => (opts.PROFESSION ?? []).some((o) => o.id === id) ? 'PROFESSION' : (opts.PROFESSIONAL_SPECIALTY ?? []).some((o) => o.id === id) ? 'PROFESSIONAL_SPECIALTY' : 'PROFESSIONAL_REQUIREMENT';
  // Tras crear en el modal: refrescar la lista y seleccionar el registro nuevo (el formulario se conserva).
  const created = async (row: { id: string }) => {
    if (!quick) return;
    const { kind, defaults } = quick;
    await loadOpt(QUICK[kind][0], QUICK[kind][1]);
    if (kind === 'profession' || kind === 'specialty' || kind === 'requirement') {
      setPick((p) => ({ ...p, [kind]: row.id, ...(kind === 'specialty' && 'parentId' in (row as Record<string, unknown>) ? { profession: String((row as Record<string, unknown>).parentId) } : {}) }));
    } else if (defaults?.__target) setForm((x) => (x ? { ...x, [defaults.__target]: row.id } : x));
    setQuick(null);
    setMsg({ ok: true, text: 'Registro creado en su mantenedor y seleccionado' });
  };

  const startNew = () => { setEditing(null); setForm(blank()); setReqs({}); setSector({}); setAlloc([]); setRegimes([]); setProfReqs([]); };
  const startEdit = async (id: string) => {
    const p = await api.get<Pos>(`/positions/${id}`);
    const s = (k: string) => (p[k] === null || p[k] === undefined ? '' : String(p[k]));
    setEditing(id);
    setForm({ ...blank(), ...Object.fromEntries(Object.keys(blank()).map((k) => [k, s(k)])), effectiveFrom: s('effectiveFrom').slice(0, 10) || today(), effectiveTo: s('effectiveTo').slice(0, 10), reason: '' });
    const rq = (p.requirements ?? {}) as Record<string, unknown>;
    setReqs(Object.fromEntries(Object.entries(rq).map(([k, v]) => [k, Array.isArray(v) ? v.join('; ') : String(v ?? '')])));
    setSector((p.sectorAttributes ?? {}) as Record<string, string>);
    setAlloc(((p.costCenterAllocations ?? []) as Array<{ costCenterId: string; percentage: string }>).map((a) => ({ costCenterId: a.costCenterId, percentage: String(Number(a.percentage)) })));
    setRegimes(((p.laborRegimes ?? []) as Array<{ laborRegimeId: string }>).map((r) => r.laborRegimeId));
    setProfReqs(((p.professionalRequirements ?? []) as Array<{ catalogItemId: string; mandatory: boolean; notes: string | null }>).map((r) => ({ catalogItemId: r.catalogItemId, mandatory: r.mandatory, notes: r.notes ?? '' })));
  };
  const save = async () => {
    if (!form) return;
    const n = (k: string) => (form[k] === '' ? undefined : Number(form[k]));
    const requirements = Object.fromEntries(REQS.filter(([k]) => reqs[k]?.trim()).map(([k, , t]) => [k, t === 'list' ? reqs[k].split(';').map((x) => x.trim()).filter(Boolean) : t === 'number' ? Number(reqs[k]) : reqs[k].trim()]));
    const body: Record<string, unknown> = {
      ...Object.fromEntries(Object.entries(form).filter(([k]) => !['authorizedSlots', 'authorizedWeeklyHours', 'referenceWeeklyHours', 'budgetAmount', 'reason'].includes(k)).map(([k, v]) => [k, v === '' ? (editing ? '' : undefined) : v])),
      authorizedSlots: n('authorizedSlots'), authorizedWeeklyHours: n('authorizedWeeklyHours'), referenceWeeklyHours: n('referenceWeeklyHours'), budgetAmount: n('budgetAmount'),
      requirements, sectorAttributes: profile ? Object.fromEntries(Object.entries(sector).filter(([, v]) => v !== '' && !(Array.isArray(v) && !v.length)).map(([k, v]) => [k, profile.schema.fields.find((x) => x.key === k)?.type === 'number' ? Number(v) : v])) : undefined,
      costCenterAllocations: alloc.filter((a) => a.costCenterId).map((a) => ({ costCenterId: a.costCenterId, percentage: Number(a.percentage) })), laborRegimeIds: regimes, reason: form.reason || undefined,
      professionalRequirements: profReqs.map((r) => ({ catalogItemId: r.catalogItemId, mandatory: r.mandatory, notes: r.notes || undefined })),
    };
    if (!body.effectiveTo) delete body.effectiveTo;
    if (!profile) delete body.sectorAttributes;
    try {
      if (editing) await api.patch(`/positions/${editing}`, body); else await api.post('/positions', body);
      setMsg({ ok: true, text: editing ? 'Posición modificada (nueva versión en el historial)' : 'Posición creada' }); setForm(null); load();
    } catch (e) { setMsg({ ok: false, text: msgOf(e, 'No se pudo guardar') }); }
  };
  // Ficha PDF: siempre desde el detalle de la API (permisos y aislamiento por empresa).
  const [pdfBusy, setPdfBusy] = useState<string | null>(null);
  const pdf = async (id: string) => {
    setPdfBusy(id);
    try { await downloadPositionPdf(await api.get<PositionDetail>(`/positions/${id}`)); }
    catch (e) { setMsg({ ok: false, text: msgOf(e, 'No se pudo generar la ficha PDF') }); }
    finally { setPdfBusy(null); }
  };
  const fte = (c?: Capacity) => (c?.authorizedFte !== null && c?.authorizedFte !== undefined ? ` · FTE ${c.occupiedFte ?? 0}/${c.authorizedFte}` : '');

  return (
    <div className="page">
      <div className="page-header"><h1>Posiciones</h1>{canWrite && <button className="btn btn-primary" onClick={startNew}>Nueva posición</button>}</div>
      {orgDel && <OrgDeleteDialog kind="position" id={orgDel} onClose={() => setOrgDel(null)} onDone={(m) => { setOrgDel(null); setMsg({ ok: true, text: m }); load(); }} />}
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      <div className="card">
        <div className="form-grid">
          <label>Empresa<select value={f.legalEntityId} onChange={(e) => setF({ ...f, legalEntityId: e.target.value, departmentId: '' })}>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <label>Unidad<select value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value })}><option value="">Todas</option>{units.map((u) => <option key={u.id} value={u.id}>N{u.level} · {u.code} {u.name}</option>)}</select></label>
          <label>Estado<select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">Todos</option><option value="ACTIVE">Activa</option><option value="INACTIVE">Inactiva</option></select></label>
          <label>Buscar<input value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} /></label>
          <div><button className="btn" onClick={load}>Filtrar</button></div>
        </div>
        <table className="table">
          <thead><tr><th>Código</th><th>Posición</th><th>Unidad</th><th>Cargo</th><th>Banda</th><th>Cupos ocupados/autorizados</th><th>Horas ocupadas/autorizadas</th><th>Estado de ocupación</th><th>Estado</th><th /></tr></thead>
          <tbody>{rows.map((p) => (
            <tr key={p.id}><td><button className="btn-link" onClick={async () => setDetail(await api.get<Pos>(`/positions/${p.id}`))}>{p.code}</button></td><td>{p.title}</td><td>{p.department ? `N${p.department.level} · ${p.department.name}` : '—'}</td><td>{p.cargo?.name ?? '—'}</td><td>{p.salaryBand?.code ?? '—'}</td>
              <td>{p.capacity?.occupiedSlots ?? 0}/{p.capacity?.authorizedSlots ?? 1}</td><td>{p.capacity?.occupiedHours ?? 0}/{p.capacity?.authorizedHours ?? '—'}{fte(p.capacity)}</td>
              <td>{p.capacity?.status}{p.capacity?.overAllocated ? ' ⚠ sobre la dotación' : ''}</td><td>{p.status === 'ACTIVE' ? 'Activa' : 'Inactiva'}</td><td style={{ whiteSpace: 'nowrap' }}>{canWrite && <button className="btn" onClick={() => startEdit(p.id)}>Editar</button>}{canWrite && <> <button className="btn btn-danger" onClick={() => setOrgDel(p.id)}>Eliminar</button></>} <button className="btn" disabled={pdfBusy === p.id} onClick={() => pdf(p.id)}>{pdfBusy === p.id ? 'Generando…' : 'Generar PDF'}</button></td></tr>
          ))}</tbody>
        </table>
      </div>

      {form && (
        <div className="card">
          <h3>{editing ? 'Modificar posición' : 'Nueva posición'}</h3>
          <h4>Identificación</h4>
          <div className="form-grid">
            <label>Código<input value={form.code} maxLength={50} onChange={set('code')} /></label>
            <label>Denominación<input value={form.title} maxLength={150} onChange={set('title')} /></label>
            <label>Descripción<input value={form.description} maxLength={500} onChange={set('description')} /></label>
            {sel('departmentId', 'Unidad organizacional (N1, N2 o N3)', units, (u) => `N${u.level} · ${u.code ?? ''} ${u.name}`)}
            {selPlus('cargoId', 'Cargo', 'cargo')}
            {sel(CATALOGS[0][0], CATALOGS[0][2], opts[CATALOGS[0][1]])}{sel(CATALOGS[1][0], CATALOGS[1][2], opts[CATALOGS[1][1]])}
          </div>
          <h4>Dependencia y organización</h4>
          <div className="form-grid">
            {sel('parentPositionId', 'Posición superior', rows.filter((r) => r.id !== editing), (o) => `${o.code ?? ''} ${o.title ?? ''}`)}
            {selPlus('costCenterId', 'Centro de costo principal', 'costCenter')}
            {CATALOGS.slice(2, 7).map(([k, t, l]) => <span key={k}>{sel(k, l, opts[t])}</span>)}
            {selPlus('salaryBandId', 'Banda salarial', 'band')}
          </div>
          <p>Centros de costo adicionales (distribución; debe sumar 100 % e incluir el principal): {alloc.map((a, i) => (
            <span key={i}> <select value={a.costCenterId} onChange={(e) => setAlloc(alloc.map((x, j) => (j === i ? { ...x, costCenterId: e.target.value } : x)))}><option value="">—</option>{(opts.costCenters ?? []).map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</select>
              <input style={{ width: 70 }} type="number" value={a.percentage} onChange={(e) => setAlloc(alloc.map((x, j) => (j === i ? { ...x, percentage: e.target.value } : x)))} /> % </span>))}
            <button className="btn" onClick={() => setAlloc([...alloc, { costCenterId: '', percentage: '' }])}>+</button> <small>Suma: {alloc.reduce((s, a) => s + (Number(a.percentage) || 0), 0)} %</small></p>
          <h4>Dotación y presupuesto</h4>
          <div className="form-grid">
            <label>Modalidad de ocupación<select value={form.occupancyMode} onChange={set('occupancyMode')}><option value="INDIVIDUAL">Individual (1 cupo)</option><option value="MULTIPLE">Múltiples cupos</option><option value="COMPARTIDA">Compartida (horas)</option></select></label>
            <label>Cupos autorizados<input type="number" min={1} value={form.authorizedSlots} onChange={set('authorizedSlots')} /></label>
            <label>Jornada semanal autorizada (total)<input type="number" min={0} value={form.authorizedWeeklyHours} onChange={set('authorizedWeeklyHours')} /></label>
            <label>Jornada completa de referencia<input type="number" min={0} max={45} value={form.referenceWeeklyHours} onChange={set('referenceWeeklyHours')} /></label>
            <label>FTE autorizado (calculado)<input readOnly value={form.authorizedWeeklyHours && form.referenceWeeklyHours ? (Number(form.authorizedWeeklyHours) / Number(form.referenceWeeklyHours)).toFixed(3) : ''} /></label>
            <label>Presupuesto asociado<input type="number" min={0} value={form.budgetAmount} onChange={set('budgetAmount')} /></label>
            {CATALOGS.slice(7).map(([k, t, l]) => <span key={k}>{sel(k, l, opts[t])}</span>)}
          </div>
          <h4>Requisitos profesionales de la posición</h4>
          <p className="hint">Lo que exige el puesto (profesiones, especialidades y habilitaciones); no es la profesión registrada del colaborador.</p>
          <div className="form-grid">
            {reqPicker('profession', 'Profesión')}
            {reqPicker('specialty', 'Especialidad')}
            {reqPicker('requirement', 'Requisito o habilitación profesional')}
          </div>
          <table className="table">
            <thead><tr><th>Tipo</th><th>Requisito</th><th>Obligatorio</th><th>Observación</th><th /></tr></thead>
            <tbody>{profReqs.map((r, i) => { const it = allReqItems().find((o) => o.id === r.catalogItemId); return (
              <tr key={r.catalogItemId}><td>{REQ_KIND[reqType(r.catalogItemId)]}</td><td>{it ? `${it.code ?? ''} ${it.name ?? ''}${it.parent ? ` (${it.parent.name})` : ''}` : r.catalogItemId}</td>
                <td><input type="checkbox" checked={r.mandatory} onChange={(e) => setProfReqs(profReqs.map((x, j) => (j === i ? { ...x, mandatory: e.target.checked } : x)))} /></td>
                <td><input value={r.notes} maxLength={300} onChange={(e) => setProfReqs(profReqs.map((x, j) => (j === i ? { ...x, notes: e.target.value } : x)))} /></td>
                <td><button type="button" className="btn" style={{ flex: 'none', whiteSpace: 'nowrap' }} onClick={() => setProfReqs(profReqs.filter((_, j) => j !== i))}>Quitar</button></td></tr>); })}
              {!profReqs.length && <tr><td colSpan={5} className="empty">Sin requisitos profesionales asociados</td></tr>}</tbody>
          </table>
          <h4>Otros requisitos del puesto</h4>
          <div className="form-grid">{REQS.map(([k, l, t]) => <label key={k}>{l}<input type={t === 'number' ? 'number' : 'text'} value={reqs[k] ?? ''} onChange={(e) => setReqs({ ...reqs, [k]: e.target.value })} /></label>)}</div>
          <h4>Perfil sectorial y regímenes permitidos</h4>
          <div className="form-grid">
            <label>Perfil sectorial<select value={form.sectorProfileId} onChange={(e) => { setForm({ ...form, sectorProfileId: e.target.value }); setSector({}); }}><option value="">—</option>{profiles.map((p) => <option key={p.id} value={p.id}>{p.name} (v{p.version})</option>)}</select></label>
            {profile?.schema.fields.map((fl) => (
              <label key={fl.key}>{fl.label}{fl.required ? ' *' : ''}
                {fl.type === 'select' ? <select value={String(sector[fl.key] ?? '')} onChange={(e) => setSector({ ...sector, [fl.key]: e.target.value })}><option value="">—</option>{fl.options!.map((o) => <option key={o}>{o}</option>)}</select>
                  : fl.type === 'multiselect' ? <select multiple value={(sector[fl.key] as string[]) ?? []} onChange={(e) => setSector({ ...sector, [fl.key]: [...e.target.selectedOptions].map((o) => o.value) })}>{fl.options!.map((o) => <option key={o}>{o}</option>)}</select>
                    : fl.type === 'catalog' ? <select value={String(sector[fl.key] ?? '')} onChange={(e) => setSector({ ...sector, [fl.key]: e.target.value })}><option value="">—</option>{(opts[fl.catalogType ?? ''] ?? []).map((o) => <option key={o.id} value={o.id}>{o.code} {o.name}</option>)}</select>
                      : <input type={fl.type === 'number' ? 'number' : 'text'} value={String(sector[fl.key] ?? '')} onChange={(e) => setSector({ ...sector, [fl.key]: e.target.value })} />}
              </label>))}
            <label>Regímenes laborales permitidos<select multiple value={regimes} onChange={(e) => setRegimes([...e.target.selectedOptions].map((o) => o.value))}>{(opts.regimes ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
          </div>
          <h4>Control administrativo</h4>
          <div className="form-grid">
            <label>Vigencia desde<input type="date" value={form.effectiveFrom} onChange={set('effectiveFrom')} /></label>
            <label>Vigencia hasta<input type="date" value={form.effectiveTo} onChange={set('effectiveTo')} /></label>
            <label>Estado<select value={form.status} onChange={set('status')}><option value="ACTIVE">Activa</option><option value="INACTIVE">Inactiva</option></select></label>
            <label>Motivo de la modificación<input value={form.reason} maxLength={500} onChange={set('reason')} /></label>
          </div>
          <button className="btn btn-primary" onClick={save}>Guardar</button> <button className="btn" onClick={() => setForm(null)}>Cancelar</button>
        </div>
      )}
      {quick && <QuickCreateModal kind={quick.kind} defaults={Object.fromEntries(Object.entries(quick.defaults ?? {}).filter(([k]) => k !== '__target'))} onCreated={created} onClose={() => setQuick(null)} />}
      {view && <RecordDetailModal kind={view.kind} row={view.row} onClose={() => setView(null)} />}

      {detail && (
        <div className="card">
          <h3>{detail.code} · {detail.title} <button className="btn" disabled={pdfBusy === detail.id} onClick={() => pdf(detail.id)}>{pdfBusy === detail.id ? 'Generando…' : 'Generar PDF'}</button> <button className="btn" onClick={() => setDetail(null)}>Cerrar</button></h3>
          <p>Cupos {detail.capacity?.occupiedSlots}/{detail.capacity?.authorizedSlots} · horas {detail.capacity?.occupiedHours}/{detail.capacity?.authorizedHours ?? '—'}{fte(detail.capacity)} · disponibles {detail.capacity?.availableSlots} cupo(s){detail.capacity?.availableHours !== null ? ` / ${detail.capacity?.availableHours} h` : ''} · {detail.capacity?.status}</p>
          <h4>Requisitos profesionales</h4>
          <ul>{((detail.professionalRequirements ?? []) as Array<{ id: string; mandatory: boolean; notes: string | null; catalogItem: { catalogType: string; code: string; name: string; parent?: { name: string } | null } }>).map((r) => (
            <li key={r.id}>{REQ_KIND[r.catalogItem.catalogType]}: {r.catalogItem.code} {r.catalogItem.name}{r.catalogItem.parent ? ` (${r.catalogItem.parent.name})` : ''}{r.mandatory ? ' · obligatorio' : ' · deseable'}{r.notes ? ` · ${r.notes}` : ''}</li>))}
            {!(detail.professionalRequirements as unknown[] | undefined)?.length && <li>Sin requisitos profesionales</li>}</ul>
          <h4>Contratos vigentes</h4>
          <table className="table"><thead><tr><th>Contrato</th><th>Colaborador</th><th>Inicio</th><th>Término</th><th>Horas</th></tr></thead>
            <tbody>{(detail.capacity?.contracts ?? []).map((c) => <tr key={c.id}><td>{c.id.slice(-8)}</td><td>{c.employeeId.slice(-8)}</td><td>{c.startDate}</td><td>{c.endDate ?? '—'}</td><td>{c.weeklyHours}</td></tr>)}</tbody></table>
          <h4>Historial de versiones</h4>
          <table className="table"><thead><tr><th>Versión</th><th>Cambio</th><th>Efecto</th><th>Motivo</th><th>Usuario</th><th>Registro</th></tr></thead>
            <tbody>{(detail.versions ?? []).map((v) => <tr key={v.id}><td>{v.version}</td><td>{v.changeType}</td><td>{v.effectiveDate.slice(0, 10)}</td><td>{v.reason ?? '—'}</td><td>{v.performedBy ?? '—'}</td><td>{new Date(v.performedAt).toLocaleString('es-CL')}</td></tr>)}</tbody></table>
        </div>
      )}
    </div>
  );
}
