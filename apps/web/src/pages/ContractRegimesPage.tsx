import { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { groupFields, NATURE_LABEL, REQUIREMENT_LABEL, RegimeStructure, STATUS_LABEL, type LegalSource, type RegimeEmployer, type RegimeProfile } from '../components/contracts/HiringClassification';

/**
 * MREG-01 — Regímenes contractuales: perfiles de contratación por régimen (solo lectura: el paso de
 * PREPARADO a OPERATIVO se hace por migración revisada), matriz de campos comunes y específicos, y
 * compatibilidad empleador–régimen (editable por el administrador, con motivo y auditoría).
 */
const COLUMN: Record<string, string> = { CT: 'Código del Trabajo', ED: 'Docente', APS: 'APS', AE: 'Asistentes (Ley 19.464)', AEP: 'Asistentes (Ley 21.109)' };

export function ContractRegimesPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN' || (user?.permissions ?? []).includes('people.manage');
  const [profiles, setProfiles] = useState<RegimeProfile[]>([]);
  const [sources, setSources] = useState<LegalSource[]>([]);
  const [employers, setEmployers] = useState<RegimeEmployer[]>([]);
  const [apsCategories, setApsCategories] = useState<{ code: string; name: string }[]>([]);
  const [selected, setSelected] = useState('');
  const [editing, setEditing] = useState<RegimeEmployer | null>(null);
  const [draft, setDraft] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function load() {
    const [p, e] = await Promise.all([api.get<RegimeProfile[]>('/contract-regimes'), api.get<RegimeEmployer[]>('/contract-regimes/employers')]);
    setProfiles(p);
    setEmployers(e);
    api.get<LegalSource[]>('/contract-regimes/sources').then(setSources).catch(() => setSources([]));
  }
  useEffect(() => {
    load().catch((err) => setError(err instanceof ApiError ? err.message : 'No se pudo cargar la configuración'));
    api.get<{ code: string; name: string }[]>('/aps-employee-categories').then(setApsCategories).catch(() => setApsCategories([]));
  }, []);

  // Matriz: una fila por campo (código), una columna por régimen.
  const matrix = useMemo(() => {
    const rows = new Map<string, { code: string; label: string; group: string; origin: Set<string>; byProfile: Record<string, string> }>();
    for (const p of profiles) for (const f of p.fields) {
      const r = rows.get(f.fieldCode) ?? { code: f.fieldCode, label: f.label, group: f.groupLabel, origin: new Set<string>(), byProfile: {} };
      r.origin.add(f.origin);
      r.byProfile[p.code] = REQUIREMENT_LABEL[f.requirement];
      rows.set(f.fieldCode, r);
    }
    return [...rows.values()].sort((a, b) => Number(b.origin.has('COMUN')) - Number(a.origin.has('COMUN')));
  }, [profiles]);

  const profile = profiles.find((p) => p.id === selected) ?? null;

  async function saveEmployer() {
    if (!editing) return;
    setError(null); setMsg(null);
    try {
      await api.put(`/contract-regimes/employers/${editing.id}`, { laborRegimeIds: draft, reason });
      setMsg(`Compatibilidad de ${editing.name} actualizada.`);
      setEditing(null); setReason('');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar la compatibilidad');
    }
  }

  return (
    <div>
      <div className="page-header"><h1>Regímenes contractuales</h1></div>
      {error && <p className="error">{error}</p>}
      {msg && <p className="hint">{msg}</p>}
      <p className="hint">Un único módulo de Contratos con configuración por régimen. Los regímenes «Preparado» muestran su clasificación y estructura, pero no permiten formalizar contratos ni se calculan en Nómina hasta incorporar y validar sus reglas.</p>

      <table className="table" data-testid="regime-profiles">
        <thead><tr><th>Régimen</th><th>Estado de contratación</th><th>Estamentos</th><th>Modalidades</th><th>Matrices activas</th><th>Cálculo de nómina</th><th>Contratos</th><th /></tr></thead>
        <tbody>{profiles.map((p) => (
          <tr key={p.id}>
            <td><strong>{p.name}</strong><small style={{ display: 'block' }}>{p.description}</small></td>
            <td>{STATUS_LABEL[p.hiringStatus]}</td>
            <td>{p.staffCategories.filter((c) => c.isActive).map((c) => c.name).join(', ') || '—'}</td>
            <td>{p.contractTypes.filter((c) => c.isActive).map((c) => c.name).join(', ') || '—'}</td>
            <td>{p.activeMatrices}</td>
            <td>{p.payrollCalculation ? 'Habilitado' : 'No habilitado'}</td>
            <td>{p.laborRegime.contracts}</td>
            <td><button type="button" onClick={() => setSelected(selected === p.id ? '' : p.id)}>{selected === p.id ? 'Ocultar' : 'Ver estructura'}</button></td>
          </tr>
        ))}</tbody>
      </table>
      {profile && <div className="card"><RegimeStructure profile={profile} groups={groupFields(profile.fields)} regimes={profiles} apsCategories={apsCategories} /></div>}

      <h3 className="section-title">Matriz de campos por régimen</h3>
      <table className="table" data-testid="regime-matrix">
        <thead><tr><th>Campo</th><th>Grupo</th><th>Tipo</th>{profiles.map((p) => <th key={p.id}>{COLUMN[p.code] ?? p.name}</th>)}</tr></thead>
        <tbody>{matrix.map((r) => (
          <tr key={r.code}>
            <td>{r.label}</td><td>{r.group}</td><td>{r.origin.has('COMUN') ? 'Común' : 'Específico'}</td>
            {profiles.map((p) => <td key={p.id}>{r.byProfile[p.code] ?? 'No aplica'}</td>)}
          </tr>
        ))}</tbody>
      </table>

      <h3 className="section-title">Fuentes normativas</h3>
      <p className="hint">Textos oficiales consultados en LeyChile (Biblioteca del Congreso Nacional). Cada regla, modalidad y requisito cita su fuente; lo que no tiene fuente verificada queda pendiente y no bloquea.</p>
      <table className="table" data-testid="regime-sources">
        <thead><tr><th>Norma</th><th>Artículo</th><th>Contenido</th><th>Versión del texto</th><th>Estado</th></tr></thead>
        <tbody>{sources.map((s) => (
          <tr key={s.code}><td>{s.url ? <a href={s.url} target="_blank" rel="noreferrer">{s.norm}</a> : s.norm}</td><td>{s.article}</td><td>{s.summary}</td>
            <td>{s.textVersion ? new Date(s.textVersion).toLocaleDateString('es-CL', { timeZone: 'UTC' }) : '—'}</td><td>{s.validationStatus === 'VERIFICADO_TEXTO' ? 'Verificada en texto oficial' : 'Pendiente de validación'}</td></tr>
        ))}</tbody>
      </table>

      <h3 className="section-title">Compatibilidad empleador–régimen</h3>
      <p className="hint">Sin configuración, el empleador conserva el comportamiento anterior (cualquier régimen con formalización habilitada). Con configuración, solo admite los regímenes marcados.</p>
      <table className="table" data-testid="employer-regimes">
        <thead><tr><th>Empleador</th><th>Naturaleza jurídica</th><th>Regímenes habilitados</th><th /></tr></thead>
        <tbody>{employers.map((e) => (
          <tr key={e.id}>
            <td>{e.name} ({e.code})</td>
            <td>{e.employerNature ? NATURE_LABEL[e.employerNature] ?? e.employerNature : 'No informada (se registra en Empresas)'}</td>
            <td>{e.configured ? profiles.filter((p) => e.laborRegimeIds.includes(p.laborRegime.id)).map((p) => p.name).join(', ') || '—' : 'Sin configuración (sin restricción adicional)'}</td>
            <td>{isAdmin && <button type="button" onClick={() => { setEditing(e); setDraft(e.laborRegimeIds); setReason(''); }}>Modificar</button>}</td>
          </tr>
        ))}</tbody>
      </table>
      {editing && (
        <div className="card form-grid">
          <h4 style={{ gridColumn: '1 / -1' }}>Regímenes de {editing.name}</h4>
          {profiles.map((p) => (
            <label key={p.id}><span><input type="checkbox" aria-label={p.name} checked={draft.includes(p.laborRegime.id)} onChange={(ev) => setDraft(ev.target.checked ? [...draft, p.laborRegime.id] : draft.filter((x) => x !== p.laborRegime.id))} /> {p.name}</span></label>
          ))}
          <label style={{ gridColumn: '1 / -1' }}>Motivo del cambio<input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} required /></label>
          <small className="hint" style={{ gridColumn: '1 / -1' }}>Sin regímenes marcados, el empleador vuelve a «sin configuración». Habilitar un régimen preparado no permite formalizar sus contratos.</small>
          <div className="form-actions row-actions"><button type="button" disabled={!reason.trim()} onClick={saveEmployer}>Guardar</button><button type="button" onClick={() => setEditing(null)}>Cancelar</button></div>
        </div>
      )}
    </div>
  );
}
