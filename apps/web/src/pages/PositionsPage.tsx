import { OrgDeleteDialog } from '../components/OrgObjectDialogs';
import { vigentes } from '../lib/vigentes';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from '../components/Modal';
import { api, ApiError } from '../api/client';
import type { LegalEntity } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { MASTER, QuickCreateModal, RecordDetailModal, type MasterKind } from '../components/MasterData';
import { allocationState, classificationDeviations, parentCandidates, parentPositionLabel, quickParentErrors, ROOT_POSITION_LABEL, regimeChoices, specialtiesFor, specialtyCompatibilityErrors, specialtyScope, toggleRegime, validToday, type QuickParent, type RegimeOpt, type SpecLink } from '../lib/positionRules';
import { CheckList } from '../components/CheckList';
import { findByResource, useMasterRegistry } from '../api/masterData';
import { downloadPositionPdf, type PositionDetail } from '../lib/positionPdf';
import { PositionApprovalPanel } from '../components/PositionApprovalPanel';
import { OriginDocumentSection } from '../components/OriginDocumentSection';
import { buildFdspoPdf, fdspoFileName, type FdspoMovement } from '../lib/positionFormPdf';
import { loadCompanyLogo } from '../lib/companyLogo';
import { todayCivil } from '../lib/datetime';

/**
 * POS-02 — Mantenedor universal de posiciones (cualquier empresa, sector y régimen). La ocupación y la
 * disponibilidad se calculan desde los contratos vigentes; el historial de versiones lo registra GPR.
 */
type Opt = { id: string; code?: string | null; name?: string; title?: string; level?: number; legalEntityId?: string | null; parentId?: string | null; parent?: { name: string } | null; status?: string;
  effectiveFrom?: string | null; effectiveTo?: string | null; validAt?: boolean; occupationalFamilyId?: string | null; responsibilityLevelId?: string | null; parentPositionId?: string | null; department?: { level: number; name: string } | null; attributes?: { alcance?: unknown } | null };
type ProfReq = { catalogItemId: string; mandatory: boolean; notes: string };
/** Lista de opciones y recurso de cada maestro con creación rápida (los catálogos, acotados a la empresa activa). */
const QUICK_FIXED: Partial<Record<MasterKind, [string, string]>> = { cargo: ['cargos', '/cargos'], costCenter: ['costCenters', '/cost-centers'], band: ['bands', '/salary-bands?status=ACTIVE'],
  profession: ['PROFESSION', '/position-catalogs/PROFESSION?status=ACTIVE'], specialty: ['PROFESSIONAL_SPECIALTY', '/position-catalogs/PROFESSIONAL_SPECIALTY?status=ACTIVE'], requirement: ['PROFESSIONAL_REQUIREMENT', '/position-catalogs/PROFESSIONAL_REQUIREMENT?status=ACTIVE'] };
const quickSource = (kind: MasterKind, le: string): [string, string] => {
  const t = MASTER[kind].catalogType;
  return QUICK_FIXED[kind] ?? [t!, `/position-catalogs/${t}?status=ACTIVE${le ? `&legalEntityId=${le}` : ''}`];
};
const REQ_KIND: Record<string, string> = { PROFESSION: 'Profesión', PROFESSIONAL_SPECIALTY: 'Especialidad', PROFESSIONAL_REQUIREMENT: 'Requisito / habilitación' };
type Capacity = { authorizedSlots: number; authorizedHours: number | null; referenceHours: number | null; authorizedFte: number | null; occupiedSlots: number; occupiedHours: number; occupiedFte: number | null; availableSlots: number; availableHours: number | null; status: string; overAllocated: boolean;
  contracts: Array<{ id: string; employeeId: string; startDate: string; endDate: string | null; weeklyHours: number }> };
type Pos = Record<string, unknown> & { id: string; code: string | null; title: string; status: string; departmentId: string; department?: { name: string; code: string | null; level: number }; cargo?: { name: string } | null;
  salaryBand?: { code: string; name: string } | null; capacity?: Capacity; versions?: Array<{ id: string; version: number; changeType: string; effectiveDate: string; reason: string | null; performedBy: string | null; performedAt: string }> };
type Profile = { id: string; code: string; name: string; version: number; schema: { fields: Array<{ key: string; label: string; type: string; options?: string[]; catalogType?: string; required?: boolean }> } };
const today = () => todayCivil();
const msgOf = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
const CATALOGS = [['positionTypeId', 'POSITION_TYPE', 'Tipo de posición'], ['occupationalFamilyId', 'OCCUPATIONAL_FAMILY', 'Familia ocupacional'], ['responsibilityLevelId', 'RESPONSIBILITY_LEVEL', 'Nivel de responsabilidad'],
  ['gradeId', 'GRADE', 'Grado o clasificación'], ['establishmentId', 'WORKPLACE', 'Establecimiento'], ['workplaceId', 'WORKPLACE', 'Lugar de prestación de servicios'], ['workdayModalityId', 'WORKDAY_MODALITY', 'Modalidad de jornada'],
  ['adminStatusId', 'ADMIN_STATUS', 'Estado administrativo'], ['budgetStatusId', 'BUDGET_STATUS', 'Estado presupuestario'], ['physicalLocationId', 'WORKPLACE', 'Ubicación física']] as const;
/** POS-04: catálogos con accesos «+ Nuevo» / «Ver» en las bandas Identificación y Dependencia y organización. */
const CAT_KIND: Record<string, MasterKind> = { positionTypeId: 'positionType', occupationalFamilyId: 'family', responsibilityLevelId: 'responsibility', gradeId: 'grade',
  establishmentId: 'workplace', workplaceId: 'workplace', workdayModalityId: 'workdayModality', physicalLocationId: 'workplace' };
const REQS: Array<[string, string, 'text' | 'number' | 'list']> = [['formacion', 'Formación requerida', 'text'], ['titulo', 'Título profesional', 'text'], ['especialidad', 'Especialidad', 'text'], ['experienciaMinimaMeses', 'Experiencia mínima (meses)', 'number'],
  ['habilitaciones', 'Habilitaciones (separadas por ;)', 'list'], ['competencias', 'Competencias (separadas por ;)', 'list'], ['certificaciones', 'Certificaciones (separadas por ;)', 'list'], ['otros', 'Otros requisitos', 'text']];
const blank = (): Record<string, string> => ({ code: '', title: '', description: '', departmentId: '', cargoId: '', costCenterId: '', parentPositionId: '', salaryBandId: '', authorizedSlots: '1', authorizedWeeklyHours: '', referenceWeeklyHours: '', budgetAmount: '', budgetPeriodicity: '',
  occupancyMode: 'INDIVIDUAL', sectorProfileId: '', effectiveFrom: today(), effectiveTo: '', status: 'ACTIVE', reason: '', classificationOverrideReason: '', originDocumentId: '', ...Object.fromEntries(CATALOGS.map(([k]) => [k, ''])) });

export function PositionsPage() {
  const { user } = useAuth();
  const canWrite = user?.role === 'ADMIN';
  const [entities, setEntities] = useState<LegalEntity[]>([]);
  const [f, setF] = useState({ legalEntityId: '', departmentId: '', status: '', q: '' });
  const [rows, setRows] = useState<Pos[]>([]);
  const [units, setUnits] = useState<Opt[]>([]);
  const [allPos, setAllPos] = useState<Opt[]>([]);
  const [opts, setOpts] = useState<Record<string, Opt[]>>({});
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [reqs, setReqs] = useState<Record<string, string>>({});
  const [sector, setSector] = useState<Record<string, string | string[]>>({});
  const [alloc, setAlloc] = useState<Array<{ costCenterId: string; percentage: string }>>([]);
  const [regimes, setRegimes] = useState<string[]>([]);
  // REG-POS: regímenes de contratos vigentes de la posición (inmutables en esos contratos: no se excluyen).
  const [regimesInUse, setRegimesInUse] = useState<string[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  // Clasificación con que se abrió la posición: la excepción al cargo se exige solo si se cambia (no se reescriben posiciones existentes).
  const [loadedClass, setLoadedClass] = useState<string>('');
  const [detail, setDetail] = useState<Pos | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [orgDel, setOrgDel] = useState<string | null>(null);
  const [profReqs, setProfReqs] = useState<ProfReq[]>([]);
  // PROF-ESP-01: asociaciones activas profesión ↔ especialidad y requisitos con que se abrió la posición.
  // null = la API aún no expone las asociaciones (versión anterior): se usa la profesión principal de cada especialidad.
  const [specLinks, setSpecLinks] = useState<Array<SpecLink & { effectiveFrom: string; effectiveTo: string | null }> | null>([]);
  const [savedReqs, setSavedReqs] = useState<string[]>([]);
  // POS-SUP: «+ Nuevo» / «Ver» de la posición superior abren el MISMO mantenedor de posiciones apilando el formulario de
  // origen (con sus datos no guardados); al guardar o cancelar se recupera tal cual (y se selecciona la superior creada).
  type Frame = { form: Record<string, string>; editing: string | null; reqs: Record<string, string>; sector: Record<string, string | string[]>; alloc: typeof alloc; regimes: string[]; regimesInUse: string[];
    profReqs: ProfReq[]; savedReqs: string[]; loadedClass: string; pick: typeof pick; mode: 'new' | 'edit'; origin: string };
  const [stack, setStack] = useState<Frame[]>([]);
  // POS-SUP: «+ Nuevo» de la posición superior = alta rápida en ventana (como los demás «+ Nuevo»): el formulario de
  // origen no se toca y la posición creada queda seleccionada como superior.
  const [parentNew, setParentNew] = useState<(QuickParent & { parentPositionId: string; error: string | null; saving: boolean }) | null>(null);
  const formRef = useRef<HTMLDivElement | null>(null);
  // Al abrir o cerrar la posición superior con «Ver», mostrar el formulario desde su encabezado (contexto visible),
  // una vez renderizado el contenido nuevo.
  const showFormTop = () => setTimeout(() => formRef.current?.scrollIntoView({ block: 'start' }), 60);
  const loadLinks = () => api.get<NonNullable<typeof specLinks>>('/profession-specialties?status=ACTIVE').then(setSpecLinks).catch(() => setSpecLinks(null));
  const [pick, setPick] = useState({ profession: '', specialty: '', requirement: '' });
  const [quick, setQuick] = useState<{ kind: MasterKind; defaults?: Record<string, string> } | null>(null);
  const [view, setView] = useState<{ kind: MasterKind; row: Opt } | null>(null);
  // MNT-01: la creación rápida exige el permiso de creación del mantenedor (misma regla que la API); sin él no se ofrece.
  const mdReg = useMasterRegistry();
  const canQuick = (kind: MasterKind) => !MASTER[kind].protected && !!findByResource(mdReg, MASTER[kind].resource)?.can.create;
  const quickDefaults = (kind: MasterKind): Record<string, string> => {
    const le = (form?.legalEntityId as string | undefined) || f.legalEntityId;
    return MASTER[kind].fields.some((x) => x.key === 'legalEntityId') && le ? { legalEntityId: le } : {};
  };
  const loadOpt = async (key: string, path: string) => { try { const r = await api.get<Opt[]>(path); setOpts((o) => ({ ...o, [key]: r })); } catch { /* sin acceso */ } };

  useEffect(() => {
    api.get<LegalEntity[]>('/legal-entities').then((e) => {
      setEntities(e);
      // Empresa activa del usuario (selector general) si está entre las autorizadas; si no, la primera.
      let active = ''; try { active = localStorage.getItem('gpr_company') ?? ''; } catch { /* preferencia opcional */ }
      if (e.length) setF((x) => ({ ...x, legalEntityId: e.some((y) => y.id === active) ? active : e[0].id }));
    }).catch(() => setEntities([]));
    void loadOpt('cargos', '/cargos'); void loadOpt('costCenters', '/cost-centers'); void loadOpt('bands', '/salary-bands?status=ACTIVE'); void loadOpt('regimes', '/labor-regimes');
    for (const k of ['profession', 'specialty', 'requirement'] as const) void loadOpt(...quickSource(k, ''));
    void loadLinks();
    api.get<Profile[]>('/sector-profiles').then(setProfiles).catch(() => setProfiles([]));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Catálogos acotados a la empresa (comunes + propios de la empresa).
  useEffect(() => {
    if (!f.legalEntityId) return;
    for (const t of new Set(CATALOGS.map(([, type]) => type))) void loadOpt(t, `/position-catalogs/${t}?status=ACTIVE&legalEntityId=${f.legalEntityId}`);
  }, [f.legalEntityId]); // eslint-disable-line react-hooks/exhaustive-deps
  const load = () => {
    if (!f.legalEntityId) return;
    const p = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]);
    api.get<Pos[]>(`/positions?${p.toString()}`).then(setRows).catch((e) => setMsg({ ok: false, text: msgOf(e, 'No se pudieron cargar las posiciones') }));
    // Todas las posiciones de la empresa (para la dependencia jerárquica, sin los filtros de la grilla).
    api.get<Opt[]>(`/positions?legalEntityId=${f.legalEntityId}`).then(setAllPos).catch(() => setAllPos([]));
    // Unidades de TODOS los niveles (N1 a N5 o más) de la empresa; el selector ofrece las vigentes.
    api.get<Opt[]>(`/org-units?legalEntityId=${f.legalEntityId}`).then(setUnits).catch(() => setUnits([]));
  };
  useEffect(load, [f.legalEntityId]); // eslint-disable-line react-hooks/exhaustive-deps
  const profile = useMemo(() => profiles.find((p) => p.id === form?.sectorProfileId) ?? null, [profiles, form?.sectorProfileId]);
  const set = (k: string) => (e: { target: { value: string } }) => setForm((x) => (x ? { ...x, [k]: e.target.value } : x));
  const sel = (k: string, label: string, list: Opt[] | undefined, lab: (o: Opt) => string = (o) => `${o.code ?? ''} ${o.name ?? o.title ?? ''}`) => (
    <label>{label}<select value={form?.[k] ?? ''} onChange={set(k)}><option value="">—</option>{vigentes(list, form?.[k]).map((o) => <option key={o.id} value={o.id}>{lab(o)}</option>)}</select></label>);

  const le = f.legalEntityId;
  // Opciones de la empresa activa: comunes (sin empresa) o propias; se conserva el valor ya elegido.
  const ofEntity = (list: Opt[] | undefined, k: string) => vigentes(list, form?.[k]).filter((o) => !o.legalEntityId || o.legalEntityId === le || o.id === form?.[k]);
  const btn = { flex: 'none', whiteSpace: 'nowrap' } as const;
  // Selector con «+ Nuevo» (creación rápida en modal, sin perder el formulario) y «Ver» (detalle e historial).
  // Los catálogos técnicos protegidos solo se consultan.
  const selPlus = (k: string, label: string, kind: MasterKind, onPick?: (id: string) => void) => {
    const list = opts[quickSource(kind, le)[0]];
    const cur = list?.find((o) => o.id === form?.[k]);
    return (
      <label>{label}
        <span style={{ display: 'flex', gap: 4, minWidth: 0, alignItems: 'center' }}>
          <select aria-label={label} style={{ flex: '1 1 0', minWidth: 0, width: 'auto' }} value={form?.[k] ?? ''} onChange={(e) => (onPick ? onPick(e.target.value) : set(k)(e))}><option value="">—</option>{ofEntity(list, k).map((o) => <option key={o.id} value={o.id}>{`${o.code ?? ''} ${o.name ?? ''}`}</option>)}</select>
          {canWrite && canQuick(kind) && <button type="button" className="btn" style={btn} title={`Crear ${label.toLowerCase()}`} onClick={() => setQuick({ kind, defaults: { __target: k, ...quickDefaults(kind) } })}>+ Nuevo</button>}
          <button type="button" className="btn" style={btn} disabled={!cur} title={MASTER[kind].protected ? 'Catálogo técnico protegido: solo consulta' : undefined} onClick={() => cur && setView({ kind, row: cur })}>Ver</button>
        </span>
      </label>
    );
  };
  const catSel = (k: string) => { const c = CATALOGS.find(([x]) => x === k)!; return selPlus(k, c[2], CAT_KIND[k]); };
  // POS-04: al elegir el cargo se heredan su familia ocupacional y su nivel de responsabilidad.
  const cargoOf = (id?: string) => (opts.cargos ?? []).find((c) => c.id === id);
  const pickCargo = (id: string) => setForm((x) => {
    if (!x) return x;
    const c = cargoOf(id);
    return { ...x, cargoId: id, ...(c?.occupationalFamilyId ? { occupationalFamilyId: c.occupationalFamilyId } : {}), ...(c?.responsibilityLevelId ? { responsibilityLevelId: c.responsibilityLevelId } : {}), classificationOverrideReason: '' };
  });
  const deviations = form ? classificationDeviations(cargoOf(form.cargoId), form) : [];
  const classKey = (x: Record<string, string> | null) => (x ? [x.cargoId, x.occupationalFamilyId, x.responsibilityLevelId].join('|') : '');
  const needsJustification = deviations.length > 0 && (!editing || classKey(form) !== loadedClass);
  const inherited = (k: 'occupationalFamilyId' | 'responsibilityLevelId') => { const c = cargoOf(form?.cargoId); return !!c?.[k] && c[k] === form?.[k]; };
  // Unidades de todos los niveles, en orden jerárquico, vigentes (más la ya asignada).
  const unitOptions = useMemo(() => {
    const byParent = new Map<string, Opt[]>();
    for (const u of units) { const p = u.parentId ?? ''; byParent.set(p, [...(byParent.get(p) ?? []), u]); }
    const ids = new Set(units.map((u) => u.id)), out: Opt[] = [];
    const walk = (p: string) => { for (const u of (byParent.get(p) ?? []).sort((a, b) => `${a.code ?? ''}`.localeCompare(`${b.code ?? ''}`))) { out.push(u); walk(u.id); } };
    walk(''); for (const u of units) if (u.parentId && !ids.has(u.parentId)) { out.push(u); walk(u.id); }
    return out.filter((u) => validToday(u) || u.id === form?.departmentId);
  }, [units, form?.departmentId]);
  // Dependencia: cualquier posición de la empresa salvo ella misma y sus dependientes (evita ciclos).
  const parentOptions = useMemo(() => {
    // Misma empresa (allPos), activa y con vigencia compatible; sin ella misma ni sus dependientes; se conserva la ya elegida.
    return parentCandidates(allPos, editing, form?.parentPositionId, { from: form?.effectiveFrom, to: form?.effectiveTo }).sort((a, b) => (a.department?.level ?? 9) - (b.department?.level ?? 9) || `${a.code}`.localeCompare(`${b.code}`));
  }, [allPos, editing, form?.parentPositionId, form?.effectiveFrom, form?.effectiveTo]);
  const ccList = ofEntity(opts.costCenters, 'costCenterId');
  const allocInfo = allocationState(form?.costCenterId ?? '', alloc);
  // PROF-ESP-01: profesiones exigidas y asociaciones vigentes en el período de la posición.
  const reqProfessions = profReqs.map((r) => r.catalogItemId).filter((id) => (opts.PROFESSION ?? []).some((o) => o.id === id));
  const linksOrParent = specLinks ?? (opts.PROFESSIONAL_SPECIALTY ?? []).filter((o) => o.parentId).map((o) => ({ professionId: String(o.parentId), specialtyId: o.id, effectiveFrom: o.effectiveFrom ?? '0000-01-01', effectiveTo: o.effectiveTo ?? null }));
  const periodLinks = linksOrParent.filter((l) => (!form?.effectiveTo || l.effectiveFrom.slice(0, 10) <= form.effectiveTo) && (!l.effectiveTo || !form?.effectiveFrom || l.effectiveTo.slice(0, 10) >= form.effectiveFrom));
  const reqItemsInfo = () => allReqItems().map((o) => ({ id: o.id, catalogType: reqType(o.id), name: o.name ?? o.code ?? o.id, scope: specialtyScope(o) }));
  const reqPicker = (kind: 'profession' | 'specialty' | 'requirement', label: string) => {
    const all = opts[quickSource(kind, le)[0]] ?? [];
    const list = kind === 'specialty' ? specialtiesFor(all, reqProfessions, periodLinks) : all;
    const cur = list.find((o) => o.id === pick[kind]);
    const add = () => { if (pick[kind] && !profReqs.some((r) => r.catalogItemId === pick[kind])) setProfReqs([...profReqs, { catalogItemId: pick[kind], mandatory: true, notes: '' }]); };
    return (
      <label>{label}
        <span style={{ display: 'flex', gap: 4, minWidth: 0, alignItems: 'center' }}>
          <select style={{ flex: '1 1 0', minWidth: 0, width: 'auto' }} value={pick[kind]} onChange={(e) => setPick({ ...pick, [kind]: e.target.value, ...(kind === 'profession' ? { specialty: '' } : {}) })}>
            <option value="">—</option>{list.map((o) => <option key={o.id} value={o.id}>{`${o.code ?? ''} ${o.name ?? ''}${kind === 'specialty' ? (specialtyScope(o) === 'TRANSVERSAL' ? ' (transversal)' : o.parent ? ` (${o.parent.name})` : '') : ''}`}</option>)}
          </select>
          {canWrite && canQuick(kind) && <button type="button" className="btn" style={{ flex: 'none', whiteSpace: 'nowrap' }} title={`Crear ${label.toLowerCase()}`} onClick={() => setQuick({ kind, defaults: kind === 'specialty' && (reqProfessions[0] || pick.profession) ? { parentId: reqProfessions[0] || pick.profession } : {} })}>+ Nuevo</button>}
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
    await loadOpt(...quickSource(kind, le));
    if (kind === 'specialty') await loadLinks(); // la profesión principal de la especialidad nueva queda asociada
    if (kind === 'profession' || kind === 'specialty' || kind === 'requirement') {
      setPick((p) => ({ ...p, [kind]: row.id, ...(kind === 'specialty' && 'parentId' in (row as Record<string, unknown>) ? { profession: String((row as Record<string, unknown>).parentId) } : {}) }));
    } else if (defaults?.__target === 'cargoId') pickCargo(row.id);
    else if (defaults?.__target) setForm((x) => (x ? { ...x, [defaults.__target]: row.id } : x));
    setQuick(null);
    setMsg({ ok: true, text: 'Registro creado en su mantenedor y seleccionado' });
  };

  const startNew = () => { setEditing(null); setForm(blank()); setReqs({}); setSector({}); setAlloc([]); setRegimes([]); setRegimesInUse([]); setProfReqs([]); setSavedReqs([]); };
  const startEdit = async (id: string) => {
    const p = await api.get<Pos>(`/positions/${id}`);
    const s = (k: string) => (p[k] === null || p[k] === undefined ? '' : String(p[k]));
    setEditing(id);
    setLoadedClass([s('cargoId'), s('occupationalFamilyId'), s('responsibilityLevelId')].join('|'));
    setForm({ ...blank(), ...Object.fromEntries(Object.keys(blank()).map((k) => [k, s(k)])), effectiveFrom: s('effectiveFrom').slice(0, 10) || today(), effectiveTo: s('effectiveTo').slice(0, 10), reason: '' });
    const rq = (p.requirements ?? {}) as Record<string, unknown>;
    setReqs(Object.fromEntries(Object.entries(rq).map(([k, v]) => [k, Array.isArray(v) ? v.join('; ') : String(v ?? '')])));
    setSector((p.sectorAttributes ?? {}) as Record<string, string>);
    setAlloc(((p.costCenterAllocations ?? []) as Array<{ costCenterId: string; percentage: string }>).map((a) => ({ costCenterId: a.costCenterId, percentage: String(Number(a.percentage)) })));
    setRegimes(((p.laborRegimes ?? []) as Array<{ laborRegimeId: string }>).map((r) => r.laborRegimeId));
    setRegimesInUse((p.laborRegimesInUse ?? []) as string[]);
    setProfReqs(((p.professionalRequirements ?? []) as Array<{ catalogItemId: string; mandatory: boolean; notes: string | null }>).map((r) => ({ catalogItemId: r.catalogItemId, mandatory: r.mandatory, notes: r.notes ?? '' })));
    setSavedReqs(((p.professionalRequirements ?? []) as Array<{ catalogItemId: string }>).map((r) => r.catalogItemId));
  };
  const pushFrame = (mode: 'new' | 'edit') => {
    if (!form) return;
    setStack((st) => [...st, { form, editing, reqs, sector, alloc, regimes, regimesInUse, profReqs, savedReqs, loadedClass, pick, mode, origin: `${form.code || '(nueva posición)'} ${form.title}`.trim() }]);
  };
  const popFrame = (createdId?: string) => {
    const top = stack[stack.length - 1];
    if (!top) return false;
    setStack((st) => st.slice(0, -1));
    setEditing(top.editing); setForm(createdId ? { ...top.form, parentPositionId: createdId } : top.form); setReqs(top.reqs); setSector(top.sector); setAlloc(top.alloc);
    setRegimes(top.regimes); setRegimesInUse(top.regimesInUse); setProfReqs(top.profReqs); setSavedReqs(top.savedReqs); setLoadedClass(top.loadedClass); setPick(top.pick);
    showFormTop();
    return true;
  };
  const parentPlus = async (mode: 'new' | 'view') => {
    if (!form) return;
    if (mode === 'view' && !canWrite) { if (form.parentPositionId) setDetail(await api.get<Pos>(`/positions/${form.parentPositionId}`)); return; }
    if (mode === 'new') {
      setParentNew({ code: '', title: '', departmentId: form.departmentId, cargoId: '', effectiveFrom: form.effectiveFrom || today(), effectiveTo: '', parentPositionId: '', error: null, saving: false });
      return;
    }
    const target = form.parentPositionId;
    pushFrame('edit');
    try { await startEdit(target); setMsg(null); showFormTop(); } catch (e) { popFrame(); setMsg({ ok: false, text: msgOf(e, 'No se pudo abrir la posición superior') }); }
  };
  // Alta rápida: mismo servicio de Posiciones (POST /positions, con todas sus validaciones); hereda del cargo su familia
  // ocupacional y su nivel de responsabilidad. El resto de los datos se completa después con «Ver».
  // Sin la posición de origen ni sus dependientes: la nueva superior no puede depender de ellas (ciclo).
  const parentNewOptions = parentNew ? parentCandidates(allPos, editing, null, { from: parentNew.effectiveFrom, to: parentNew.effectiveTo || null }) : [];
  const [parentOrigin, setParentOrigin] = useState('');
  const saveParentNew = async () => {
    if (!parentNew || !form) return;
    if (!parentOrigin) { setParentNew({ ...parentNew, error: 'Documento de origen y autorización obligatorio para crear la posición superior' }); return; }
    const errors = quickParentErrors(parentNew, { effectiveFrom: form.effectiveFrom, effectiveTo: form.effectiveTo });
    if (errors.length) { setParentNew({ ...parentNew, error: errors.join('; ') }); return; }
    const c = cargoOf(parentNew.cargoId);
    setParentNew({ ...parentNew, saving: true, error: null });
    try {
      const created = await api.post<{ id: string; code: string; title: string }>('/positions', {
        code: parentNew.code.trim(), title: parentNew.title.trim(), departmentId: parentNew.departmentId, cargoId: parentNew.cargoId, effectiveFrom: parentNew.effectiveFrom,
        ...(parentNew.effectiveTo ? { effectiveTo: parentNew.effectiveTo } : {}), ...(parentNew.parentPositionId ? { parentPositionId: parentNew.parentPositionId } : {}),
        ...(c?.occupationalFamilyId ? { occupationalFamilyId: c.occupationalFamilyId } : {}), ...(c?.responsibilityLevelId ? { responsibilityLevelId: c.responsibilityLevelId } : {}),
        status: 'ACTIVE', reason: 'Creada como posición superior desde el formulario de Posiciones', originDocumentId: parentOrigin || undefined });
      if (f.legalEntityId) setAllPos(await api.get<Opt[]>(`/positions?legalEntityId=${f.legalEntityId}`));
      setForm((x) => (x ? { ...x, parentPositionId: created.id } : x));
      setParentNew(null);
      setMsg({ ok: true, text: `Posición «${created.code} ${created.title}» creada y seleccionada como posición superior (los datos del formulario se conservan; guarde para registrar la dependencia)` });
      load();
    } catch (e) { setParentNew((x) => (x ? { ...x, saving: false, error: msgOf(e, 'No se pudo crear la posición superior') } : x)); }
  };
  const cancel = () => { if (!popFrame()) setForm(null); };
  const save = async () => {
    if (!form) return;
    if (!form.originDocumentId) { setMsg({ ok: false, text: 'Documento de origen y autorización obligatorio: incorpore y vincule el documento autorizado antes de registrar' }); return; }
    if (needsJustification && form.classificationOverrideReason.trim().length < 10) { setMsg({ ok: false, text: `La posición se aparta de su cargo en ${deviations.join(' y ')}: registre la justificación de la excepción (mínimo 10 caracteres)` }); return; }
    const specErrors = specialtyCompatibilityErrors({ selected: profReqs.map((r) => r.catalogItemId), previous: savedReqs, items: reqItemsInfo(), links: periodLinks });
    if (specErrors.length) { setMsg({ ok: false, text: `Requisitos profesionales: ${specErrors.join('; ')}` }); return; }
    if (allocInfo.mode === 'split' && allocInfo.errors.length) { setMsg({ ok: false, text: `Distribución de centros de costo: ${allocInfo.errors.join('; ')}` }); return; }
    const n = (k: string) => (form[k] === '' ? undefined : Number(form[k]));
    const requirements = Object.fromEntries(REQS.filter(([k]) => reqs[k]?.trim()).map(([k, , t]) => [k, t === 'list' ? reqs[k].split(';').map((x) => x.trim()).filter(Boolean) : t === 'number' ? Number(reqs[k]) : reqs[k].trim()]));
    const body: Record<string, unknown> = {
      ...Object.fromEntries(Object.entries(form).filter(([k]) => !['authorizedSlots', 'authorizedWeeklyHours', 'referenceWeeklyHours', 'budgetAmount', 'reason'].includes(k)).map(([k, v]) => [k, v === '' ? (editing ? '' : undefined) : v])),
      authorizedSlots: n('authorizedSlots'), authorizedWeeklyHours: n('authorizedWeeklyHours'), referenceWeeklyHours: n('referenceWeeklyHours'), budgetAmount: n('budgetAmount'),
      requirements, sectorAttributes: profile ? Object.fromEntries(Object.entries(sector).filter(([, v]) => v !== '' && !(Array.isArray(v) && !v.length)).map(([k, v]) => [k, profile.schema.fields.find((x) => x.key === k)?.type === 'number' ? Number(v) : v])) : undefined,
      costCenterAllocations: alloc.filter((a) => a.costCenterId || a.percentage !== '').map((a) => ({ costCenterId: a.costCenterId, percentage: Number(a.percentage) })), laborRegimeIds: regimes, reason: form.reason || undefined,
      professionalRequirements: profReqs.map((r) => ({ catalogItemId: r.catalogItemId, mandatory: r.mandatory, notes: r.notes || undefined })),
    };
    if (!body.effectiveTo) delete body.effectiveTo;
    if (!profile) delete body.sectorAttributes;
    try {
      const res = editing ? await api.patch<{ id: string }>(`/positions/${editing}`, body) : await api.post<{ id: string }>('/positions', body);
      if (stack.length) {
        const created = !editing ? res?.id : undefined;
        popFrame(created);
        setMsg({ ok: true, text: created ? 'Posición creada y seleccionada como posición superior; se recuperó el formulario de origen' : 'Posición superior modificada (nueva versión en el historial); se recuperó el formulario de origen' });
      } else { setMsg({ ok: true, text: editing ? 'Posición modificada (nueva versión en el historial)' : 'Posición creada' }); setForm(null); }
      load();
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
  // DOC-02: formulario de definición (documento de ORIGEN). Generarlo no crea ni modifica posiciones ni versiones.
  const [fdspo, setFdspo] = useState<{ movement: FdspoMovement; fillable: boolean; positionId: string | null } | null>(null);
  const [regPending, setRegPending] = useState<Set<string>>(new Set());
  useEffect(() => { if (f.legalEntityId) api.get<Array<{ id: string }>>(`/position-documents/regularization?legalEntityId=${f.legalEntityId}`).then((r) => setRegPending(new Set(r.map((x) => x.id)))).catch(() => setRegPending(new Set())); }, [f.legalEntityId, rows]);
  const downloadFdspo = async () => {
    if (!fdspo) return;
    try {
      const le = entities.find((e) => e.id === f.legalEntityId) as (LegalEntity & { legalName?: string | null; rut?: string | null; code?: string }) | undefined;
      const position = fdspo.positionId ? await api.get<PositionDetail>(`/positions/${fdspo.positionId}`) : null;
      const dependencies = fdspo.movement === 'SUPRESION' && fdspo.positionId ? (await api.get<{ blockers: string[] }>(`/positions/${fdspo.positionId}/suppression-check?on=${today()}`)).blockers : [];
      const nmList = (xs: Opt[] | undefined) => (xs ?? []).filter((x) => x.status === undefined || x.status === 'ACTIVE').map((x) => ({ code: x.code, name: x.name ?? x.title }));
      const catalogs: Record<string, Array<{ code?: string | null; name?: string | null }>> = fdspo.movement === 'SUPRESION' ? {} : {
        'Unidades organizacionales': nmList(units), 'Posiciones (posición superior)': nmList(allPos), Cargos: nmList(ofEntity(opts.cargos, '__none')), 'Centros de costo': nmList(ofEntity(opts.costCenters, '__none')),
        'Establecimientos, lugares y ubicaciones físicas': nmList(opts.WORKPLACE), 'Tipos de posición': nmList(opts.POSITION_TYPE), 'Familias ocupacionales': nmList(opts.OCCUPATIONAL_FAMILY), 'Niveles de responsabilidad': nmList(opts.RESPONSIBILITY_LEVEL),
        'Grados o clasificaciones': nmList(opts.GRADE), 'Modalidades de jornada': nmList(opts.WORKDAY_MODALITY), 'Estados administrativos': nmList(opts.ADMIN_STATUS), 'Estados presupuestarios': nmList(opts.BUDGET_STATUS), 'Bandas salariales': nmList(opts.bands), 'Regímenes laborales': nmList(opts.regimes),
      };
      const logo = await loadCompanyLogo(f.legalEntityId);
      const o = { movement: fdspo.movement, fillable: fdspo.fillable, company: le ?? null, position, referenceVersion: position?.versions?.[0]?.version ?? null, dependencies, catalogs, logo };
      buildFdspoPdf(o).save(fdspoFileName(o));
      setFdspo(null);
    } catch (e) { setMsg({ ok: false, text: msgOf(e, 'No se pudo generar el formulario') }); }
  };
  const fte = (c?: Capacity) => (c?.authorizedFte !== null && c?.authorizedFte !== undefined ? ` · FTE ${c.occupiedFte ?? 0}/${c.authorizedFte}` : '');

  return (
    <div className="page">
      <div className="page-header"><h1>Posiciones</h1><div className="row-actions"><button className="btn" title="Formulario de Definición y Solicitud de Posición Organizacional: no crea posiciones ni borradores" onClick={() => setFdspo({ movement: 'CREACION', fillable: true, positionId: null })}>Descargar formulario FDSPO</button>{canWrite && <button className="btn btn-primary" disabled={stack.length > 0} title={stack.length ? 'Termine primero la posición superior en curso' : undefined} onClick={startNew}>Nueva posición</button>}</div></div>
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
          <thead><tr><th>Código</th><th>Posición</th><th>Unidad</th><th>Posición superior</th><th>Cargo</th><th>Banda</th><th>Cupos ocupados/autorizados</th><th>Horas ocupadas/autorizadas</th><th>Estado de ocupación</th><th>Estado</th><th /></tr></thead>
          <tbody>{rows.map((p) => (
            <tr key={p.id}><td><button className="btn-link" onClick={async () => setDetail(await api.get<Pos>(`/positions/${p.id}`))}>{p.code}</button></td><td>{p.title}</td><td>{p.department ? `N${p.department.level} · ${p.department.name}` : '—'}</td><td>{parentPositionLabel(p as { parentPosition?: { code?: string | null; title?: string | null } | null })}</td><td>{p.cargo?.name ?? '—'}</td><td>{p.salaryBand?.code ?? '—'}</td>
              <td>{p.capacity?.occupiedSlots ?? 0}/{p.capacity?.authorizedSlots ?? 1}</td><td>{p.capacity?.occupiedHours ?? 0}/{p.capacity?.authorizedHours ?? '—'}{fte(p.capacity)}</td>
              <td>{p.capacity?.status}{p.capacity?.overAllocated ? ' ⚠ sobre la dotación' : ''}</td><td>{p.status === 'ACTIVE' ? 'Activa' : 'Inactiva'}{regPending.has(p.id) && <><br /><span className="status-badge warn" title="Sin documento de origen vinculado: regularice desde el detalle">Pendiente de regularización</span></>}</td><td style={{ whiteSpace: 'nowrap' }}>{canWrite && <button className="btn" disabled={stack.length > 0} title={stack.length ? 'Termine primero la posición superior en curso' : undefined} onClick={() => startEdit(p.id)}>Editar</button>}{canWrite && <> <button className="btn btn-danger" onClick={() => setOrgDel(p.id)}>Eliminar</button></>} <button className="btn" disabled={pdfBusy === p.id} onClick={() => pdf(p.id)}>{pdfBusy === p.id ? 'Generando…' : 'Generar PDF'}</button></td></tr>
          ))}</tbody>
        </table>
      </div>

      {form && (
        <div className="card" ref={formRef} style={{ scrollMarginTop: 72 }}>
          <h3>{editing ? 'Modificar posición' : 'Nueva posición'}{stack.length ? ' superior' : ''}</h3>
          {stack.length > 0 && <div className="alert alert-warning">Mantenedor de posiciones · posición superior de «{stack[stack.length - 1].origin}». Al guardar o cancelar vuelve al formulario de origen con sus datos sin guardar{stack[stack.length - 1].mode === 'new' ? '; la posición creada queda seleccionada como superior' : ''}.</div>}
          <h4>Identificación</h4>
          <div className="form-grid">
            <label>Código<input value={form.code} maxLength={50} onChange={set('code')} /></label>
            <label>Denominación<input value={form.title} maxLength={150} onChange={set('title')} /></label>
            <label style={{ gridColumn: '1 / -1' }}>Descripción
              <textarea aria-label="Descripción" rows={4} value={form.description} onChange={set('description')} style={{ width: '100%', resize: 'vertical', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }} />
              <small className="hint">Texto libre multilínea; se guarda completo, sin truncar ({form.description.length} caracteres).</small></label>
            {sel('departmentId', 'Unidad organizacional', unitOptions, (u) => `${'\u00a0\u00a0'.repeat(Math.max(0, (u.level ?? 1) - 1))}N${u.level} · ${u.code ?? ''} ${u.name}`)}
            {selPlus('cargoId', 'Cargo', 'cargo', pickCargo)}
            {catSel('positionTypeId')}
            <span>{catSel('occupationalFamilyId')}{form.cargoId && <small className="hint">{inherited('occupationalFamilyId') ? 'Heredada del cargo' : cargoOf(form.cargoId)?.occupationalFamilyId ? 'Excepción al cargo' : 'El cargo no define familia'}</small>}</span>
          </div>
          <h4>Dependencia y organización</h4>
          <div className="form-grid">
            <label>Posición superior
              <span style={{ display: 'flex', gap: 4, minWidth: 0, alignItems: 'center' }}>
                <select aria-label="Posición superior" style={{ flex: '1 1 0', minWidth: 0, width: 'auto' }} value={form.parentPositionId} onChange={set('parentPositionId')}><option value="">{ROOT_POSITION_LABEL}</option>
                  {parentOptions.map((o) => <option key={o.id} value={o.id}>{`${o.department ? `N${o.department.level} · ` : ''}${o.code ?? ''} ${o.title ?? ''}`}</option>)}</select>
                {canWrite && <button type="button" className="btn" style={btn} title="Crear una posición para seleccionarla como superior (se conserva este formulario)" onClick={() => void parentPlus('new')}>+ Nuevo</button>}
                <button type="button" className="btn" style={btn} disabled={!form.parentPositionId} title={canWrite ? 'Consultar o modificar la posición superior (se conserva este formulario)' : 'Consultar la posición superior'} onClick={() => void parentPlus('view')}>Ver</button>
              </span>
              <small className="hint">Cualquier nivel de la empresa, ocupada o vacante, activa y vigente en el período; no puede ser ella misma ni una posición que dependa de esta.</small></label>
            {selPlus('costCenterId', 'Centro de costo principal', 'costCenter')}
            <span>{catSel('responsibilityLevelId')}{form.cargoId && <small className="hint">{inherited('responsibilityLevelId') ? 'Heredado del cargo' : cargoOf(form.cargoId)?.responsibilityLevelId ? 'Excepción al cargo' : 'El cargo no define nivel'}</small>}</span>
            {catSel('gradeId')}{catSel('establishmentId')}{catSel('workplaceId')}{catSel('workdayModalityId')}
            {catSel('physicalLocationId')}
            {selPlus('salaryBandId', 'Banda salarial', 'band')}
            {deviations.length > 0 && (
              <label style={{ gridColumn: '1 / -1' }}>Justificación de la excepción al cargo{needsJustification ? ' *' : ''} <small className="hint">({deviations.join(' y ')} distinto de lo definido en el cargo{needsJustification ? '' : '; registrado antes de esta corrección: se exige solo si cambia el cargo, la familia o el nivel'}; queda en el historial de versiones)</small>
                <textarea aria-label="Justificación de la excepción" rows={2} maxLength={500} value={form.classificationOverrideReason} onChange={set('classificationOverrideReason')} style={{ width: '100%', resize: 'vertical' }} /></label>)}
          </div>
          <div className="card" style={{ marginTop: 8 }}>
            <strong>Imputación a centros de costo</strong>{' '}
            {allocInfo.mode === 'none' && <span className="hint">Sin centro de costo principal.</span>}
            {allocInfo.mode === 'single' && <span>100 % al centro principal{(() => { const c = ccList.find((x) => x.id === form.costCenterId); return c ? ` (${c.code} ${c.name})` : ''; })()}.</span>}
            {allocInfo.mode === 'single' && <> <button type="button" className="btn" onClick={() => setAlloc([{ costCenterId: form.costCenterId, percentage: '100' }, { costCenterId: '', percentage: '' }])}>Distribuir entre varios centros</button></>}
            {allocInfo.mode === 'split' && (<>
              <table className="table"><thead><tr><th>Centro de costo</th><th>%</th><th /></tr></thead>
                <tbody>{alloc.map((a, i) => (
                  <tr key={i}><td><select aria-label={`Centro de costo ${i + 1}`} value={a.costCenterId} onChange={(e) => setAlloc(alloc.map((x, j) => (j === i ? { ...x, costCenterId: e.target.value } : x)))}><option value="">—</option>{ccList.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}{c.id === form.costCenterId ? ' (principal)' : ''}</option>)}</select></td>
                    <td><input aria-label={`Porcentaje ${i + 1}`} style={{ width: 90 }} type="number" min={0.01} max={100} step={0.01} value={a.percentage} onChange={(e) => setAlloc(alloc.map((x, j) => (j === i ? { ...x, percentage: e.target.value } : x)))} /></td>
                    <td><button type="button" className="btn" onClick={() => setAlloc(alloc.filter((_, j) => j !== i))}>Quitar</button></td></tr>))}</tbody></table>
              <button type="button" className="btn" onClick={() => setAlloc([...alloc, { costCenterId: '', percentage: allocInfo.pending > 0 ? String(allocInfo.pending) : '' }])}>+ Agregar centro</button>{' '}
              <small>Suma {allocInfo.total} %{allocInfo.pending > 0 ? ` · pendiente ${allocInfo.pending} %` : ''}</small>
              {allocInfo.errors.length > 0 ? <p className="error" role="alert">{allocInfo.errors.join(' · ')}</p> : <p className="success">Distribución completa (100 %).</p>}
            </>)}
          </div>
          <h4>Dotación y presupuesto</h4>
          <div className="form-grid">
            <label>Modalidad de ocupación<select value={form.occupancyMode} onChange={set('occupancyMode')}><option value="INDIVIDUAL">Individual (1 cupo)</option><option value="MULTIPLE">Múltiples cupos</option><option value="COMPARTIDA">Compartida (horas)</option></select></label>
            <label>Cupos autorizados<input type="number" min={1} value={form.authorizedSlots} onChange={set('authorizedSlots')} /></label>
            <label>Jornada semanal autorizada (total)<input type="number" min={0} value={form.authorizedWeeklyHours} onChange={set('authorizedWeeklyHours')} /></label>
            <label>Jornada completa de referencia<input type="number" min={0} max={45} value={form.referenceWeeklyHours} onChange={set('referenceWeeklyHours')} /></label>
            <label>FTE autorizado (calculado)<input readOnly value={form.authorizedWeeklyHours && form.referenceWeeklyHours ? (Number(form.authorizedWeeklyHours) / Number(form.referenceWeeklyHours)).toFixed(3) : ''} /></label>
            <label>Presupuesto asociado<input type="number" min={0} value={form.budgetAmount} onChange={set('budgetAmount')} /></label>
            <label>Período del presupuesto<select value={form.budgetPeriodicity} onChange={set('budgetPeriodicity')}><option value="">No informado</option><option value="ANUAL">Anual</option><option value="MENSUAL">Mensual</option></select></label>
            {CATALOGS.slice(7, 9).map(([k, t, l]) => <span key={k}>{sel(k, l, opts[t])}</span>)}
          </div>
          <h4>Requisitos profesionales de la posición</h4>
          <p className="hint">Lo que exige el puesto (profesiones, especialidades y habilitaciones); no es la profesión registrada del colaborador.</p>
          <div className="form-grid">
            {reqPicker('profession', 'Profesión')}
            {reqPicker('specialty', 'Especialidad')}
            <p className="hint" style={{ gridColumn: '1 / -1', margin: 0 }}>Especialidades disponibles: las asociadas a las profesiones exigidas{reqProfessions.length ? '' : ' (agregue primero una profesión)'} y las transversales. La asociación profesión–especialidad describe el catálogo: no acredita profesionalmente al colaborador.</p>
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
            {profile?.schema.fields.map((fl) => fl.type === 'multiselect' ? (
              <CheckList key={fl.key} legend={`${fl.label}${fl.required ? ' *' : ''}`} options={fl.options!.map((o) => ({ value: o, label: o }))} selected={(sector[fl.key] as string[]) ?? []} onChange={(v) => setSector({ ...sector, [fl.key]: v })} />
            ) : (
              <label key={fl.key}>{fl.label}{fl.required ? ' *' : ''}
                {fl.type === 'select' ? <select value={String(sector[fl.key] ?? '')} onChange={(e) => setSector({ ...sector, [fl.key]: e.target.value })}><option value="">—</option>{fl.options!.map((o) => <option key={o}>{o}</option>)}</select>
                    : fl.type === 'catalog' ? <select value={String(sector[fl.key] ?? '')} onChange={(e) => setSector({ ...sector, [fl.key]: e.target.value })}><option value="">—</option>{(opts[fl.catalogType ?? ''] ?? []).map((o) => <option key={o.id} value={o.id}>{o.code} {o.name}</option>)}</select>
                      : <input type={fl.type === 'number' ? 'number' : 'text'} value={String(sector[fl.key] ?? '')} onChange={(e) => setSector({ ...sector, [fl.key]: e.target.value })} />}
              </label>))}
            <CheckList legend="Regímenes laborales permitidos" selected={regimes} onChange={setRegimes} onToggle={(v) => toggleRegime(regimes, v, regimesInUse)}
              options={regimeChoices((opts.regimes ?? []) as RegimeOpt[], regimes, regimesInUse, today()).map((r) => ({ value: r.id, label: r.name ?? r.code ?? r.id, note: r.isActive === false ? 'inactivo' : undefined }))}
              locked={regimesInUse} lockedNote="en uso por contratos vigentes" emptyText="Sin restricción: se admite cualquier régimen laboral"
              hint="Marque uno o varios regímenes. Sin ninguno marcado, la posición admite cualquier régimen. El régimen de los contratos vigentes no puede excluirse." />
          </div>
          <h4>Control administrativo</h4>
          <div className="form-grid">
            <label>Vigencia desde<input type="date" value={form.effectiveFrom} onChange={set('effectiveFrom')} /></label>
            <label>Vigencia hasta<input type="date" value={form.effectiveTo} onChange={set('effectiveTo')} /></label>
            <label>Estado<select value={form.status} onChange={set('status')}><option value="ACTIVE">Activa</option><option value="INACTIVE">Inactiva</option></select></label>
            <label>Motivo de la modificación<input value={form.reason} maxLength={500} onChange={set('reason')} /></label>
          </div>
          <OriginDocumentSection legalEntityId={f.legalEntityId} positionId={editing}
            movement={!editing ? 'CREACION' : form.status === 'INACTIVE' && rows.find((r) => r.id === editing)?.status === 'ACTIVE' ? 'SUPRESION' : 'MODIFICACION'}
            value={form.originDocumentId} onChange={(id) => setForm((x) => (x ? { ...x, originDocumentId: id } : x))} effectiveHint={editing ? undefined : form.effectiveFrom}
            referenceVersion={editing ? (rows.find((r) => r.id === editing)?.versions?.[0]?.version ?? null) : null} />
          {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`} style={{ margin: '0.5rem 0' }}>{msg.text}</div>}
          <button className="btn btn-primary" onClick={save}>Guardar</button> <button className="btn" onClick={cancel}>{stack.length ? 'Cancelar y volver al formulario de origen' : 'Cancelar'}</button>
        </div>
      )}
      {parentNew && form && (
        <Modal title="Nueva posición superior" subtitle={`Para «${`${form.code} ${form.title}`.trim() || 'la posición en edición'}» · mantenedor de Posiciones`} onClose={() => setParentNew(null)}>
          <form className="form-grid" onSubmit={(e) => { e.preventDefault(); void saveParentNew(); }}>
            <label>Código *<input required maxLength={50} value={parentNew.code} onChange={(e) => setParentNew({ ...parentNew, code: e.target.value })} /></label>
            <label>Denominación *<input required maxLength={150} value={parentNew.title} onChange={(e) => setParentNew({ ...parentNew, title: e.target.value })} /></label>
            <label>Unidad organizacional *<select required value={parentNew.departmentId} onChange={(e) => setParentNew({ ...parentNew, departmentId: e.target.value })}><option value="">—</option>
              {unitOptions.map((u) => <option key={u.id} value={u.id}>{`${'\u00a0\u00a0'.repeat(Math.max(0, (u.level ?? 1) - 1))}N${u.level} · ${u.code ?? ''} ${u.name}`}</option>)}</select></label>
            <label>Cargo *<select required value={parentNew.cargoId} onChange={(e) => setParentNew({ ...parentNew, cargoId: e.target.value })}><option value="">—</option>
              {ofEntity(opts.cargos, '__none').map((o) => <option key={o.id} value={o.id}>{`${o.code ?? ''} ${o.name ?? ''}`}</option>)}</select></label>
            <label>Vigencia desde *<input type="date" required value={parentNew.effectiveFrom} onChange={(e) => setParentNew({ ...parentNew, effectiveFrom: e.target.value })} /></label>
            <label>Vigencia hasta<input type="date" value={parentNew.effectiveTo} onChange={(e) => setParentNew({ ...parentNew, effectiveTo: e.target.value })} /></label>
            <label style={{ gridColumn: '1 / -1' }}>Su posición superior<select value={parentNew.parentPositionId} onChange={(e) => setParentNew({ ...parentNew, parentPositionId: e.target.value })}><option value="">{ROOT_POSITION_LABEL}</option>
              {parentNewOptions.map((o) => <option key={o.id} value={o.id}>{`${o.department ? `N${o.department.level} · ` : ''}${o.code ?? ''} ${o.title ?? ''}`}</option>)}</select></label>
            <p className="hint" style={{ gridColumn: '1 / -1', margin: 0 }}>Se crea activa en la misma empresa, con la familia ocupacional y el nivel de responsabilidad de su cargo, y queda seleccionada como posición superior. Los demás datos se completan después con «Ver». El formulario de origen no se modifica.</p>
            <div style={{ gridColumn: '1 / -1' }}><OriginDocumentSection legalEntityId={f.legalEntityId} positionId={null} movement="CREACION" value={parentOrigin} onChange={(id) => setParentOrigin(id)} effectiveHint={parentNew.effectiveFrom} /></div>
            {parentNew.error && <div className="alert alert-error" style={{ gridColumn: '1 / -1' }}>{parentNew.error}</div>}
            <div className="form-actions row-actions" style={{ gridColumn: '1 / -1' }}>
              <button type="submit" className="btn btn-primary" disabled={parentNew.saving}>{parentNew.saving ? 'Guardando…' : 'Guardar y seleccionar'}</button>
              <button type="button" className="btn" onClick={() => setParentNew(null)}>Cancelar</button>
            </div>
          </form>
        </Modal>
      )}
      {fdspo && (
        <Modal title="Descargar formulario FDSPO" subtitle="FDSPO · documento de origen para la autoridad competente (no es la ficha oficial GPR)" onClose={() => setFdspo(null)}>
          <div className="form-grid">
            <label>Tipo de movimiento<select value={fdspo.movement} onChange={(e) => setFdspo({ ...fdspo, movement: e.target.value as FdspoMovement })}>
              <option value="CREACION">Creación (formulario en blanco)</option>{fdspo.positionId && <><option value="MODIFICACION">Modificación (precargado con la versión actual)</option><option value="SUPRESION">Supresión</option></>}</select></label>
            <label>Formato<select value={fdspo.fillable ? 'R' : 'I'} onChange={(e) => setFdspo({ ...fdspo, fillable: e.target.value === 'R' })}><option value="R">PDF rellenable digitalmente</option><option value="I">PDF imprimible para completar a mano</option></select></label>
            <p className="hint" style={{ gridColumn: '1 / -1', margin: 0 }}>Generar el formulario no crea posiciones, no modifica registros ni genera versiones. Una vez completado y firmado por la autoridad competente, se incorpora como documento de origen al registrar.</p>
            <div className="row-actions" style={{ gridColumn: '1 / -1' }}><button className="btn btn-primary" onClick={() => void downloadFdspo()}>Descargar</button><button className="btn" onClick={() => setFdspo(null)}>Cancelar</button></div>
          </div>
        </Modal>
      )}
      {quick && <QuickCreateModal kind={quick.kind} defaults={Object.fromEntries(Object.entries(quick.defaults ?? {}).filter(([k]) => k !== '__target'))} onCreated={created} onClose={() => setQuick(null)} />}
      {view && <RecordDetailModal kind={view.kind} row={view.row} onClose={() => setView(null)} />}

      {detail && (
        <div className="card">
          <h3>{detail.code} · {detail.title} <button className="btn" disabled={pdfBusy === detail.id} onClick={() => pdf(detail.id)}>{pdfBusy === detail.id ? 'Generando…' : 'Generar PDF'}</button> <button className="btn" onClick={() => setFdspo({ movement: 'MODIFICACION', fillable: true, positionId: detail.id })}>Formulario de definición (modificación / supresión)</button> <button className="btn" onClick={() => setDetail(null)}>Cerrar</button></h3>
          <PositionApprovalPanel key={detail.id} position={detail as unknown as PositionDetail} />
          {(() => { const d = detail as Record<string, any>; return (
            <dl className="compact">
              <div><dt>Unidad organizacional</dt><dd>{d.department ? `N${d.department.level} · ${d.department.code ?? ''} ${d.department.name}` : '—'}</dd></div>
              <div><dt>Cargo</dt><dd>{d.cargo ? `${d.cargo.code} ${d.cargo.name}` : '—'}</dd></div>
              <div><dt>Familia ocupacional · nivel</dt><dd>{[d.occupationalFamily?.name, d.responsibilityLevel?.name].filter(Boolean).join(' · ') || '—'}{d.classificationOverrideReason ? ` (excepción al cargo: ${d.classificationOverrideReason})` : ''}</dd></div>
              <div><dt>Posición superior</dt><dd>{parentPositionLabel(d)}</dd></div>
              <div><dt>Ubicación física</dt><dd>{d.physicalLocation ? `${d.physicalLocation.code} ${d.physicalLocation.name}${d.physicalLocation.attributes?.direccion ? ` · ${d.physicalLocation.attributes.direccion}` : ''}` : '—'}</dd></div>
              <div><dt>Centros de costo</dt><dd>{(d.costCenterAllocations ?? []).length ? d.costCenterAllocations.map((a: any) => `${a.costCenter.code} ${Number(a.percentage)} %`).join(' · ') : d.costCenter ? `${d.costCenter.code} 100 %` : '—'}</dd></div>
              <div style={{ gridColumn: '1 / -1' }}><dt>Descripción</dt><dd style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{d.description || '—'}</dd></div>
            </dl>); })()}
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
