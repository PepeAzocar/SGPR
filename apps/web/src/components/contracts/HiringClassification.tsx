import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../auth/AuthContext';
import { api, ApiError, isRouteMissing } from '../../api/client';
import { PersonField } from '../PersonSearch';
import { AGREEMENT_VALIDITY, fmtDay } from '../../lib/effectiveRecords';

/**
 * MREG — Asistente único de contratación multirrégimen (5 pasos):
 * 1 Clasificación (empleador, régimen y modalidad permitida) · 2 Identificación · 3 Datos del régimen ·
 * 4 Revisión (errores, advertencias, requisitos y documentación) · 5 Formalización.
 * Código del Trabajo continúa en el formulario vigente; los regímenes PREPARADOS capturan y revisan sus
 * datos como registro incompleto y mantienen bloqueada la formalización (también en la API).
 */
export type LegalSource = { code: string; norm: string; article: string; url: string | null; textVersion: string | null; validationStatus: string; summary: string };
export type RegimeField = {
  id: string; groupCode: string; groupLabel: string; fieldCode: string; label: string;
  origin: 'COMUN' | 'ESPECIFICO'; requirement: 'OBLIGATORIO' | 'CONDICIONAL' | 'OPCIONAL' | 'POR_DEFINIR';
  storage: string | null; optionsSource: string | null; note: string | null; source?: LegalSource | null;
};
export type RegimeModality = {
  id: string; contractTypeId: string; contractType: { id: string; code: string; name: string; isActive: boolean }; employerNatures: string[];
  requiresEndDate: boolean; requiresReplacement: boolean; causeOptions: string[]; durationNote: string | null; staffingShareMaxPct: number | null;
  validationStatus: string; source: LegalSource | null;
};
export type RegimeRule = { id: string; code: string; kind: string; valueMin: number | null; valueMax: number | null; categories: string[]; employerNatures: string[]; description: string; validFrom: string | null; validTo: string | null; validationStatus: string; source: LegalSource };
export type RegimeRequirement = { id: string; code: string; label: string; kind: string; modalityCode: string | null; employerNatures: string[]; source: LegalSource };
export type RegimeProfile = {
  id: string; code: string; name: string; description: string; hiringStatus: 'OPERATIVO' | 'PREPARADO' | 'INACTIVO';
  blockedMessage: string | null; formalizationEnabled: boolean; payrollCalculation: boolean; activeMatrices: number;
  laborRegime: { id: string; code: string; name: string; mainNorm: string | null; engineRegime: string | null; contracts: number };
  staffCategories: { id: string; code: string; name: string; isActive: boolean }[];
  contractTypes: { id: string; code: string; name: string; isActive: boolean; requiresEndDate: boolean }[];
  fields: RegimeField[];
  instruments: { id: string; code: string; name: string; status: 'HABILITADO' | 'POR_DEFINIR'; documentType?: string | null; signatureMode?: string; employerNatures?: string[]; source?: LegalSource | null }[];
  modalities?: RegimeModality[]; rules?: RegimeRule[]; requirements?: RegimeRequirement[]; employerNatures?: string[]; source?: LegalSource | null;
};
export type RegimeEmployer = { id: string; code: string; name: string; status: string; employerNature?: string | null; configured: boolean; laborRegimeIds: string[] };
type PersonContract = { id: string; contractNumber: string; startDate: string; endDate: string | null; validity: string; legalEntity: { name: string }; laborRegime: { id: string; name: string }; staffCategory: { id: string; name: string } };
type Check = { formalizable: boolean; preparatory: boolean; blockers: string[]; blockedMessage: string | null; person: null | { id: string; firstName: string; lastName: string; documentNumber: string; contracts: PersonContract[] } };
export type HiringData = Record<string, string | number | Record<string, boolean> | undefined> & { requirementChecks?: Record<string, boolean> };
type Review = {
  regimeStatus: 'OPERATIVA' | 'EN_PREPARACION'; recordStatus: 'REGISTRO_COMPLETO' | 'REGISTRO_INCOMPLETO'; errors: string[]; warnings: string[]; missingFields: string[];
  pendingRequirements: { code: string; label: string; kind: string; source: string }[]; pendingConfiguration: string[]; formalizable: boolean; blockedMessage: string | null;
  findings?: { level: string; text: string; blocking: boolean }[];
};
type ReviewResponse = { review: Review | null; instruments: { code: string; name: string; status: string; documentType: string | null; signatureMode: string; source: string | null }[]; employerNature: string | null };
export type DraftSeed = { id: string; legalEntityId: string; laborRegimeId: string; employeeId: string; contractTypeId: string | null; data: HiringData };

export const REQUIREMENT_LABEL: Record<RegimeField['requirement'], string> = {
  OBLIGATORIO: 'Obligatorio', CONDICIONAL: 'Condicional', OPCIONAL: 'Opcional', POR_DEFINIR: 'Por definir (configuración normativa pendiente)',
};
export const STATUS_LABEL: Record<RegimeProfile['hiringStatus'], string> = {
  OPERATIVO: 'Contratación operativa', PREPARADO: 'Contratación en preparación — formalización bloqueada', INACTIVO: 'Inactivo',
};
export const NATURE_LABEL: Record<string, string> = {
  SERVICIO_PUBLICO: 'Servicio público', MUNICIPALIDAD: 'Municipalidad', CORPORACION_MUNICIPAL: 'Corporación municipal', SLEP: 'Servicio Local de Educación Pública',
  PARTICULAR_SUBVENCIONADO: 'Particular subvencionado', ADMINISTRACION_DELEGADA: 'Administración delegada (DL 3.166)', PRIVADO: 'Privado', OTRO: 'Otro',
};
const FINDING_GROUPS: Array<[string, string]> = [
  ['REGLA_VERIFICADA', 'Reglas verificadas incumplidas'], ['REQUISITO_OBLIGATORIO', 'Requisitos obligatorios pendientes'],
  ['REQUISITO_CONDICIONAL', 'Requisitos condicionales pendientes (según modalidad o empleador)'], ['REGLA_PENDIENTE_VALIDACION', 'Reglas pendientes de validación jurídica'], ['ADVERTENCIA', 'Advertencias informativas'],
];
const KIND_LABEL: Record<string, string> = { DOCUMENTO: 'documento', DECLARACION: 'declaración', VERIFICACION: 'verificación', PROCEDIMIENTO: 'procedimiento' };
export const sourceLabel = (s?: LegalSource | null) => (s ? `${s.norm}, ${s.article}` : null);
const natureList = (n?: string[]) => (n && n.length ? n.map((x) => NATURE_LABEL[x] ?? x).join(', ') : 'cualquier empleador');
const applies = (natures: string[] | undefined, nature: string | null | undefined) => !natures?.length || (!!nature && natures.includes(nature));
const CAUSE_LABEL: Record<string, string> = {
  TRANSITORIA: 'Labor transitoria', EXPERIMENTAL: 'Labor experimental', OPTATIVA: 'Labor optativa', ESPECIAL: 'Labor especial', REEMPLAZO_TITULAR: 'Reemplazo de titular',
  IMPEDIMENTO: 'Impedimento', ENFERMEDAD: 'Enfermedad', AUSENCIA_AUTORIZADA: 'Ausencia autorizada',
};

/** Agrupa los campos de un régimen por grupo funcional (orden configurado). */
export function groupFields(fields: RegimeField[]) {
  const groups: { code: string; label: string; fields: RegimeField[] }[] = [];
  for (const f of fields) {
    let g = groups.find((x) => x.code === f.groupCode);
    if (!g) groups.push((g = { code: f.groupCode, label: f.groupLabel, fields: [] }));
    g.fields.push(f);
  }
  return groups;
}

/** Opciones disponibles hoy para un campo, desde los catálogos existentes (solo lectura). */
function optionsOf(f: RegimeField, p: RegimeProfile, regimes: RegimeProfile[], apsCategories: { code: string; name: string }[]) {
  const src = f.optionsSource ?? '';
  if (src === 'StaffCategory') return p.staffCategories.filter((c) => c.isActive).map((c) => c.name);
  if (src === 'ContractType') return (p.modalities?.length ? p.modalities.map((m) => m.contractType.name) : p.contractTypes.filter((c) => c.isActive).map((c) => c.name));
  if (src === 'ApsEmployeeCategory') return apsCategories.map((c) => `${c.code} — ${c.name}`);
  if (src === 'Modality:causeOptions') return [...new Set((p.modalities ?? []).flatMap((m) => m.causeOptions))].map((c) => CAUSE_LABEL[c] ?? c);
  if (src.startsWith('LaborRegime:')) {
    const codes = src.slice('LaborRegime:'.length).split(',');
    return codes.map((c) => regimes.find((r) => r.laborRegime.code === c)?.laborRegime.name ?? c);
  }
  return null;
}

type Option = { id: string; label: string };

/** Permisos del módulo Honorarios (los mismos que exige su API; los de Contratos no habilitan Honorarios). */
const HON_VIEW = ['honorarios.view', 'honorarios.contract.manage', 'honorarios.contract.activate', 'honorarios.document.register', 'honorarios.sii.validate', 'honorarios.reception', 'honorarios.enable', 'honorarios.tax.review', 'honorarios.extra.request', 'honorarios.extra.review', 'honorarios.extra.approve', 'honorarios.config'];
const AE_CODES = ['AE', 'AEP'];

export function HiringClassification({ onContinue, onCancel, onUnavailable, onSaved, initialEmployeeId = '', initialLegalEntityId = '', initialKind, draft }: {
  onContinue: (c: { legalEntityId: string; laborRegimeId: string; employeeId: string; contractTypeId?: string | null }) => void;
  onCancel: () => void;
  /** La API en ejecución no tiene la clasificación multirrégimen (versión anterior): se usa el formulario vigente. */
  onUnavailable: () => void;
  /** Registro incompleto guardado. */
  onSaved?: () => void;
  initialEmployeeId?: string;
  initialLegalEntityId?: string;
  /** Regreso desde Honorarios: reabre la tarjeta de prestación de servicios. */
  initialKind?: 'HONORARIOS';
  draft?: DraftSeed | null;
}) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const perms = user?.permissions ?? [];
  const isAdmin = user?.role === 'ADMIN';
  const canHonView = isAdmin || perms.some((p) => HON_VIEW.includes(p));
  const canHonManage = isAdmin || perms.includes('honorarios.contract.manage');
  // HONORARIOS: prestación de servicios (no es un régimen laboral); se formaliza en su módulo.
  const [kind, setKind] = useState<'REGIME' | 'HONORARIOS'>(initialKind === 'HONORARIOS' ? 'HONORARIOS' : 'REGIME');
  const [personType, setPersonType] = useState<'NATURAL' | 'JURIDICA'>('NATURAL');
  const [providerRut, setProviderRut] = useState('');
  const [relations, setRelations] = useState<{ found: boolean; situation?: string; honorariosContracts?: unknown[]; laborContracts?: unknown[] } | null>(null);
  const [aeOpen, setAeOpen] = useState(false);
  const [step, setStep] = useState(draft ? 3 : 1);
  const [profiles, setProfiles] = useState<RegimeProfile[]>([]);
  const [employers, setEmployers] = useState<RegimeEmployer[]>([]);
  const [apsCategories, setApsCategories] = useState<{ id: string; code: string; name: string }[]>([]);
  const [catalogs, setCatalogs] = useState<{ positions: Option[]; costCenters: Option[]; facilities: Option[] }>({ positions: [], costCenters: [], facilities: [] });
  const [replaceable, setReplaceable] = useState<Option[]>([]);
  const [legalEntityId, setLegalEntityId] = useState(draft?.legalEntityId ?? initialLegalEntityId);
  const [profileId, setProfileId] = useState('');
  const [contractTypeId, setContractTypeId] = useState(draft?.contractTypeId ?? '');
  const [employeeId, setEmployeeId] = useState(draft?.employeeId ?? initialEmployeeId);
  const [data, setData] = useState<HiringData>(draft?.data ?? {});
  const [draftId, setDraftId] = useState<string | null>(draft?.id ?? null);
  const [check, setCheck] = useState<Check | null>(null);
  const [review, setReview] = useState<ReviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api.get<RegimeProfile[]>('/contract-regimes'), api.get<RegimeEmployer[]>('/contract-regimes/employers')])
      .then(([p, e]) => {
        const active = p.filter((x) => x.hiringStatus !== 'INACTIVO');
        setProfiles(active); setEmployers(e);
        if (!draft && !initialLegalEntityId && e.length === 1) setLegalEntityId(e[0].id);
        if (draft) setProfileId(active.find((x) => x.laborRegime.id === draft.laborRegimeId)?.id ?? '');
      })
      .catch((err) => { if (isRouteMissing(err)) onUnavailable(); else setError(err instanceof ApiError ? err.message : 'No se pudo cargar la configuración de regímenes'); });
    api.get<{ id: string; code: string; name: string }[]>('/aps-employee-categories').then(setApsCategories).catch(() => setApsCategories([]));
    Promise.all([
      api.get<{ id: string; title: string; code?: string | null; status?: string }[]>('/positions').catch(() => []),
      api.get<{ id: string; code: string; name: string; status: string }[]>('/cost-centers').catch(() => []),
      api.get<{ id: string; name: string }[]>('/aps-health-facilities').catch(() => []),
    ]).then(([pos, cc, fac]) => setCatalogs({
      positions: pos.filter((x) => !x.status || x.status === 'ACTIVE').map((x) => ({ id: x.id, label: x.code ? `${x.code} — ${x.title}` : x.title })),
      costCenters: cc.filter((x) => x.status === 'ACTIVE').map((x) => ({ id: x.id, label: `${x.code} — ${x.name}` })),
      facilities: fac.map((x) => ({ id: x.id, label: x.name })),
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const profile = profiles.find((p) => p.id === profileId) ?? null;
  const employer = employers.find((e) => e.id === legalEntityId) ?? null;
  const nature = employer?.employerNature ?? null;
  const allowed = (p: RegimeProfile) => (!employer?.configured || employer.laborRegimeIds.includes(p.laborRegime.id)) && (!nature || applies(p.employerNatures, nature));
  const modalities = (profile?.modalities ?? []).filter((m) => applies(m.employerNatures, nature));
  const modality = modalities.find((m) => m.contractTypeId === contractTypeId) ?? null;
  const groups = useMemo(() => (profile ? groupFields(profile.fields) : []), [profile]);
  const set = (k: string, v: string | number | undefined) => setData((d) => ({ ...d, [k]: v === '' ? undefined : v }));

  useEffect(() => {
    if (!modality?.requiresReplacement || !legalEntityId || !profile) { setReplaceable([]); return; }
    api.get<{ id: string; contractNumber: string; legalEntityId: string; laborRegimeId: string; employee?: { firstName: string; lastName: string } }[]>('/contracts')
      .then((list) => setReplaceable(list.filter((c) => c.legalEntityId === legalEntityId && c.laborRegimeId === profile.laborRegime.id)
        .map((c) => ({ id: c.id, label: `N° ${c.contractNumber} · ${c.employee ? `${c.employee.firstName} ${c.employee.lastName}` : ''}` }))))
      .catch(() => setReplaceable([]));
  }, [modality?.requiresReplacement, legalEntityId, profile]);

  async function verify(withPerson: boolean) {
    if (!profile || !legalEntityId) return null;
    setError(null);
    try {
      const r = await api.post<Check>('/contract-regimes/hiring-check', { legalEntityId, laborRegimeId: profile.laborRegime.id, ...(contractTypeId ? { contractTypeId } : {}), ...(withPerson && employeeId ? { employeeId } : {}) });
      setCheck(r);
      return r;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo verificar la clasificación');
      return null;
    }
  }

  async function runReview() {
    if (!profile) return null;
    setError(null);
    try {
      const r = await api.post<ReviewResponse>('/contract-regimes/review', { legalEntityId, laborRegimeId: profile.laborRegime.id, employeeId, contractTypeId: contractTypeId || null, data });
      setReview(r);
      return r;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo revisar el registro');
      return null;
    }
  }

  async function saveDraft() {
    if (!profile) return;
    setError(null); setNotice(null);
    try {
      if (draftId) await api.patch(`/contract-regimes/drafts/${draftId}`, { contractTypeId: contractTypeId || null, data });
      else {
        const d = await api.post<{ id: string }>('/contract-regimes/drafts', { legalEntityId, laborRegimeId: profile.laborRegime.id, employeeId, contractTypeId: contractTypeId || null, data });
        setDraftId(d.id);
      }
      setNotice('Registro incompleto guardado. No es un contrato: no se integra a Nómina ni genera documentos.');
      onSaved?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar el registro');
    }
  }

  async function next() {
    if (kind === 'HONORARIOS') {
      setError(null);
      if (step === 1) { setStep(2); return; }
      if (personType === 'JURIDICA') return;
      // Deriva al proceso de contratación del módulo Honorarios (mismas validaciones, aprobaciones y documentos).
      let rut = providerRut.trim();
      if (!rut && employeeId) rut = (await api.get<{ rut: string | null }[]>(`/people/brief?ids=${encodeURIComponent(employeeId)}&unassigned=true`).catch(() => []))[0]?.rut ?? '';
      if (!rut) { setError('Indique el RUN del prestador o seleccione una persona registrada'); return; }
      const q = new URLSearchParams({ nuevo: '1', rut, legalEntityId, origen: 'contratacion', ...(employeeId ? { employeeId } : {}) });
      navigate(`/honorarios?${q}`);
      return;
    }
    if (step === 1) {
      if (profile && !profile.formalizationEnabled && modalities.length && !contractTypeId) { setError('Seleccione la modalidad de vinculación'); return; }
      const r = await verify(false);
      if (r && !r.blockers.length) setStep(2);
    } else if (step === 2) {
      if (!employeeId) { setError('Seleccione el colaborador o incorpore la persona antes de continuar'); return; }
      const r = await verify(true);
      if (!r || r.blockers.length) return;
      if (r.formalizable && profile) { onContinue({ legalEntityId, laborRegimeId: profile.laborRegime.id, employeeId, contractTypeId: contractTypeId || null }); return; }
      setStep(3);
    } else if (step === 3) {
      if (await runReview()) setStep(4);
    } else if (step === 4) setStep(5);
  }

  const stepTitle = ['Clasificación', 'Identificación', 'Datos contractuales', 'Revisión', 'Formalización'];
  const rv = review?.review ?? null;

  return (
    <div className="card" data-testid="hiring-classification">
      <h3 className="person-section-title">{draftId ? 'Contratación — registro incompleto' : 'Nueva contratación'}</h3>
      <ol className="hiring-steps" aria-label="Pasos de la contratación">
        {stepTitle.map((t, i) => <li key={t} aria-current={step === i + 1 ? 'step' : undefined} style={{ fontWeight: step === i + 1 ? 700 : 400 }}>Paso {i + 1} — {t}</li>)}
      </ol>
      {kind === 'REGIME' && profile && step > 1 && (
        <p className="hint" data-testid="hiring-status">
          {employer?.name} · {profile.name}{modality ? ` · ${modality.contractType.name}` : ''} — <strong>{STATUS_LABEL[profile.hiringStatus]}</strong>
          {rv && <> · <strong>{rv.recordStatus === 'REGISTRO_COMPLETO' ? 'Registro completo' : 'Registro incompleto'}</strong></>}
          {rv && rv.pendingConfiguration.length > 0 && <> · Configuración normativa pendiente ({rv.pendingConfiguration.length})</>}
        </p>
      )}
      {error && <p className="error">{error}</p>}
      {notice && <p className="hint" role="status">{notice}</p>}

      {step === 1 && <>
        <label>
          Empleador
          <select value={legalEntityId} onChange={(e) => { setLegalEntityId(e.target.value); setCheck(null); setContractTypeId(''); }} required>
            <option value="">{employers.length ? 'Seleccionar...' : '-- Sin empresas asignadas a su cuenta --'}</option>
            {employers.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.code})</option>)}
          </select>
          <small className="hint">Solo las empresas asignadas a su cuenta. Naturaleza jurídica: <strong data-testid="employer-nature">{nature ? NATURE_LABEL[nature] ?? nature : 'no informada'}</strong>{!nature && <> (los regímenes estatutarios la requieren para determinar la normativa; regístrela en <Link to="/legal-entities">Entidades legales</Link>; el Código del Trabajo no la requiere)</>}.</small>
        </label>
        <fieldset style={{ border: 0, padding: 0 }}>
          <legend>Tipo de vinculación o contratación</legend>
          <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
            {profiles.filter((p) => !AE_CODES.includes(p.code)).map((p) => {
              const ok = allowed(p);
              const reason = employer?.configured && !employer.laborRegimeIds.includes(p.laborRegime.id) ? 'El empleador no tiene habilitado este régimen.' : !ok ? `Se aplica a: ${natureList(p.employerNatures)}.` : null;
              return (
                <label key={p.id} className="card" style={{ cursor: ok ? 'pointer' : 'not-allowed', opacity: ok ? 1 : 0.6, margin: 0, borderColor: kind === 'REGIME' && profileId === p.id ? 'var(--accent, #2563eb)' : undefined }}>
                  <span><input type="radio" name="regime" aria-label={p.name} value={p.id} checked={kind === 'REGIME' && profileId === p.id} disabled={!ok} onChange={() => { setKind('REGIME'); setProfileId(p.id); setContractTypeId(''); setCheck(null); }} /> <strong>{p.name}</strong></span>
                  <small style={{ display: 'block' }}>{p.description}</small>
                  <small style={{ display: 'block' }}>Estado: <strong>{STATUS_LABEL[p.hiringStatus]}</strong></small>
                  {reason && <small style={{ display: 'block' }}>{reason}</small>}
                </label>
              );
            })}
            {(() => {
              // Asistentes: una sola tarjeta; la ley la determina la naturaleza del empleador (SLEP → 21.109; otros → 19.464).
              const ae = profiles.filter((p) => AE_CODES.includes(p.code));
              if (!ae.length) return null;
              const fits = ae.filter((p) => allowed(p));
              const selected = kind === 'REGIME' && ae.some((p) => p.id === profileId);
              const pick = () => { setKind('REGIME'); setContractTypeId(''); setCheck(null); if (fits.length === 1) { setProfileId(fits[0].id); setAeOpen(false); } else { setProfileId(''); setAeOpen(true); } };
              return (
                <label className="card" style={{ cursor: fits.length ? 'pointer' : 'not-allowed', opacity: fits.length ? 1 : 0.6, margin: 0, borderColor: selected || aeOpen ? 'var(--accent, #2563eb)' : undefined }} data-testid="card-asistentes">
                  <span><input type="radio" name="regime" aria-label="Asistentes de la Educación — Normativa especial" checked={selected || (kind === 'REGIME' && aeOpen)} disabled={!fits.length} onChange={pick} /> <strong>Asistentes de la Educación — Normativa especial</strong></span>
                  <small style={{ display: 'block' }}>Ley 19.464 (municipal, corporaciones, particular subvencionado) o Ley 21.109 (Servicios Locales de Educación Pública), según el empleador. No pertenecen por ello al Estatuto Docente.</small>
                  {selected && <small style={{ display: 'block' }}>Normativa aplicable: <strong>{profiles.find((p) => p.id === profileId)?.name}</strong> · {STATUS_LABEL[profiles.find((p) => p.id === profileId)!.hiringStatus]}</small>}
                  {kind === 'REGIME' && aeOpen && fits.length > 1 && (
                    <span style={{ display: 'block' }}>
                      <small>Sin naturaleza jurídica del empleador no es posible determinarla; elija:</small>
                      {fits.map((p) => <label key={p.id} style={{ display: 'block' }}><input type="radio" name="ae-law" aria-label={p.name} checked={profileId === p.id} onChange={() => setProfileId(p.id)} /> {p.name}</label>)}
                    </span>
                  )}
                  {!fits.length && <small style={{ display: 'block' }}>No corresponde a este empleador ({nature ? NATURE_LABEL[nature] ?? nature : 'naturaleza no informada'}).</small>}
                </label>
              );
            })()}
            {canHonView && (
              <label className="card" data-testid="card-honorarios" style={{ gridColumn: '1 / -1', cursor: canHonManage ? 'pointer' : 'not-allowed', opacity: canHonManage ? 1 : 0.6, margin: 0, borderStyle: 'dashed', borderColor: kind === 'HONORARIOS' ? 'var(--accent, #2563eb)' : undefined }}>
                <span><input type="radio" name="regime" aria-label="Honorarios — Prestación de servicios" checked={kind === 'HONORARIOS'} disabled={!canHonManage} onChange={() => { setKind('HONORARIOS'); setProfileId(''); setContractTypeId(''); setCheck(null); }} /> <strong>Honorarios — Prestación de servicios</strong></span>
                <small style={{ display: 'block' }}>Vinculación civil de prestación de servicios, <strong>no es un régimen laboral</strong>: se contrata, aprueba, documenta y paga en el módulo Honorarios, fuera de la Nómina laboral. Una persona puede tenerla junto a un contrato de trabajo; ambas relaciones son independientes.</small>
                {!canHonManage && <small style={{ display: 'block' }}>Requiere el permiso de contratos de Honorarios.</small>}
              </label>
            )}
          </div>
        </fieldset>
        {kind === 'REGIME' && profile && modalities.length > 0 && (
          <label>
            Modalidad de vinculación permitida
            <select value={contractTypeId} onChange={(e) => { setContractTypeId(e.target.value); setCheck(null); }} aria-label="Modalidad de vinculación">
              <option value="">{profile.formalizationEnabled ? 'Elegir en el formulario' : 'Seleccionar...'}</option>
              {modalities.map((m) => <option key={m.id} value={m.contractTypeId}>{m.contractType.name}</option>)}
            </select>
            {modality && <small className="hint">{modality.durationNote} {sourceLabel(modality.source) && `(${sourceLabel(modality.source)})`}{modality.validationStatus !== 'VERIFICADO_TEXTO' && ' — pendiente de validación jurídica'}</small>}
          </label>
        )}
        {profile && !modalities.length && !profile.formalizationEnabled && <p className="legacy-debt">No hay modalidades configuradas para este régimen y la naturaleza del empleador ({nature ? NATURE_LABEL[nature] ?? nature : 'no informada'}).</p>}
        {check && check.blockers.length > 0 && <ul className="error" data-testid="classification-blockers">{check.blockers.map((b) => <li key={b}>{b}</li>)}</ul>}
      </>}

      {kind === 'HONORARIOS' && step === 2 && (
        <div data-testid="honorarios-identification">
          <p className="hint">Prestación de servicios para <strong>{employer?.name ?? '—'}</strong>. Al continuar se abre el proceso de contratación del módulo Honorarios con este empleador y el prestador.</p>
          <fieldset style={{ border: 0, padding: 0 }}>
            <legend>Tipo de prestador</legend>
            <label><input type="radio" name="ptype" aria-label="Persona natural" checked={personType === 'NATURAL'} onChange={() => setPersonType('NATURAL')} /> Persona natural (boleta de honorarios)</label>{' '}
            <label><input type="radio" name="ptype" aria-label="Persona jurídica" checked={personType === 'JURIDICA'} onChange={() => setPersonType('JURIDICA')} /> Persona jurídica (empresa)</label>
          </fieldset>
          {personType === 'JURIDICA' ? (
            <p className="legacy-debt" role="status" data-testid="juridica-pending">Una persona jurídica no emite boletas de honorarios personales: su contratación corresponde a un contrato de servicios con proveedores, que GPR aún no administra. No se registra en Honorarios.</p>
          ) : <>
            <label>Persona registrada (RUN o nombre)
              <PersonField value={employeeId} onChange={async (e) => {
                setEmployeeId(e.target.value); setProviderRut(''); setRelations(null);
                if (!e.target.value) return;
                const hit = (await api.get<{ rut: string | null }[]>(`/people/brief?ids=${encodeURIComponent(e.target.value)}&unassigned=true`).catch(() => []))[0];
                if (hit?.rut) { setProviderRut(hit.rut); api.get<typeof relations>(`/honorarios/persons?rut=${encodeURIComponent(hit.rut)}`).then(setRelations).catch(() => setRelations(null)); }
              }} label="Prestador (RUN o nombre)" includeUnassigned />
            </label>
            <label>RUN de un prestador externo sin ficha<input aria-label="RUN del prestador" value={employeeId ? '' : providerRut} disabled={!!employeeId} placeholder="12.345.678-9" onChange={(e) => { setProviderRut(e.target.value); setRelations(null); }} /></label>
            {relations?.found && <p className="hint" data-testid="provider-relations">{relations.situation} · {relations.honorariosContracts?.length ?? 0} contrato(s) de honorarios. La prestación de servicios no modifica su contrato laboral ni entra a la Nómina laboral.</p>}
          </>}
        </div>
      )}

      {kind === 'REGIME' && step === 2 && <>
        <label>Colaborador (RUN o nombre)
          <PersonField value={employeeId} onChange={(e) => { setEmployeeId(e.target.value); setCheck(null); }} required label="Colaborador (RUN o nombre)" includeUnassigned />
        </label>
        <small className="hint">Una persona tiene una sola identidad: si ya existe, búsquela; si no, <Link to="/employees">incorpórela en Colaboradores</Link> y vuelva a esta pantalla.</small>
        {check?.person && <PersonTrajectory contracts={check.person.contracts} />}
        {check && step === 2 && check.blockers.length > 0 && <ul className="error">{check.blockers.map((b) => <li key={b}>{b}</li>)}</ul>}
      </>}

      {step === 3 && profile && (
        <div data-testid="regime-data-form">
          <p className="legacy-debt" role="status" data-testid="regime-blocked">{profile.blockedMessage}</p>
          {groups.map((g) => {
            const inputs = g.fields.map((f) => ({ f, input: fieldInput(f, { profile, modality, data, set, apsCategories, catalogs, replaceable }) })).filter((x) => x.input || x.f.requirement === 'POR_DEFINIR');
            if (!inputs.length) return null;
            return (
              <fieldset key={g.code} style={{ marginBottom: 8 }}>
                <legend>{g.label}</legend>
                <div className="form-grid">
                  {inputs.map(({ f, input }) => (
                    <label key={f.id} data-field={f.fieldCode}>
                      {f.label} <small>({REQUIREMENT_LABEL[f.requirement]})</small>
                      {input ?? <span className="hint">Configuración normativa pendiente — no se captura todavía</span>}
                      {(f.note || f.source) && <small className="hint">{f.note}{f.source ? ` · ${sourceLabel(f.source)}` : ''}</small>}
                    </label>
                  ))}
                </div>
              </fieldset>
            );
          })}
        </div>
      )}

      {step === 4 && rv && (
        <div data-testid="regime-review">
          {rv.findings ? FINDING_GROUPS.map(([level, title]) => {
            const items = rv.findings!.filter((f) => f.level === level);
            if (!items.length) return null;
            return <div key={level} data-testid={`findings-${level}`}><h4>{title}</h4><ul className={items.some((f) => f.blocking) ? 'error' : undefined}>{items.map((f) => <li key={f.text}>{f.text}{f.blocking ? ' — impide formalizar' : ' — informativo'}</li>)}</ul></div>;
          }) : <>
            {rv.errors.length > 0 && <><h4>Errores</h4><ul className="error">{rv.errors.map((e) => <li key={e}>{e}</li>)}</ul></>}
            {rv.warnings.length > 0 && <><h4>Advertencias</h4><ul>{rv.warnings.map((w) => <li key={w}>{w}</li>)}</ul></>}
          </>}
          <p className="hint">Los hallazgos que impiden formalizar no impiden guardar el registro incompleto.</p>
          {(profile?.requirements ?? []).length > 0 && <>
            <h4>Requisitos de ingreso y documentación</h4>
            <ul style={{ listStyle: 'none', paddingLeft: 0 }}>
              {(profile?.requirements ?? []).filter((q) => (!q.modalityCode || q.modalityCode === modality?.contractType.code) && applies(q.employerNatures, nature)).map((q) => (
                <li key={q.code}><label><input type="checkbox" aria-label={q.label} checked={!!data.requirementChecks?.[q.code]} onChange={(e) => setData((d) => ({ ...d, requirementChecks: { ...(d.requirementChecks ?? {}), [q.code]: e.target.checked } }))} /> {q.label} <small>({KIND_LABEL[q.kind] ?? q.kind} · {sourceLabel(q.source)})</small></label></li>
              ))}
            </ul>
            <button type="button" onClick={runReview}>Volver a revisar</button>
          </>}
          {rv.pendingConfiguration.length > 0 && <><h4>Configuración normativa pendiente</h4><p className="hint">{rv.pendingConfiguration.join(' · ')}</p></>}
          {review && review.instruments.length > 0 && <>
            <h4>Instrumento de formalización</h4>
            <ul>{review.instruments.map((x) => <li key={x.code}>{x.name} — {x.status === 'HABILITADO' ? 'habilitado' : 'plantilla por definir'}{x.signatureMode === 'SEGUN_NORMATIVA' ? ' · formalización según la normativa (no por firma electrónica)' : ''}{x.source ? ` · ${x.source}` : ''}</li>)}</ul>
          </>}
          <p><strong>{rv.recordStatus === 'REGISTRO_COMPLETO' ? 'Registro completo' : 'Registro incompleto'}</strong> · Cálculo de nómina: {profile?.payrollCalculation ? 'habilitado' : 'no habilitado para este régimen (sin fórmulas del Código del Trabajo)'}</p>
        </div>
      )}

      {step === 5 && profile && (
        <div data-testid="regime-formalization">
          <p className="legacy-debt" role="status" data-testid="regime-blocked">{profile.blockedMessage}</p>
          <p>El registro puede guardarse como <strong>registro incompleto</strong> para continuar después. No crea un contrato, no se integra a Nómina ni emite documentos.</p>
        </div>
      )}

      <div className="form-actions row-actions">
        {step > 1 && <button type="button" onClick={() => setStep(step - 1)}>Anterior</button>}
        {step === 1 && <button type="button" disabled={!legalEntityId || (kind === 'REGIME' ? !profile : !canHonManage)} onClick={next}>Continuar</button>}
        {kind === 'HONORARIOS' && step === 2 && personType === 'NATURAL' && <button type="button" disabled={!employeeId && !providerRut.trim()} onClick={next}>Continuar en el módulo Honorarios</button>}
        {kind === 'REGIME' && step === 2 && <button type="button" disabled={!employeeId} onClick={next}>{profile?.formalizationEnabled ? 'Continuar al formulario contractual' : 'Continuar'}</button>}
        {step === 3 && <button type="button" onClick={next}>Revisar</button>}
        {step === 4 && <button type="button" onClick={next}>Continuar a formalización</button>}
        {step >= 3 && profile && !profile.formalizationEnabled && <button type="button" onClick={saveDraft}>{draftId ? 'Guardar cambios del registro' : 'Guardar registro incompleto'}</button>}
        {step === 5 && <button type="button" disabled title={profile?.blockedMessage ?? undefined}>Formalizar contrato (no disponible)</button>}
        <button type="button" onClick={onCancel}>Cerrar</button>
      </div>
    </div>
  );
}

/** Control de captura para un campo configurado (null: el campo no se captura en este paso). */
function fieldInput(f: RegimeField, ctx: {
  profile: RegimeProfile; modality: RegimeModality | null; data: HiringData; set: (k: string, v: string | number | undefined) => void;
  apsCategories: { id: string; code: string; name: string }[]; catalogs: { positions: Option[]; costCenters: Option[]; facilities: Option[] }; replaceable: Option[];
}) {
  const { data, set, modality } = ctx;
  const str = (k: string) => (data[k] as string | undefined) ?? '';
  const num = (k: string) => (data[k] === undefined ? '' : String(data[k]));
  const select = (k: string, opts: Option[], label: string) => (
    <select aria-label={label} value={str(k)} onChange={(e) => set(k, e.target.value)}>
      <option value="">Seleccionar...</option>
      {opts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
    </select>
  );
  const text = (k: string, label: string, long = false) => long
    ? <textarea aria-label={label} maxLength={500} value={str(k)} onChange={(e) => set(k, e.target.value)} />
    : <input aria-label={label} maxLength={500} value={str(k)} onChange={(e) => set(k, e.target.value)} />;
  const number = (k: string, label: string, step = 1) => <input aria-label={label} type="number" min={0} step={step} value={num(k)} onChange={(e) => set(k, e.target.value === '' ? undefined : Number(e.target.value))} />;
  const date = (k: string, label: string) => <input aria-label={label} type="date" value={str(k)} onChange={(e) => set(k, e.target.value)} />;
  switch (f.fieldCode) {
    case 'CATEGORIA': case 'FUNCION_DOCENTE': case 'CATEGORIA_FUNCIONAL':
      return f.fieldCode === 'CATEGORIA' && ctx.profile.fields.some((x) => x.fieldCode === 'FUNCION_DOCENTE' || x.fieldCode === 'CATEGORIA_FUNCIONAL') ? null
        : select('staffCategoryId', ctx.profile.staffCategories.filter((c) => c.isActive).map((c) => ({ id: c.id, label: c.name })), f.label);
    case 'CARGO_POSICION': return select('positionId', ctx.catalogs.positions, f.label);
    case 'CENTRO_COSTO': return select('costCenterId', ctx.catalogs.costCenters, f.label);
    case 'JORNADA': return number('weeklyHours', f.label, 0.5);
    case 'HORAS_AULA': return number('teachingHours', f.label, 0.25);
    case 'FECHA_INICIO': return date('startDate', f.label);
    case 'FECHA_TERMINO': return date('endDate', f.label);
    case 'REMUNERACION_BASE': return number('baseSalary', f.label);
    case 'CATEGORIA_FUNCIONARIA': return select('apsCategoryId', ctx.apsCategories.map((c) => ({ id: c.id, label: `${c.code} — ${c.name}` })), f.label);
    case 'NIVEL': return number('level', f.label);
    case 'ESTABLECIMIENTO_SALUD': return select('facilityId', ctx.catalogs.facilities, f.label);
    case 'CAUSAL_CONTRATA':
      return modality && modality.causeOptions.length && !modality.requiresReplacement ? select('cause', modality.causeOptions.map((c) => ({ id: c, label: CAUSE_LABEL[c] ?? c })), f.label) : null;
    case 'PERSONA_REEMPLAZADA':
      return modality?.requiresReplacement ? <>{select('replacedContractId', ctx.replaceable, f.label)}{text('replacedName', `${f.label} (nombre, si no está en GPR)`)}</> : null;
    case 'CAUSA_AUSENCIA':
      return modality?.requiresReplacement ? (modality.causeOptions.length ? select('absenceCause', modality.causeOptions.map((c) => ({ id: c, label: CAUSE_LABEL[c] ?? c })), f.label) : text('absenceCause', f.label)) : null;
    case 'DESCRIPCION_FUNCIONES': case 'DESCRIPCION_LABORES': return text('functionsDescription', f.label, true);
    case 'ESTABLECIMIENTOS': case 'ESTABLECIMIENTO_EDUCACIONAL': return text('establishment', f.label);
    case 'HORARIO_JORNADA': case 'LUGAR_HORARIO': return text('schedule', f.label);
    case 'NIVEL_MODALIDAD_ENSENANZA': return text('teachingLevel', f.label);
    default: return null;
  }
}

function PersonTrajectory({ contracts }: { contracts: PersonContract[] }) {
  if (!contracts.length) return <p><small>La persona no tiene contratos laborales en las empresas de su alcance.</small></p>;
  return (
    <div>
      <h4>Trayectoria contractual de la persona</h4>
      <table className="table">
        <thead><tr><th>N°</th><th>Empleador</th><th>Régimen</th><th>Estamento</th><th>Vigencia</th><th>Estado</th></tr></thead>
        <tbody>{contracts.map((c) => (
          <tr key={c.id}><td>{c.contractNumber}</td><td>{c.legalEntity.name}</td><td>{c.laborRegime.name}</td><td>{c.staffCategory.name}</td>
            <td>{fmtDay(c.startDate.slice(0, 10))} → {c.endDate ? fmtDay(c.endDate.slice(0, 10)) : 'sin término'}</td><td>{AGREEMENT_VALIDITY[c.validity]?.label ?? c.validity}</td></tr>
        ))}</tbody>
      </table>
      <small className="hint">Los contratos simultáneos solo se admiten en estamentos distintos; cada relación conserva su régimen e historial.</small>
    </div>
  );
}

export function RegimeStructure({ profile, groups, regimes, apsCategories }: { profile: RegimeProfile; groups: ReturnType<typeof groupFields>; regimes: RegimeProfile[]; apsCategories: { code: string; name: string }[] }) {
  return (
    <div data-testid="regime-structure">
      <h4>Estructura contractual — {profile.name}</h4>
      <p className="hint">Se aplica a: {natureList(profile.employerNatures)}{profile.source ? ` · ${sourceLabel(profile.source)}` : ''}</p>
      {(profile.modalities ?? []).length > 0 && <>
        <h5>Modalidades de vinculación</h5>
        <table className="table">
          <thead><tr><th>Modalidad</th><th>Empleador</th><th>Condiciones</th><th>Fuente</th><th>Validación</th></tr></thead>
          <tbody>{(profile.modalities ?? []).map((m) => (
            <tr key={m.id}><td>{m.contractType.name}</td><td>{natureList(m.employerNatures)}</td>
              <td>{m.durationNote}{m.requiresEndDate ? ' · exige término' : ''}{m.requiresReplacement ? ' · exige reemplazado y causa' : ''}{m.causeOptions.length ? ` · causales: ${m.causeOptions.map((c) => CAUSE_LABEL[c] ?? c).join(', ')}` : ''}{m.staffingShareMaxPct !== null ? ` · tope ${m.staffingShareMaxPct}% de la dotación` : ''}</td>
              <td>{sourceLabel(m.source) ?? '—'}</td><td>{m.validationStatus === 'VERIFICADO_TEXTO' ? 'Verificada en texto oficial' : 'Pendiente de validación'}</td></tr>
          ))}</tbody>
        </table>
      </>}
      {(profile.rules ?? []).length > 0 && <>
        <h5>Parámetros legales</h5>
        <table className="table">
          <thead><tr><th>Parámetro</th><th>Valor</th><th>Vigencia</th><th>Fuente</th><th>Validación</th></tr></thead>
          <tbody>{(profile.rules ?? []).map((r) => (
            <tr key={r.id}><td>{r.description}</td><td>{r.valueMin !== null ? `mín. ${r.valueMin} ` : ''}{r.valueMax !== null ? `máx. ${r.valueMax}` : ''}{r.categories.length ? ` (categorías ${r.categories.join(', ')})` : ''}</td>
              <td>{r.validFrom ? fmtDay(r.validFrom.slice(0, 10)) : '—'} → {r.validTo ? fmtDay(r.validTo.slice(0, 10)) : 'sin término'}</td><td>{sourceLabel(r.source)}</td><td>{r.validationStatus === 'VERIFICADO_TEXTO' ? 'Verificada' : 'Pendiente de validación'}</td></tr>
          ))}</tbody>
        </table>
      </>}
      {groups.map((g) => (
        <fieldset key={g.code} style={{ marginBottom: 8 }}>
          <legend>{g.label}</legend>
          <table className="table">
            <thead><tr><th>Campo</th><th>Tipo</th><th>Exigencia</th><th>Opciones disponibles hoy</th><th>Fuente</th></tr></thead>
            <tbody>{g.fields.map((f) => {
              const opts = optionsOf(f, profile, regimes, apsCategories);
              return (
                <tr key={f.id} data-field={f.fieldCode}>
                  <td>{f.label}{f.note && <small style={{ display: 'block' }}>{f.note}</small>}</td>
                  <td>{f.origin === 'COMUN' ? 'Común' : 'Específico'}</td>
                  <td>{REQUIREMENT_LABEL[f.requirement]}</td>
                  <td>{opts ? (opts.length ? opts.join(' · ') : 'Sin opciones configuradas') : '—'}</td>
                  <td>{sourceLabel(f.source) ?? '—'}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </fieldset>
      ))}
      {(profile.requirements ?? []).length > 0 && <>
        <h5>Requisitos de ingreso y documentación</h5>
        <ul>{(profile.requirements ?? []).map((q) => <li key={q.id}>{q.label}{q.modalityCode ? ` (${q.modalityCode})` : ''} — {sourceLabel(q.source)}</li>)}</ul>
      </>}
      <h5>Instrumentos de formalización</h5>
      <ul>{profile.instruments.map((i) => <li key={i.id}>{i.name} — {i.status === 'HABILITADO' ? 'Habilitado' : 'Plantilla por definir'}{i.employerNatures?.length ? ` · ${natureList(i.employerNatures)}` : ''}{i.signatureMode === 'SEGUN_NORMATIVA' ? ' · según la normativa' : ''}{i.source ? ` · ${sourceLabel(i.source)}` : ''}</li>)}</ul>
    </div>
  );
}
