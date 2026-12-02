import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import { PersonField } from '../components/PersonSearch';
import { useAuth } from '../auth/AuthContext';
import { todayCivil } from '../lib/datetime';

/**
 * Consulta consolidada de vinculaciones de una persona o empresa. Solo lectura y desde las fuentes
 * existentes, sin fusionarlas: contratos laborales (/contracts, permisos de Gestión de Personas) y
 * prestaciones de servicios a honorarios (/honorarios/contracts, permisos del módulo Honorarios). Cada
 * sección exige el permiso de su módulo; sin él no se muestra ni se consulta.
 */
type Labor = { id: string; contractNumber: string; employeeId: string; legalEntityId: string; startDate: string; endDate: string | null; validity?: string;
  employee?: { firstName: string; lastName: string; documentNumber?: string }; legalEntity?: { name: string }; laborRegime?: { name: string; code: string }; contractType?: { name: string }; staffCategory?: { name: string } };
type Hon = { id: string; number: number; employeeId: string; legalEntityId: string; person: string; rut: string | null; status: string; startDate: string; endDate: string; serviceObject: string | null };

const HON_VIEW = ['honorarios.view', 'honorarios.contract.manage', 'honorarios.contract.activate', 'honorarios.document.register', 'honorarios.sii.validate', 'honorarios.reception', 'honorarios.enable', 'honorarios.tax.review', 'honorarios.extra.request', 'honorarios.extra.review', 'honorarios.extra.approve', 'honorarios.config'];
const day = (d: string | null) => (d ? d.slice(0, 10) : null);
const isCurrent = (from: string, to: string | null, today: string) => day(from)! <= today && (!to || day(to)! >= today);

export function PersonRelationsPage() {
  const { user } = useAuth();
  const perms = user?.permissions ?? [];
  const isAdmin = user?.role === 'ADMIN';
  const canPeople = isAdmin || user?.role === 'RRHH' || perms.includes('people.view');
  const canHon = isAdmin || perms.some((p) => HON_VIEW.includes(p));
  const [params] = useSearchParams();
  const initial = params.get('employeeId') ?? '';
  const [employeeId, setEmployeeId] = useState(/^[A-Za-z0-9_-]{1,64}$/.test(initial) ? initial : '');
  const [legalEntityId, setLegalEntityId] = useState('');
  const [type, setType] = useState<'TODAS' | 'LABORAL' | 'HONORARIOS'>('TODAS');
  const [validity, setValidity] = useState<'TODAS' | 'VIGENTES' | 'HISTORICAS'>('TODAS');
  const [labor, setLabor] = useState<Labor[] | null>(null);
  const [hon, setHon] = useState<Hon[] | null>(null);
  const [entities, setEntities] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { api.get<{ id: string; name: string }[]>('/legal-entities').then(setEntities).catch(() => setEntities([])); }, []);
  useEffect(() => {
    setError(null);
    const q = employeeId ? `?employeeId=${employeeId}` : '';
    if (canPeople) api.get<Labor[]>(`/contracts${q}`).then(setLabor).catch((e) => { setLabor([]); setError(e instanceof ApiError ? e.message : 'No se pudieron consultar los contratos laborales'); });
    if (canHon) api.get<Hon[]>(`/honorarios/contracts${q}`).then(setHon).catch((e) => { setHon([]); setError(e instanceof ApiError ? e.message : 'No se pudieron consultar los contratos de honorarios'); });
  }, [employeeId, canPeople, canHon]);

  const today = todayCivil();
  const keep = (le: string, from: string, to: string | null) =>
    (!legalEntityId || le === legalEntityId) && (validity === 'TODAS' || (validity === 'VIGENTES') === isCurrent(from, to, today));
  const laborRows = useMemo(() => (labor ?? []).filter((c) => keep(c.legalEntityId, c.startDate, c.endDate && day(c.endDate) === '9999-12-31' ? null : c.endDate)), [labor, legalEntityId, validity]); // eslint-disable-line react-hooks/exhaustive-deps
  const honRows = useMemo(() => (hon ?? []).filter((c) => c.status !== 'ANULADO' || validity !== 'VIGENTES').filter((c) => keep(c.legalEntityId, c.startDate, c.endDate)), [hon, legalEntityId, validity]); // eslint-disable-line react-hooks/exhaustive-deps
  const entityName = (id: string) => entities.find((e) => e.id === id)?.name ?? '—';

  return (
    <div>
      <div className="page-header"><h1>Vinculaciones</h1></div>
      <p className="hint">Contratos laborales y prestaciones de servicios a honorarios de la persona. Son relaciones jurídicas independientes: se consultan juntas, pero cada una se administra en su módulo y solo los contratos laborales entran a la Nómina.</p>
      {error && <p className="error">{error}</p>}
      <div className="card form-grid">
        <label>Persona<PersonField value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} emptyLabel="Todas las personas de su alcance" label="Persona" /></label>
        <label>Empleador<select value={legalEntityId} onChange={(e) => setLegalEntityId(e.target.value)}><option value="">Todos</option>{entities.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></label>
        <label>Tipo de relación<select aria-label="Tipo de relación" value={type} onChange={(e) => setType(e.target.value as typeof type)}><option value="TODAS">Todas</option><option value="LABORAL">Contratos laborales</option><option value="HONORARIOS">Prestaciones de servicios</option></select></label>
        <label>Vigencia<select aria-label="Vigencia" value={validity} onChange={(e) => setValidity(e.target.value as typeof validity)}><option value="TODAS">Todas</option><option value="VIGENTES">Vigentes hoy</option><option value="HISTORICAS">No vigentes</option></select></label>
      </div>

      {type !== 'HONORARIOS' && (
        <section data-testid="relations-labor">
          <h3 className="section-title">Contratos laborales</h3>
          {!canPeople ? <p className="hint">Su cuenta no tiene permiso para consultar contratos laborales.</p> : (
            <table className="table">
              <thead><tr><th>N°</th><th>Persona</th><th>Empleador</th><th>Régimen</th><th>Calidad</th><th>Estamento</th><th>Vigencia</th><th /></tr></thead>
              <tbody>{laborRows.map((c) => (
                <tr key={c.id}><td>{c.contractNumber}</td><td>{c.employee ? `${c.employee.firstName} ${c.employee.lastName}` : '—'}</td><td>{c.legalEntity?.name ?? entityName(c.legalEntityId)}</td>
                  <td>{c.laborRegime?.name ?? '—'}</td><td>{c.contractType?.name ?? '—'}</td><td>{c.staffCategory?.name ?? '—'}</td>
                  <td>{day(c.startDate)} → {c.endDate && day(c.endDate) !== '9999-12-31' ? day(c.endDate) : 'sin término'}</td>
                  <td><Link to={`/contracts?employeeId=${c.employeeId}`}>Abrir en Contratos</Link></td></tr>
              ))}{!laborRows.length && <tr><td colSpan={8} className="empty">Sin contratos laborales.</td></tr>}</tbody>
            </table>
          )}
        </section>
      )}

      {type !== 'LABORAL' && (
        <section data-testid="relations-honorarios">
          <h3 className="section-title">Prestaciones de servicios (honorarios)</h3>
          {!canHon ? <p className="hint">Su cuenta no tiene permiso del módulo Honorarios: estas prestaciones no se muestran.</p> : (
            <table className="table">
              <thead><tr><th>N°</th><th>Prestador</th><th>RUN</th><th>Empleador</th><th>Servicio</th><th>Período</th><th>Estado</th><th /></tr></thead>
              <tbody>{honRows.map((c) => (
                <tr key={c.id}><td>{c.number}</td><td>{c.person}</td><td>{c.rut}</td><td>{entityName(c.legalEntityId)}</td><td>{c.serviceObject ?? '—'}</td>
                  <td>{day(c.startDate)} → {day(c.endDate)}</td><td>{c.status}</td><td><Link to={`/honorarios/contratos/${c.id}`}>Abrir en Honorarios</Link></td></tr>
              ))}{!honRows.length && <tr><td colSpan={8} className="empty">Sin prestaciones de servicios.</td></tr>}</tbody>
            </table>
          )}
          <p className="hint">Contratos de servicios con personas jurídicas (proveedores): GPR aún no los administra.</p>
        </section>
      )}
    </div>
  );
}
