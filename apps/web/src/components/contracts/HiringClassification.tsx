import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError, isRouteMissing } from '../../api/client';
import { PersonField } from '../PersonSearch';
import { AGREEMENT_VALIDITY, fmtDay } from '../../lib/effectiveRecords';

/**
 * MREG-01 — Nueva contratación multirrégimen. Paso 1: clasificación (empleador y régimen);
 * paso 2: identificación de la persona; paso 3: datos contractuales del régimen; paso 4: revisión.
 * Código del Trabajo continúa en el formulario vigente; los regímenes PREPARADOS muestran su
 * estructura y mantienen bloqueada la formalización.
 */
export type RegimeField = {
  id: string; groupCode: string; groupLabel: string; fieldCode: string; label: string;
  origin: 'COMUN' | 'ESPECIFICO'; requirement: 'OBLIGATORIO' | 'CONDICIONAL' | 'OPCIONAL' | 'POR_DEFINIR';
  storage: string | null; optionsSource: string | null; note: string | null;
};
export type RegimeProfile = {
  id: string; code: string; name: string; description: string; hiringStatus: 'OPERATIVO' | 'PREPARADO' | 'INACTIVO';
  blockedMessage: string | null; formalizationEnabled: boolean; payrollCalculation: boolean; activeMatrices: number;
  laborRegime: { id: string; code: string; name: string; mainNorm: string | null; engineRegime: string | null; contracts: number };
  staffCategories: { id: string; code: string; name: string; isActive: boolean }[];
  contractTypes: { id: string; code: string; name: string; isActive: boolean; requiresEndDate: boolean }[];
  fields: RegimeField[];
  instruments: { id: string; code: string; name: string; status: 'HABILITADO' | 'POR_DEFINIR' }[];
};
export type RegimeEmployer = { id: string; code: string; name: string; status: string; configured: boolean; laborRegimeIds: string[] };
type PersonContract = { id: string; contractNumber: string; startDate: string; endDate: string | null; validity: string; legalEntity: { name: string }; laborRegime: { id: string; name: string }; staffCategory: { id: string; name: string } };
type Check = { formalizable: boolean; preparatory: boolean; blockers: string[]; blockedMessage: string | null; person: null | { id: string; firstName: string; lastName: string; documentNumber: string; contracts: PersonContract[] } };

export const REQUIREMENT_LABEL: Record<RegimeField['requirement'], string> = {
  OBLIGATORIO: 'Obligatorio', CONDICIONAL: 'Condicional', OPCIONAL: 'Opcional', POR_DEFINIR: 'Por definir (fase 2)',
};
export const STATUS_LABEL: Record<RegimeProfile['hiringStatus'], string> = {
  OPERATIVO: 'Operativo', PREPARADO: 'Preparado — formalización bloqueada', INACTIVO: 'Inactivo',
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
  if (src === 'ContractType') return p.contractTypes.filter((c) => c.isActive).map((c) => c.name);
  if (src === 'ApsEmployeeCategory') return apsCategories.map((c) => `${c.code} — ${c.name}`);
  if (src.startsWith('LaborRegime:')) {
    const codes = src.slice('LaborRegime:'.length).split(',');
    return codes.map((c) => regimes.find((r) => r.laborRegime.code === c)?.laborRegime.name ?? c);
  }
  return null;
}

export function HiringClassification({ onContinue, onCancel, onUnavailable, initialEmployeeId = '' }: {
  onContinue: (c: { legalEntityId: string; laborRegimeId: string; employeeId: string }) => void;
  onCancel: () => void;
  /** La API en ejecución no tiene la clasificación multirrégimen (versión anterior): se usa el formulario vigente. */
  onUnavailable: () => void;
  initialEmployeeId?: string;
}) {
  const [step, setStep] = useState(1);
  const [profiles, setProfiles] = useState<RegimeProfile[]>([]);
  const [employers, setEmployers] = useState<RegimeEmployer[]>([]);
  const [apsCategories, setApsCategories] = useState<{ code: string; name: string }[]>([]);
  const [legalEntityId, setLegalEntityId] = useState('');
  const [profileId, setProfileId] = useState('');
  const [employeeId, setEmployeeId] = useState(initialEmployeeId);
  const [check, setCheck] = useState<Check | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api.get<RegimeProfile[]>('/contract-regimes'), api.get<RegimeEmployer[]>('/contract-regimes/employers')])
      .then(([p, e]) => { setProfiles(p.filter((x) => x.hiringStatus !== 'INACTIVO')); setEmployers(e); if (e.length === 1) setLegalEntityId(e[0].id); })
      .catch((err) => { if (isRouteMissing(err)) onUnavailable(); else setError(err instanceof ApiError ? err.message : 'No se pudo cargar la configuración de regímenes'); });
    api.get<{ code: string; name: string }[]>('/aps-employee-categories').then(setApsCategories).catch(() => setApsCategories([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const profile = profiles.find((p) => p.id === profileId) ?? null;
  const employer = employers.find((e) => e.id === legalEntityId) ?? null;
  const allowed = (p: RegimeProfile) => !employer?.configured || employer.laborRegimeIds.includes(p.laborRegime.id);
  const groups = useMemo(() => (profile ? groupFields(profile.fields) : []), [profile]);

  async function verify(withPerson: boolean) {
    if (!profile || !legalEntityId) return null;
    setError(null);
    try {
      const r = await api.post<Check>('/contract-regimes/hiring-check', { legalEntityId, laborRegimeId: profile.laborRegime.id, ...(withPerson && employeeId ? { employeeId } : {}) });
      setCheck(r);
      return r;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo verificar la clasificación');
      return null;
    }
  }

  async function next() {
    if (step === 1) {
      const r = await verify(false);
      // Impedimentos de clasificación (empleador no habilitado, régimen inactivo): no se avanza.
      if (r && !r.blockers.length) setStep(2);
    } else if (step === 2) {
      if (!employeeId) { setError('Seleccione el colaborador o incorpore la persona antes de continuar'); return; }
      const r = await verify(true);
      if (!r || r.blockers.length) return;
      if (r.formalizable && profile) { onContinue({ legalEntityId, laborRegimeId: profile.laborRegime.id, employeeId }); return; }
      setStep(3);
    } else if (step === 3) setStep(4);
  }

  const stepTitle = ['Clasificación', 'Identificación', 'Datos contractuales', 'Revisión y formalización'];

  return (
    <div className="card" data-testid="hiring-classification">
      <h3 className="person-section-title">Nueva contratación</h3>
      <ol className="hiring-steps" aria-label="Pasos de la contratación">
        {stepTitle.map((t, i) => <li key={t} aria-current={step === i + 1 ? 'step' : undefined} style={{ fontWeight: step === i + 1 ? 700 : 400 }}>Paso {i + 1} — {t}</li>)}
      </ol>
      {error && <p className="error">{error}</p>}

      {step === 1 && <>
        <label>
          Empleador
          <select value={legalEntityId} onChange={(e) => { setLegalEntityId(e.target.value); setCheck(null); }} required>
            <option value="">{employers.length ? 'Seleccionar...' : '-- Sin empresas asignadas a su cuenta --'}</option>
            {employers.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.code})</option>)}
          </select>
          <small className="hint">Solo las empresas asignadas a su cuenta.</small>
        </label>
        <fieldset style={{ border: 0, padding: 0 }}>
          <legend>Régimen laboral de la relación</legend>
          <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
            {profiles.map((p) => {
              const ok = allowed(p);
              return (
                <label key={p.id} className="card" style={{ cursor: ok ? 'pointer' : 'not-allowed', opacity: ok ? 1 : 0.6, margin: 0, borderColor: profileId === p.id ? 'var(--accent, #2563eb)' : undefined }}>
                  <span><input type="radio" name="regime" aria-label={p.name} value={p.id} checked={profileId === p.id} disabled={!ok} onChange={() => { setProfileId(p.id); setCheck(null); }} /> <strong>{p.name}</strong></span>
                  <small style={{ display: 'block' }}>{p.description}</small>
                  <small style={{ display: 'block' }}>Estado: <strong>{STATUS_LABEL[p.hiringStatus]}</strong></small>
                  {!ok && <small style={{ display: 'block' }}>El empleador no tiene habilitado este régimen.</small>}
                </label>
              );
            })}
          </div>
        </fieldset>
        {check && check.blockers.length > 0 && <ul className="error" data-testid="classification-blockers">{check.blockers.map((b) => <li key={b}>{b}</li>)}</ul>}
        <p><small>Honorarios no es un régimen laboral: las prestaciones de servicios se registran en <Link to="/honorarios">Honorarios</Link>.</small></p>
      </>}

      {step === 2 && <>
        <label>Colaborador (RUN o nombre)
          <PersonField value={employeeId} onChange={(e) => { setEmployeeId(e.target.value); setCheck(null); }} required label="Colaborador (RUN o nombre)" includeUnassigned />
        </label>
        <small className="hint">Una persona tiene una sola identidad: si ya existe, búsquela; si no, <Link to="/employees">incorpórela en Colaboradores</Link> y vuelva a esta pantalla.</small>
        {check?.person && <PersonTrajectory contracts={check.person.contracts} />}
        {check && step === 2 && check.blockers.length > 0 && <ul className="error">{check.blockers.map((b) => <li key={b}>{b}</li>)}</ul>}
      </>}

      {step >= 3 && profile && !profile.formalizationEnabled && <>
        {check?.person && <PersonTrajectory contracts={check.person.contracts} />}
        <p className="legacy-debt" role="status" data-testid="regime-blocked">{profile.blockedMessage}</p>
        {step === 3 && <RegimeStructure profile={profile} groups={groups} regimes={profiles} apsCategories={apsCategories} />}
        {step === 4 && <>
          <dl className="detail-grid">
            <dt>Empleador</dt><dd>{employer?.name ?? '—'}</dd>
            <dt>Régimen</dt><dd>{profile.name}</dd>
            <dt>Colaborador</dt><dd>{check?.person ? `${check.person.firstName} ${check.person.lastName} (${check.person.documentNumber})` : '—'}</dd>
            <dt>Cálculo de nómina</dt><dd>{profile.payrollCalculation ? 'Habilitado' : 'No habilitado para este régimen (sin fórmulas del Código del Trabajo)'}</dd>
          </dl>
          <h4>Validaciones pendientes</h4>
          <ul>{[...(check?.blockers ?? []), check?.blockedMessage ?? profile.blockedMessage ?? ''].filter(Boolean).map((b) => <li key={b}>{b}</li>)}</ul>
        </>}
      </>}

      <div className="form-actions row-actions">
        {step > 1 && <button type="button" onClick={() => setStep(step - 1)}>Anterior</button>}
        {step === 1 && <button type="button" disabled={!legalEntityId || !profile} onClick={next}>Continuar</button>}
        {step === 2 && <button type="button" disabled={!employeeId} onClick={next}>{profile?.formalizationEnabled ? 'Continuar al formulario contractual' : 'Continuar'}</button>}
        {step === 3 && <button type="button" onClick={next}>Revisar</button>}
        {step === 4 && <button type="button" disabled title={profile?.blockedMessage ?? undefined}>Formalizar contrato (no disponible)</button>}
        <button type="button" onClick={onCancel}>Cancelar</button>
      </div>
    </div>
  );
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
      <h4>Estructura contractual preparada — {profile.name}</h4>
      {groups.map((g) => (
        <fieldset key={g.code} style={{ marginBottom: 8 }}>
          <legend>{g.label}</legend>
          <table className="table">
            <thead><tr><th>Campo</th><th>Tipo</th><th>Exigencia</th><th>Opciones disponibles hoy</th></tr></thead>
            <tbody>{g.fields.map((f) => {
              const opts = optionsOf(f, profile, regimes, apsCategories);
              return (
                <tr key={f.id} data-field={f.fieldCode}>
                  <td>{f.label}{f.note && <small style={{ display: 'block' }}>{f.note}</small>}</td>
                  <td>{f.origin === 'COMUN' ? 'Común' : 'Específico'}</td>
                  <td>{REQUIREMENT_LABEL[f.requirement]}</td>
                  <td>{opts ? (opts.length ? opts.join(' · ') : 'Sin opciones configuradas') : '—'}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </fieldset>
      ))}
      <h4>Instrumentos de formalización</h4>
      <ul>{profile.instruments.map((i) => <li key={i.id}>{i.name} — {i.status === 'HABILITADO' ? 'Habilitado' : 'Por definir (fase 2)'}</li>)}</ul>
    </div>
  );
}
