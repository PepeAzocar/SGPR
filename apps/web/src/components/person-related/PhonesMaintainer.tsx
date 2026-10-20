import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../../api/client';
import type { CodeNameCatalog, EmployeePhone } from '../../api/types';
import { fmtDay, vigencia } from '../../lib/effectiveRecords';
import type { PersonMaintainerProps } from '../PersonRelatedAccess';

const emptyForm = {
  phoneTypeId: '',
  countryCode: '+56',
  number: '',
  extension: '',
  contactName: '',
  notes: '',
  effectiveFrom: '',
  effectiveTo: '',
};

function toForm(p: EmployeePhone): typeof emptyForm {
  return {
    phoneTypeId: p.phoneTypeId,
    countryCode: p.countryCode ?? '',
    number: p.number,
    extension: p.extension ?? '',
    contactName: p.contactName ?? '',
    notes: p.notes ?? '',
    effectiveFrom: p.effectiveFrom.slice(0, 10),
    effectiveTo: p.effectiveTo?.slice(0, 10) ?? '',
  };
}

export function PhonesMaintainer({ employeeId, canManage }: PersonMaintainerProps) {
  const [records, setRecords] = useState<EmployeePhone[]>([]);
  const [types, setTypes] = useState<CodeNameCatalog[]>([]);
  const [at, setAt] = useState('');
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setRecords(await api.get<EmployeePhone[]>(`/employees/${employeeId}/phones${at ? `?at=${at}` : ''}`));
  }

  useEffect(() => {
    load().catch((err) => setError(err instanceof ApiError ? err.message : 'No se pudo cargar el historial'));
  }, [employeeId, at]);

  useEffect(() => {
    api
      .get<CodeNameCatalog[]>('/phone-types')
      .then(setTypes)
      .catch(() => setError('No se pudo cargar el catálogo de tipos de teléfono'));
  }, []);

  function startCreate() {
    setEditingId(null);
    setForm(emptyForm);
    setShowForm(true);
  }

  function startEdit(record: EmployeePhone) {
    setEditingId(record.id);
    setForm(toForm(record));
    setShowForm(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const payload = {
      phoneTypeId: form.phoneTypeId,
      countryCode: form.countryCode || undefined,
      number: form.number,
      extension: form.extension || undefined,
      contactName: form.contactName || undefined,
      notes: form.notes || undefined,
      effectiveFrom: form.effectiveFrom,
      effectiveTo: form.effectiveTo || null,
    };
    try {
      if (editingId) await api.patch(`/employees/${employeeId}/phones/${editingId}`, payload);
      else await api.post(`/employees/${employeeId}/phones`, payload);
      setShowForm(false);
      setEditingId(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar el teléfono');
    }
  }

  async function annul(record: EmployeePhone) {
    if (!window.confirm('¿Anular este teléfono? Quedará en el historial como anulado (no se borra).')) return;
    setError(null);
    try {
      await api.patch(`/employees/${employeeId}/phones/${record.id}/annul`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo anular el teléfono');
    }
  }

  return (
    <div>
      {error && <p className="error">{error}</p>}
      <div className="page-header">
        <p className="hint">
          Al registrar un nuevo teléfono del mismo tipo, el vigente se cierra automáticamente el día anterior. La historia se
          conserva.
        </p>
        {canManage && !showForm && <button onClick={startCreate}>Registrar teléfono</button>}
      </div>

      {showForm && (
        <form className="card form-grid" onSubmit={handleSubmit}>
          <label>
            Tipo
            <select value={form.phoneTypeId} onChange={(e) => setForm({ ...form, phoneTypeId: e.target.value })} required>
              <option value="">Seleccionar...</option>
              {types
                .filter((t) => t.isActive || t.id === form.phoneTypeId)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Código de país
            <input value={form.countryCode} maxLength={6} placeholder="+56" onChange={(e) => setForm({ ...form, countryCode: e.target.value })} />
          </label>
          <label>
            Número
            <input value={form.number} maxLength={30} placeholder="9 1234 5678" onChange={(e) => setForm({ ...form, number: e.target.value })} required />
          </label>
          <label>
            Anexo
            <input value={form.extension} maxLength={10} onChange={(e) => setForm({ ...form, extension: e.target.value })} />
          </label>
          <label>
            Nombre del contacto
            <input value={form.contactName} maxLength={150} onChange={(e) => setForm({ ...form, contactName: e.target.value })} />
          </label>
          <label>
            Observaciones
            <input value={form.notes} maxLength={300} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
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
            <th>Número</th>
            <th>Contacto / observaciones</th>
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
                <td>{r.phoneType?.name}</td>
                <td>
                  {[r.countryCode, r.number].filter(Boolean).join(' ')}
                  {r.extension ? ` anexo ${r.extension}` : ''}
                </td>
                <td>{[r.contactName, r.notes].filter(Boolean).join(' · ') || '-'}</td>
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
                {at ? 'Sin teléfono vigente en esa fecha.' : 'Sin teléfonos registrados.'}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
