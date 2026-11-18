import { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { groupFields, NATURE_LABEL, REQUIREMENT_LABEL, RegimeStructure, STATUS_LABEL, type LegalSource, type RegimeEmployer, type RegimeProfile } from '../components/contracts/HiringClassification';

/**
 * MREG-01 — Regímenes contractuales: perfiles de contratación por régimen (solo lectura: el paso de
 * PREPARADO a OPERATIVO se hace por migración revisada), matriz de campos comunes y específicos, y
 * compatibilidad empleador–régimen (editable por el administrador, con motivo y auditoría).
 */
type Staffing = { id: string; legalEntityId: string; laborRegimeId: string; validFrom: string; validTo: string | null; totalWeeklyHours: string; instrumentReference: string; notes: string | null; legalEntity: { name: string }; laborRegime: { name: string } };
const COLUMN: Record<string, string> = { CT: 'Código del Trabajo', ED: 'Docente', APS: 'APS', AE: 'Asistentes (Ley 19.464)', AEP: 'Asistentes (Ley 21.109)' };

export function ContractRegimesPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN' || (user?.permissions ?? []).includes('people.manage');
  const [profiles, setProfiles] = useState<RegimeProfile[]>([]);
  const [sources, setSources] = useState<LegalSource[]>([]);
  // MREG-06: dotación por empleador y régimen con vigencia (para los topes de los estatutos).
  const [staffing, setStaffing] = useState<Staffing[] | null>(null);
  const [sf, setSf] = useState({ legalEntityId: '', laborRegimeId: '', validFrom: '', validTo: '', totalWeeklyHours: '', instrumentReference: '', notes: '' });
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
    api.get<Staffing[]>('/contract-regimes/staffing').then(setStaffing).catch(() => setStaffing(null));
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

      <h3 className="section-title">Dotación por empleador y régimen</h3>
      <p className="hint">Total de horas semanales de la dotación fijada por el empleador, con su vigencia y el acto que la fija. Con ella se verifican los topes legales: <strong>Estatuto Docente</strong>, contratados hasta el 20% de las horas (art. 26, admite excepciones: advierte); <strong>APS</strong>, plazo fijo hasta el 20% sin contar reemplazos (art. 14: impide formalizar). Sin dotación registrada, la revisión lo informa como pendiente.</p>
      {staffing === null ? <p className="hint">La API en ejecución aún no publica el mantenedor de dotación.</p> : <>
        <table className="table" data-testid="staffing-budgets">
          <thead><tr><th>Empleador</th><th>Régimen</th><th>Vigencia</th><th>Horas semanales</th><th>Acto que la fija</th><th /></tr></thead>
          <tbody>{staffing.map((b) => (
            <tr key={b.id}><td>{b.legalEntity.name}</td><td>{b.laborRegime.name}</td><td>{b.validFrom.slice(0, 10)} → {b.validTo ? b.validTo.slice(0, 10) : 'sin término'}</td><td>{Number(b.totalWeeklyHours)}</td><td>{b.instrumentReference}</td>
              <td>{isAdmin && !b.validTo && <button type="button" onClick={async () => {
                const validTo = window.prompt('Último día de vigencia (AAAA-MM-DD)'); if (!validTo) return;
                const reason = window.prompt('Motivo del cierre'); if (!reason) return;
                try { await api.patch(`/contract-regimes/staffing/${b.id}/close`, { validTo, reason }); setStaffing(await api.get<Staffing[]>('/contract-regimes/staffing')); } catch (e) { setError(e instanceof ApiError ? e.message : 'No se pudo cerrar'); }
              }}>Cerrar vigencia</button>}</td></tr>
          ))}{!staffing.length && <tr><td colSpan={6} className="empty">Sin dotaciones registradas.</td></tr>}</tbody>
        </table>
        {isAdmin && (
          <div className="card form-grid" data-testid="staffing-form">
            <label>Empleador<select aria-label="Empleador de la dotación" value={sf.legalEntityId} onChange={(e) => setSf({ ...sf, legalEntityId: e.target.value })}><option value="">Seleccionar...</option>{employers.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></label>
            <label>Régimen<select aria-label="Régimen de la dotación" value={sf.laborRegimeId} onChange={(e) => setSf({ ...sf, laborRegimeId: e.target.value })}><option value="">Seleccionar...</option>{profiles.filter((p) => (p.modalities ?? []).some((m) => m.staffingShareMaxPct !== null)).map((p) => <option key={p.id} value={p.laborRegime.id}>{p.name}</option>)}</select></label>
            <label>Vigente desde<input type="date" value={sf.validFrom} onChange={(e) => setSf({ ...sf, validFrom: e.target.value })} /></label>
            <label>Vigente hasta<input type="date" value={sf.validTo} onChange={(e) => setSf({ ...sf, validTo: e.target.value })} /></label>
            <label>Horas semanales de la dotación<input type="number" min={0.5} step={0.5} value={sf.totalWeeklyHours} onChange={(e) => setSf({ ...sf, totalWeeklyHours: e.target.value })} /></label>
            <label>Acto que la fija<input maxLength={200} placeholder="Decreto, resolución o plan anual" value={sf.instrumentReference} onChange={(e) => setSf({ ...sf, instrumentReference: e.target.value })} /></label>
            <div className="form-actions"><button type="button" disabled={!sf.legalEntityId || !sf.laborRegimeId || !sf.validFrom || !sf.totalWeeklyHours || !sf.instrumentReference.trim()} onClick={async () => {
              setError(null);
              try {
                await api.post('/contract-regimes/staffing', { ...sf, validTo: sf.validTo || null, totalWeeklyHours: Number(sf.totalWeeklyHours), notes: sf.notes || undefined });
                setMsg('Dotación registrada.'); setSf({ legalEntityId: '', laborRegimeId: '', validFrom: '', validTo: '', totalWeeklyHours: '', instrumentReference: '', notes: '' });
                setStaffing(await api.get<Staffing[]>('/contract-regimes/staffing'));
              } catch (e) { setError(e instanceof ApiError ? e.message : 'No se pudo registrar la dotación'); }
            }}>Registrar dotación</button></div>
          </div>
        )}
      </>}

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
