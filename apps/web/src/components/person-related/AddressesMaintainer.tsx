import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../../api/client';
import type { CodeNameCatalog, Commune, Country, EmployeeAddress, Region } from '../../api/types';
import { fmtDay, vigencia } from '../../lib/effectiveRecords';
import type { PersonMaintainerProps } from '../PersonRelatedAccess';

const emptyForm = {
  addressTypeId: '',
  street: '',
  streetNumber: '',
  unit: '',
  reference: '',
  postalCode: '',
  countryId: '',
  regionId: '',
  communeId: '',
  effectiveFrom: '',
  effectiveTo: '',
};

function toForm(a: EmployeeAddress): typeof emptyForm {
  return {
    addressTypeId: a.addressTypeId,
    street: a.street,
    streetNumber: a.streetNumber ?? '',
    unit: a.unit ?? '',
    reference: a.reference ?? '',
    postalCode: a.postalCode ?? '',
    countryId: a.countryId,
    regionId: a.regionId ?? '',
    communeId: a.communeId ?? '',
    effectiveFrom: a.effectiveFrom.slice(0, 10),
    effectiveTo: a.effectiveTo?.slice(0, 10) ?? '',
  };
}

export function AddressesMaintainer({ employeeId, canManage }: PersonMaintainerProps) {
  const [records, setRecords] = useState<EmployeeAddress[]>([]);
  const [types, setTypes] = useState<CodeNameCatalog[]>([]);
  const [countries, setCountries] = useState<Country[]>([]);
  const [regions, setRegions] = useState<Region[]>([]);
  const [communes, setCommunes] = useState<Commune[]>([]);
  const [at, setAt] = useState('');
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setRecords(await api.get<EmployeeAddress[]>(`/employees/${employeeId}/addresses${at ? `?at=${at}` : ''}`));
  }

  useEffect(() => {
    load().catch((err) => setError(err instanceof ApiError ? err.message : 'No se pudo cargar el historial'));
  }, [employeeId, at]);

  useEffect(() => {
    Promise.all([
      api.get<CodeNameCatalog[]>('/address-types'),
      api.get<Country[]>('/countries'),
      api.get<Region[]>('/regions'),
      api.get<Commune[]>('/communes'),
    ])
      .then(([t, c, r, m]) => {
        setTypes(t);
        setCountries(c);
        setRegions(r);
        setCommunes(m);
      })
      .catch(() => setError('No se pudieron cargar los catálogos'));
  }, []);

  const regionOptions = regions.filter((r) => r.countryId === form.countryId);
  const communeOptions = communes.filter((c) => c.regionId === form.regionId);

  function startCreate() {
    const chile = countries.find((c) => c.name === 'Chile');
    setEditingId(null);
    setForm({ ...emptyForm, countryId: chile?.id ?? '' });
    setShowForm(true);
  }

  function startEdit(record: EmployeeAddress) {
    setEditingId(record.id);
    setForm(toForm(record));
    setShowForm(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const payload = {
      addressTypeId: form.addressTypeId,
      street: form.street,
      streetNumber: form.streetNumber || undefined,
      unit: form.unit || undefined,
      reference: form.reference || undefined,
      postalCode: form.postalCode || undefined,
      countryId: form.countryId,
      regionId: form.regionId || undefined,
      communeId: form.communeId || undefined,
      effectiveFrom: form.effectiveFrom,
      effectiveTo: form.effectiveTo || null,
    };
    try {
      if (editingId) await api.patch(`/employees/${employeeId}/addresses/${editingId}`, payload);
      else await api.post(`/employees/${employeeId}/addresses`, payload);
      setShowForm(false);
      setEditingId(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar el domicilio');
    }
  }

  async function annul(record: EmployeeAddress) {
    if (!window.confirm('¿Anular este domicilio? Quedará en el historial como anulado (no se borra).')) return;
    setError(null);
    try {
      await api.patch(`/employees/${employeeId}/addresses/${record.id}/annul`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo anular el domicilio');
    }
  }

  return (
    <div>
      {error && <p className="error">{error}</p>}
      <div className="page-header">
        <p className="hint">
          Al registrar un nuevo domicilio del mismo tipo, el vigente se cierra automáticamente el día anterior. La historia se
          conserva.
        </p>
        {canManage && !showForm && <button onClick={startCreate}>Registrar domicilio</button>}
      </div>

      {showForm && (
        <form className="card form-grid" onSubmit={handleSubmit}>
          <label>
            Tipo de domicilio
            <select value={form.addressTypeId} onChange={(e) => setForm({ ...form, addressTypeId: e.target.value })} required>
              <option value="">Seleccionar...</option>
              {types
                .filter((t) => t.isActive || t.id === form.addressTypeId)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Calle
            <input value={form.street} maxLength={150} onChange={(e) => setForm({ ...form, street: e.target.value })} required />
          </label>
          <label>
            Número
            <input value={form.streetNumber} maxLength={20} onChange={(e) => setForm({ ...form, streetNumber: e.target.value })} />
          </label>
          <label>
            Depto. / Block / Casa
            <input value={form.unit} maxLength={50} onChange={(e) => setForm({ ...form, unit: e.target.value })} />
          </label>
          <label>
            Referencia
            <input value={form.reference} maxLength={200} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
          </label>
          <label>
            Código postal
            <input value={form.postalCode} maxLength={20} onChange={(e) => setForm({ ...form, postalCode: e.target.value })} />
          </label>
          <label>
            País
            <select
              value={form.countryId}
              onChange={(e) => setForm({ ...form, countryId: e.target.value, regionId: '', communeId: '' })}
              required
            >
              <option value="">Seleccionar...</option>
              {countries.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Región
            <select
              value={form.regionId}
              disabled={!form.countryId}
              onChange={(e) => setForm({ ...form, regionId: e.target.value, communeId: '' })}
            >
              <option value="">-- Seleccionar --</option>
              {regionOptions.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Comuna
            <select value={form.communeId} disabled={!form.regionId} onChange={(e) => setForm({ ...form, communeId: e.target.value })}>
              <option value="">-- Seleccionar --</option>
              {communeOptions.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Vigente desde
            <input type="date" value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} required />
          </label>
          <label>
            Vigente hasta
            <input type="date" value={form.effectiveTo} min={form.effectiveFrom || undefined} onChange={(e) => setForm({ ...form, effectiveTo: e.target.value })} />
          </label>
          <div className="form-actions">
            <button type="submit">{editingId ? 'Guardar corrección' : 'Guardar'}</button>
            <button type="button" className="secondary" onClick={() => setShowForm(false)}>
              Cancelar
            </button>
          </div>
        </form>
      )}

      <div className="effective-filter">
        <label>
          Consultar vigentes al
          <input type="date" value={at} onChange={(e) => setAt(e.target.value)} />
        </label>
        {at && (
          <button type="button" className="secondary" onClick={() => setAt('')}>
            Ver historial completo
          </button>
        )}
      </div>

      <table className="table">
        <thead>
          <tr>
            <th>Tipo</th>
            <th>Dirección</th>
            <th>Comuna / Región / País</th>
            <th>Desde</th>
            <th>Hasta</th>
            <th>Estado</th>
            {canManage && <th></th>}
          </tr>
        </thead>
        <tbody>
          {records.map((r) => {
            const v = vigencia(r);
            return (
              <tr key={r.id}>
                <td>{r.addressType?.name}</td>
                <td>
                  {[r.street, r.streetNumber].filter(Boolean).join(' ')}
                  {r.unit ? `, ${r.unit}` : ''}
                  {r.reference && <div className="hint">{r.reference}</div>}
                </td>
                <td>{[r.commune?.name, r.region?.name, r.country?.name].filter(Boolean).join(' / ')}</td>
                <td>{fmtDay(r.effectiveFrom)}</td>
                <td>{r.effectiveTo ? fmtDay(r.effectiveTo) : 'Abierta'}</td>
                <td>
                  <span className={`badge ${v.badge}`}>{v.label}</span>
                </td>
                {canManage && (
                  <td className="row-actions">
                    {r.status === 'ACTIVE' && (
                      <>
                        <button onClick={() => startEdit(r)}>Corregir</button>
                        <button onClick={() => annul(r)}>Anular</button>
                      </>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
          {records.length === 0 && (
            <tr>
              <td colSpan={canManage ? 7 : 6} className="empty">
                {at ? 'Sin domicilio vigente en esa fecha.' : 'Sin domicilios registrados.'}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
