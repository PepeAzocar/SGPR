import { Fragment, useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { Employee, LegalEntity } from '../api/types';
import { SearchSelect } from '../components/SearchSelect';

interface CatalogItem {
  code: string; name: string; description: string | null; valueType: string; scope: string; storage: string; nature: string;
  multiInstance: boolean; allowedValues: string[]; minValue: string | null; maxValue: string | null; from: string | null; to: string | null; isActive: boolean; activeRecords: number;
}
interface CatalogClass { code: string; name: string; nature: string; source: string | null; isActive: boolean; concepts: Array<{ code: string; name: string; isActive: boolean }>; items: CatalogItem[] }
interface IntegratedRecord {
  id: string; classCode: string; className: string; itemCode: string; itemName: string; contract: string | null; instance: string | null; value: string | null;
  validFrom: string | null; validTo: string | null; origin: string; recordedAt: string; recordedBy: string | null; status: string; supersededAt: string | null; supersedeReason: string | null;
}

const TYPE_LABEL: Record<string, string> = { DECIMAL: 'Monto o número', INTEGER: 'Número entero', TEXT: 'Texto', DATE: 'Fecha', BOOLEAN: 'Sí / No', REFERENCE: 'Referencia' };
const day = (v: string | null) => (v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : 'vigente');

/**
 * CD-001 — Clases de Datos: el repositorio único que alimenta la nómina. Se distinguen
 * el catálogo de Clases de Datos, los registros integrados de cada colaborador o empleador
 * y (en Def. Proc. Cálculo y el maestro de conceptos) los conceptos de nómina.
 */
export function DataClassesPage() {
  const [tab, setTab] = useState<'catalog' | 'employee' | 'collective'>('catalog');
  const [catalog, setCatalog] = useState<CatalogClass[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [entities, setEntities] = useState<LegalEntity[]>([]);
  const [subject, setSubject] = useState('');
  const [history, setHistory] = useState(false);
  const [records, setRecords] = useState<IntegratedRecord[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api.get<CatalogClass[]>('/payroll-data/catalog'), api.get<Employee[]>('/employees'), api.get<LegalEntity[]>('/legal-entities')])
      .then(([c, e, l]) => { setCatalog(c); setEmployees(e); setEntities(l); })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'No se pudo cargar el catálogo'));
  }, []);

  useEffect(() => {
    setRecords([]);
    if (!subject || tab === 'catalog') return;
    const q = tab === 'employee' ? `employeeId=${subject}` : `legalEntityId=${subject}`;
    api.get<IntegratedRecord[]>(`/payroll-data/integrated-records?${q}&history=${history}`)
      .then(setRecords)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los registros'));
  }, [subject, tab, history]);

  const grouped = records.reduce<Record<string, IntegratedRecord[]>>((acc, r) => ((acc[`${r.classCode} — ${r.className}`] ??= []).push(r), acc), {});

  return (
    <div>
      <h1>Clases de Datos</h1>
      <p className="hint">
        Repositorio único de los antecedentes que usa la nómina: cada antecedente llega desde Gestión de Personas por el Servicio de
        Integración, tras su test de consistencia, con vigencia, fecha de registro, origen e historia. El cálculo de remuneraciones solo
        consulta estos registros. Los conceptos de nómina se definen en el Maestro de conceptos y en Def. Proc. Cálculo.
      </p>
      {error && <p className="error">{error}</p>}
      <div className="tabs">
        <button className={tab === 'catalog' ? 'active' : ''} onClick={() => setTab('catalog')}>Catálogo de Clases de Datos</button>
        <button className={tab === 'employee' ? 'active' : ''} onClick={() => { setTab('employee'); setSubject(''); }}>Registros por colaborador</button>
        <button className={tab === 'collective' ? 'active' : ''} onClick={() => { setTab('collective'); setSubject(''); }}>Registros colectivos (empleador)</button>
      </div>

      {tab === 'catalog' && (
        <table className="table">
          <thead><tr><th>Clase</th><th>Naturaleza</th><th>Origen en Gestión de Personas</th><th>Elementos</th><th>Conceptos asociados</th><th></th></tr></thead>
          <tbody>
            {catalog.map((c) => (
              <Fragment key={c.code}>
                <tr>
                  <td><strong>{c.code}</strong> — {c.name}</td>
                  <td style={{ maxWidth: 320 }}>{c.nature}</td>
                  <td>{c.source ?? '—'}</td>
                  <td>{c.items.length}</td>
                  <td>{c.concepts.map((x) => x.name).join(', ') || '—'}</td>
                  <td><button type="button" onClick={() => setOpen(open === c.code ? null : c.code)}>{open === c.code ? 'Ocultar' : 'Ver elementos'}</button></td>
                </tr>
                {open === c.code && (
                  <tr>
                    <td colSpan={6}>
                      <table className="table nested">
                        <thead><tr><th>Elemento</th><th>Tipo</th><th>Alcance</th><th>Almacenamiento</th><th>Reglas</th><th>Vigencia del elemento</th><th>Registros vigentes</th></tr></thead>
                        <tbody>
                          {c.items.map((i) => (
                            <tr key={i.code}>
                              <td>{i.name}<div className="hint">{i.code}{i.description ? ` · ${i.description}` : ''}</div></td>
                              <td>{TYPE_LABEL[i.valueType] ?? i.valueType}</td>
                              <td>{i.scope}{i.multiInstance ? ' · varias instancias' : ''}</td>
                              <td>{i.storage}</td>
                              <td>{[i.minValue !== null ? `mín. ${i.minValue}` : '', i.maxValue !== null ? `máx. ${i.maxValue}` : '', i.allowedValues.length ? `valores: ${i.allowedValues.join(', ')}` : ''].filter(Boolean).join(' · ') || '—'}</td>
                              <td>{day(i.from)} a {day(i.to)}{i.isActive ? '' : ' (inactivo)'}</td>
                              <td>{i.activeRecords}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}

      {tab !== 'catalog' && (
        <>
          <div className="card form-grid">
            <label>
              {tab === 'employee' ? 'Colaborador' : 'Empleador'}
              <SearchSelect value={subject} onChange={(e) => setSubject(e.target.value)}>
                <option value="">Seleccionar...</option>
                {tab === 'employee'
                  ? employees.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}</option>)
                  : entities.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </SearchSelect>
            </label>
            <label>
              <span><input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} /> Incluir historia (registros superados)</span>
            </label>
          </div>
          {Object.entries(grouped).map(([cls, rows]) => (
            <div key={cls} className="card">
              <h3 style={{ marginTop: 0 }}>{cls}</h3>
              <table className="table nested">
                <thead><tr><th>Elemento</th><th>Contrato / instancia</th><th>Valor</th><th>Vigencia</th><th>Origen</th><th>Registrado</th><th>Estado</th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td>{r.itemName}</td>
                      <td>{[r.contract ? `Contrato ${r.contract}` : '', r.instance ?? ''].filter(Boolean).join(' · ') || '—'}</td>
                      <td>{r.value ?? '—'}</td>
                      <td>{day(r.validFrom)} a {day(r.validTo)}</td>
                      <td>{r.origin}</td>
                      <td>{new Date(r.recordedAt).toLocaleString('es-CL')}{r.recordedBy ? <div className="hint">{r.recordedBy}</div> : null}</td>
                      <td>{r.status}{r.supersedeReason ? <div className="hint">{r.supersedeReason}</div> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
          {subject && records.length === 0 && <p className="hint">Sin registros integrados.</p>}
        </>
      )}
    </div>
  );
}
