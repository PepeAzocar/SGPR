import { vigentes } from '../lib/vigentes';
import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import type { Contract, CostCenter, Employee, LegalEntity } from '../api/types';
import { SearchSelect } from '../components/SearchSelect';

interface SupplementalItem {
  code: string; name: string; description: string | null; valueType: string; scope: 'CONTRACT' | 'EMPLOYEE' | 'LEGAL_ENTITY'; multiInstance: boolean; allowedValues: string[];
  dataClass: { code: string; name: string };
}
interface SupplementalRecord {
  id: string; instanceKey: string | null; validFrom: string; validTo: string | null; numericValue: string | null; textValue: string | null; boolValue: boolean | null; dateValue: string | null;
  status: string; document: string | null; notes: string | null; createdBy: string | null; createdAt: string; cancelReason: string | null;
  dataItem: { code: string; name: string; valueType: string; dataClass: { code: string; name: string } };
  contract: { contractNumber: string } | null; costCenter: { code: string; name: string } | null;
}

const day = (v: string | null) => (v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : 'vigente');
const empty = { itemCode: '', contractId: '', costCenterId: '', instanceKey: '', validFrom: '', validTo: '', value: '', document: '', notes: '' };

/**
 * CD-001 — Antecedentes complementarios (Gestión de Personas): bienios, descuentos de
 * terceros y de la empresa, asistencia, asignación familiar, capacitación e indicadores
 * institucionales. Se registran y anulan aquí; Nómina los recibe integrados en Clases de Datos.
 */
export function HrSupplementalPage() {
  const [mode, setMode] = useState<'employee' | 'collective'>('employee');
  const [items, setItems] = useState<SupplementalItem[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [entities, setEntities] = useState<LegalEntity[]>([]);
  const [costCenters, setCostCenters] = useState<CostCenter[]>([]);
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [subject, setSubject] = useState('');
  const [records, setRecords] = useState<SupplementalRecord[]>([]);
  const [form, setForm] = useState(empty);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api.get<SupplementalItem[]>('/hr-supplemental-records/items'), api.get<Employee[]>('/employees'), api.get<LegalEntity[]>('/legal-entities'), api.get<CostCenter[]>('/cost-centers')])
      .then(([i, e, l, c]) => { setItems(i); setEmployees(e); setEntities(l); setCostCenters(c); })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'No se pudo cargar el catálogo'));
  }, []);

  async function load() {
    if (!subject) return setRecords([]);
    setRecords(await api.get<SupplementalRecord[]>(`/hr-supplemental-records?${mode === 'employee' ? 'employeeId' : 'legalEntityId'}=${subject}`));
    if (mode === 'employee') setContracts((await api.get<Contract[]>('/contracts')).filter((c) => c.employeeId === subject));
  }
  useEffect(() => { void load().catch((err) => setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los antecedentes')); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [subject, mode]);

  const scoped = items.filter((i) => (mode === 'collective' ? i.scope === 'LEGAL_ENTITY' : i.scope !== 'LEGAL_ENTITY'));
  const item = items.find((i) => i.code === form.itemCode);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!item) return;
    setError(null); setInfo(null);
    const v = form.value;
    const value = item.valueType === 'DECIMAL' || item.valueType === 'INTEGER' ? { numericValue: Number(v) } : item.valueType === 'BOOLEAN' ? { boolValue: v === 'true' } : item.valueType === 'DATE' ? { dateValue: v } : { textValue: v };
    try {
      await api.post('/hr-supplemental-records', {
        itemCode: item.code, ...(mode === 'employee' ? { employeeId: subject } : { legalEntityId: subject }),
        contractId: item.scope === 'CONTRACT' ? form.contractId : undefined, costCenterId: mode === 'collective' ? form.costCenterId : undefined,
        instanceKey: item.multiInstance && mode === 'employee' ? form.instanceKey : undefined, validFrom: form.validFrom, validTo: form.validTo || undefined,
        document: form.document || undefined, notes: form.notes || undefined, ...value,
      });
      setForm(empty);
      setInfo('Antecedente registrado: se integrará a Clases de Datos tras el test de consistencia (ver Bandeja de integración).');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo registrar el antecedente');
    }
  }

  async function cancel(r: SupplementalRecord) {
    const reason = window.prompt('Motivo de la anulación');
    if (!reason) return;
    try {
      await api.post(`/hr-supplemental-records/${r.id}/cancel`, { reason });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo anular');
    }
  }

  /** MOV-01: término con Fecha Efectiva (baja funcional): el tramo se conserva y deja de regir desde el día siguiente. */
  async function terminate(r: SupplementalRecord) {
    const validTo = window.prompt('Último día de vigencia (AAAA-MM-DD). Rige hasta ese día y deja de regir desde el siguiente.');
    if (!validTo) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(validTo.trim())) { setError('Indique la fecha con formato AAAA-MM-DD'); return; }
    const reason = window.prompt('Motivo del término (mínimo 5 caracteres)');
    if (!reason) return;
    try {
      await api.post(`/hr-supplemental-records/${r.id}/terminate`, { validTo: validTo.trim(), reason });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo terminar el antecedente');
    }
  }

  const shown = (r: SupplementalRecord) => r.numericValue ?? r.textValue ?? (r.boolValue === null ? null : r.boolValue ? 'Sí' : 'No') ?? (r.dateValue ? day(r.dateValue) : '—');

  return (
    <div>
      <h1>Antecedentes complementarios</h1>
      <p className="hint">
        Antecedentes de Gestión de Personas sin módulo propio que la nómina necesita. Un antecedente no se edita: se anula y se registra
        nuevamente; el historial se conserva. Las licencias médicas provienen del módulo de Ausencias.
      </p>
      {error && <p className="error">{error}</p>}
      {info && <p className="hint">{info}</p>}
      <div className="tabs">
        <button className={mode === 'employee' ? 'active' : ''} onClick={() => { setMode('employee'); setSubject(''); setForm(empty); }}>Por colaborador</button>
        <button className={mode === 'collective' ? 'active' : ''} onClick={() => { setMode('collective'); setSubject(''); setForm(empty); }}>Indicadores institucionales (por empleador)</button>
      </div>
      <div className="card form-grid">
        <label>
          {mode === 'employee' ? 'Colaborador' : 'Empleador'}
          <SearchSelect value={subject} onChange={(e) => setSubject(e.target.value)}>
            <option value="">Seleccionar...</option>
            {mode === 'employee' ? employees.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}</option>) : entities.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </SearchSelect>
        </label>
      </div>

      {subject && (
        <form className="card form-grid" onSubmit={submit}>
          <label>
            Antecedente
            <select value={form.itemCode} onChange={(e) => setForm({ ...empty, itemCode: e.target.value })} required>
              <option value="">Seleccionar...</option>
              {scoped.map((i) => <option key={i.code} value={i.code}>{i.dataClass.name} — {i.name}</option>)}
            </select>
          </label>
          {item?.scope === 'CONTRACT' && (
            <label>
              Contrato
              <select value={form.contractId} onChange={(e) => setForm({ ...form, contractId: e.target.value })} required>
                <option value="">Seleccionar...</option>
                {contracts.map((c) => <option key={c.id} value={c.id}>{c.contractNumber}</option>)}
              </select>
            </label>
          )}
          {item && mode === 'collective' && (
            <label>
              Centro de costo o establecimiento
              <select value={form.costCenterId} onChange={(e) => setForm({ ...form, costCenterId: e.target.value })} required>
                <option value="">Seleccionar...</option>
                {vigentes(costCenters, form.costCenterId).map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}
              </select>
            </label>
          )}
          {item?.multiInstance && mode === 'employee' && (
            <label>
              Identificación (crédito, convenio o curso)
              <input value={form.instanceKey} onChange={(e) => setForm({ ...form, instanceKey: e.target.value })} maxLength={100} required />
            </label>
          )}
          {item && (
            <>
              <label>
                Valor
                {item.valueType === 'BOOLEAN' ? (
                  <select value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} required><option value="">Seleccionar...</option><option value="true">Sí</option><option value="false">No</option></select>
                ) : item.allowedValues.length ? (
                  <select value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} required><option value="">Seleccionar...</option>{item.allowedValues.map((v) => <option key={v} value={v}>{v}</option>)}</select>
                ) : (
                  <input type={item.valueType === 'DATE' ? 'date' : item.valueType === 'TEXT' ? 'text' : 'number'} step={item.valueType === 'INTEGER' ? 1 : 'any'} value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} required />
                )}
                {item.description && <span className="hint">{item.description}</span>}
              </label>
              <label>Vigente desde<input type="date" value={form.validFrom} onChange={(e) => setForm({ ...form, validFrom: e.target.value })} required /></label>
              <label>Vigente hasta (vacío = vigente)<input type="date" value={form.validTo} min={form.validFrom || undefined} onChange={(e) => setForm({ ...form, validTo: e.target.value })} /></label>
              <label>Documento de respaldo<input value={form.document} onChange={(e) => setForm({ ...form, document: e.target.value })} maxLength={300} /></label>
              <label>Observación<input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} maxLength={500} /></label>
              <div className="form-actions"><button type="submit">Registrar</button></div>
            </>
          )}
        </form>
      )}

      {subject && (
        <table className="table">
          <thead><tr><th>Clase</th><th>Antecedente</th><th>Contrato / instancia</th><th>Valor</th><th>Vigencia</th><th>Estado</th><th>Registrado</th><th></th></tr></thead>
          <tbody>
            {records.map((r) => (
              <tr key={r.id}>
                <td>{r.dataItem.dataClass.name}</td>
                <td>{r.dataItem.name}</td>
                <td>{[r.contract ? `Contrato ${r.contract.contractNumber}` : '', r.costCenter ? `${r.costCenter.code} — ${r.costCenter.name}` : r.instanceKey ?? ''].filter(Boolean).join(' · ') || '—'}</td>
                <td>{shown(r)}</td>
                <td>{day(r.validFrom)} a {day(r.validTo)}</td>
                <td>{r.status === 'ACTIVE' ? 'Vigente' : 'Anulado'}{r.cancelReason ? <div className="hint">{r.cancelReason}</div> : null}</td>
                <td>{new Date(r.createdAt).toLocaleString('es-CL')}{r.createdBy ? <div className="hint">{r.createdBy}</div> : null}</td>
                <td>{r.status === 'ACTIVE' && <><button type="button" className="secondary" onClick={() => terminate(r)}>Terminar</button> <button type="button" onClick={() => cancel(r)}>Anular</button></>}</td>
              </tr>
            ))}
            {records.length === 0 && <tr><td colSpan={8} className="empty">Sin antecedentes registrados.</td></tr>}
          </tbody>
        </table>
      )}
    </div>
  );
}
