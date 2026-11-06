import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import type { Commune, Country, Employee, Nationality, PersonOptions, Region } from '../api/types';
import { PersonRelatedAccess } from '../components/PersonRelatedAccess';
import { formatRutDisplay, formatRutInput } from '../lib/effectiveRecords';

const emptyForm = {
  documentType: 'CI',
  documentNumber: '',
  rut: '',
  firstName: '',
  lastName: '',
  secondLastName: '',
  socialName: '',
  birthDate: '',
  nationality: 'Chilena',
  birthCountry: '',
  birthRegion: '',
  birthCommune: '',
  email: '',
  gender: 'UNSPECIFIED',
  maritalStatus: '',
};

function employeeToForm(emp: Employee): typeof emptyForm {
  return {
    documentType: emp.documentType,
    documentNumber: emp.documentNumber,
    rut: emp.rut ?? '',
    firstName: emp.firstName,
    lastName: emp.lastName,
    secondLastName: emp.secondLastName ?? '',
    socialName: emp.socialName ?? '',
    // Solo el día (sin new Date(): evita desplazamientos por zona horaria).
    birthDate: emp.birthDate ? emp.birthDate.slice(0, 10) : '',
    nationality: emp.nationality ?? '',
    birthCountry: emp.birthCountry ?? '',
    birthRegion: emp.birthRegion ?? '',
    birthCommune: emp.birthCommune ?? '',
    email: emp.email ?? '',
    gender: emp.gender ?? 'UNSPECIFIED',
    maritalStatus: emp.maritalStatus ?? '',
  };
}

export function EmployeesPage() {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [nationalities, setNationalities] = useState<Nationality[]>([]);
  const [countries, setCountries] = useState<Country[]>([]);
  const [regions, setRegions] = useState<Region[]>([]);
  const [communes, setCommunes] = useState<Commune[]>([]);
  const [options, setOptions] = useState<PersonOptions>({ documentTypes: [], sexes: [], maritalStatuses: [] });

  async function loadAll() {
    setEmployees(await api.get<Employee[]>('/employees'));
  }

  useEffect(() => {
    loadAll().catch((err) => setError(err instanceof ApiError ? err.message : 'Error al cargar datos'));
    Promise.all([
      api.get<Nationality[]>('/nationalities'),
      api.get<Country[]>('/countries'),
      api.get<Region[]>('/regions'),
      api.get<Commune[]>('/communes'),
    ])
      .then(([n, c, r, m]) => {
        setNationalities(n);
        setCountries(c);
        setRegions(r);
        setCommunes(m);
      })
      .catch(() => {});
    api.get<PersonOptions>('/employees/options').then(setOptions).catch(() => {});
  }, []);

  const isChileanRun = (documentType: string) => !!options.documentTypes.find((t) => t.value === documentType)?.chileanRun;
  const formIsChileanRun = isChileanRun(form.documentType);

  const regionOptions = regions.filter((r) => r.country?.name === form.birthCountry);
  const communeOptions = communes.filter((c) => c.region?.name === form.birthRegion && c.region?.country?.name === form.birthCountry);

  function startCreate() {
    setEditingId(null);
    setForm(emptyForm);
    setShowForm(true);
  }

  function startEdit(emp: Employee) {
    setEditingId(emp.id);
    setForm(employeeToForm(emp));
    setShowForm(true);
  }

  function cancelForm() {
    setShowForm(false);
    setEditingId(null);
    setForm(emptyForm);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const payload = {
      documentType: form.documentType,
      documentNumber: form.documentNumber,
      // Con CI/RUT el backend valida Módulo 11 y normaliza; aquí solo se presenta.
      rut: formIsChileanRun ? form.documentNumber : form.rut || undefined,
      firstName: form.firstName,
      lastName: form.lastName,
      secondLastName: form.secondLastName || undefined,
      socialName: form.socialName || undefined,
      // Vacío: en edición se borra solo si el operador quitó una fecha existente; si no, se conserva.
      birthDate: form.birthDate || (editingId && employees.find((x) => x.id === editingId)?.birthDate ? null : undefined),
      nationality: form.nationality || undefined,
      birthCountry: form.birthCountry || undefined,
      birthRegion: form.birthRegion || undefined,
      birthCommune: form.birthCommune || undefined,
      email: form.email || undefined,
      gender: form.gender,
      maritalStatus: form.maritalStatus || null,
    };
    try {
      if (editingId) {
        await api.patch(`/employees/${editingId}`, payload);
      } else {
        await api.post('/employees', payload);
      }
      cancelForm();
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar el colaborador');
    }
  }

  async function handleDelete(emp: Employee) {
    const label = `${emp.socialName || emp.firstName} ${emp.lastName}`;
    if (!window.confirm(`¿Eliminar a ${label}? Esta acción no se puede deshacer.`)) return;
    setError(null);
    setDeletingId(emp.id);
    try {
      await api.delete(`/employees/${emp.id}`);
      await loadAll();
    } catch (err) {
      // Un 409 significa que hay registros asociados (contratos, liquidaciones, etc.)
      // y el backend impide borrar para no romper la integridad referencial.
      setError(err instanceof ApiError ? err.message : 'No se pudo eliminar el colaborador');
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div>
      <div className="page-header">
        <h1>Colaboradores</h1>
        <button onClick={showForm ? cancelForm : startCreate}>{showForm ? 'Cancelar' : 'Nuevo colaborador'}</button>
      </div>

      {error && <p className="error">{error}</p>}

      {showForm && (
        <div className="card">
        <form className="form-grid" onSubmit={handleSubmit}>
          <h3 className="person-section-title">Datos de Persona</h3>
          <label>
            Tipo de documento
            <select value={form.documentType} onChange={(e) => setForm({ ...form, documentType: e.target.value })}>
              {options.documentTypes.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
              {!options.documentTypes.some((t) => t.value === form.documentType) && (
                <option value={form.documentType}>{form.documentType}</option>
              )}
            </select>
          </label>
          <label>
            {formIsChileanRun ? 'RUT / Cédula de Identidad' : 'Número de documento'}
            <input
              placeholder={formIsChileanRun ? '12.345.678-5' : undefined}
              value={form.documentNumber}
              onChange={(e) => setForm({ ...form, documentNumber: e.target.value })}
              onBlur={() => formIsChileanRun && setForm((f) => ({ ...f, documentNumber: formatRutInput(f.documentNumber) }))}
              required
            />
          </label>
          <label>
            Nombres
            <input value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} required />
          </label>
          <label>
            Apellido paterno
            <input value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} required />
          </label>
          <label>
            Apellido materno
            <input value={form.secondLastName} onChange={(e) => setForm({ ...form, secondLastName: e.target.value })} />
          </label>
          <label>
            Nombre social
            <input value={form.socialName} onChange={(e) => setForm({ ...form, socialName: e.target.value })} />
          </label>
          <label>
            Sexo registral
            <select value={form.gender} onChange={(e) => setForm({ ...form, gender: e.target.value })}>
              {options.sexes.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Estado civil
            <select value={form.maritalStatus} onChange={(e) => setForm({ ...form, maritalStatus: e.target.value })}>
              <option value="">-- Sin informar --</option>
              {options.maritalStatuses.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Fecha de nacimiento
            <input type="date" min="1900-01-01" max={new Date().toLocaleDateString("en-CA")} value={form.birthDate} onChange={(e) => setForm({ ...form, birthDate: e.target.value })} />
          </label>
          <label>
            Nacionalidad
            <select value={form.nationality} onChange={(e) => setForm({ ...form, nationality: e.target.value })}>
              <option value="">-- Seleccionar --</option>
              {nationalities.map((n) => (
                <option key={n.id} value={n.name}>
                  {n.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            País de nacimiento
            <select
              value={form.birthCountry}
              onChange={(e) => setForm({ ...form, birthCountry: e.target.value, birthRegion: '', birthCommune: '' })}
            >
              <option value="">-- Seleccionar --</option>
              {countries.map((c) => (
                <option key={c.id} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Región de nacimiento
            <select
              value={form.birthRegion}
              disabled={!form.birthCountry}
              onChange={(e) => setForm({ ...form, birthRegion: e.target.value, birthCommune: '' })}
            >
              <option value="">-- Seleccionar --</option>
              {regionOptions.map((r) => (
                <option key={r.id} value={r.name}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Comuna de nacimiento
            <select
              value={form.birthCommune}
              disabled={!form.birthRegion}
              onChange={(e) => setForm({ ...form, birthCommune: e.target.value })}
            >
              <option value="">-- Seleccionar --</option>
              {communeOptions.map((c) => (
                <option key={c.id} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Correo
            <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </label>
          <div className="form-actions">
            <button type="submit">{editingId ? 'Guardar cambios' : 'Guardar'}</button>
          </div>
        </form>
        {/* Fuera del <form>: los mantenedores asociados tienen sus propios formularios. */}
        <PersonRelatedAccess
          employeeId={editingId}
          personLabel={`${form.socialName || form.firstName} ${form.lastName}`.trim()}
          disabledReason="Guarde primero la persona para registrar sus domicilios y teléfonos."
        />
        </div>
      )}

      <p className="hint">
        La AFP, la afiliación de salud, el ahorro previsional voluntario y la fotografía se
        administran en la ficha de cada colaborador ("Ver ficha").
      </p>

      <table className="table">
        <thead>
          <tr>
            <th>Documento</th>
            <th>Nombre</th>
            <th>Correo</th>
            <th>Estado</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {employees.map((emp) => (
            <tr key={emp.id}>
              <td>
                {isChileanRun(emp.documentType) ? formatRutDisplay(emp.documentNumber) : emp.documentNumber}
                <span className="hint"> ({emp.documentType})</span>
              </td>
              <td>
                {emp.socialName || emp.firstName} {emp.lastName}
              </td>
              <td>{emp.email ?? '-'}</td>
              <td>
                <span className={`badge ${emp.status.toLowerCase()}`}>{emp.status}</span>
              </td>
              <td className="row-actions">
                <Link to={`/employees/${emp.id}`}>Ver ficha</Link>
                <button onClick={() => startEdit(emp)}>Editar</button>
                <button disabled={deletingId === emp.id} onClick={() => handleDelete(emp)}>
                  {deletingId === emp.id ? 'Eliminando...' : 'Eliminar'}
                </button>
              </td>
            </tr>
          ))}
          {employees.length === 0 && (
            <tr>
              <td colSpan={5} className="empty">
                Sin colaboradores registrados.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
