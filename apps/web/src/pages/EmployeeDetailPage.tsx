import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import { downloadEmployeePdf } from '../lib/employeePdf';
import { EmployeePhotoCapture } from '../components/EmployeePhotoCapture';
import { PersonRelatedAccess } from '../components/PersonRelatedAccess';
import { EmployeeFileTab } from '../components/EmployeeFileTab';
import { AfpTab } from '../components/AfpTab';
import { HealthTab } from '../components/HealthTab';
import { PensionSavingsTab } from '../components/PensionSavingsTab';
import { useCan } from '../lib/documentFiles';
import { formatRutDisplay } from '../lib/effectiveRecords';
import type { Employee, PersonOptions } from '../api/types';
import { todayCivil } from '../lib/datetime';

function employeeInitials(employee: Employee): string {
  const first = (employee.socialName || employee.firstName || '').trim()[0] ?? '';
  const last = (employee.lastName || '').trim()[0] ?? '';
  return (first + last).toUpperCase() || '?';
}

type Tab = 'datos' | 'afp' | 'salud' | 'ahorro' | 'posicion' | 'expediente';

export function EmployeeDetailPage() {
  const { id } = useParams<{ id: string }>();
  const can = useCan();
  const [employee, setEmployee] = useState<Employee | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('datos');

  async function load() {
    if (!id) return;
    setEmployee(await api.get<Employee>(`/employees/${id}`));
  }

  // FICHA-ACC: al cambiar de persona se descarta la ficha anterior antes de cargar la nueva.
  useEffect(() => {
    let alive = true;
    setEmployee(null);
    setError(null);
    setTab('datos');
    if (id) api.get<Employee>(`/employees/${id}`)
      .then((e) => { if (alive) setEmployee(e.id === id ? e : null); })
      .catch((err) => { if (alive) setError(err instanceof ApiError ? err.message : 'Error al cargar'); });
    return () => { alive = false; };
  }, [id]);

  if (error) return <p className="error">{error}</p>;
  if (!employee) return <p>Cargando...</p>;

  return (
    <div>
      <div className="employee-photo-header">
        <div style={{ flex: 1, minWidth: 0 }}>
          <Link to="/employees" className="no-print">
            &larr; Volver a colaboradores
          </Link>
          <div className="page-header">
            <h1>
              {employee.socialName || employee.firstName} {employee.lastName}
              <span className="hint">
                {' '}
                · {employee.documentType}{' '}
                {employee.rut && employee.rut === employee.documentNumber ? formatRutDisplay(employee.rut) : employee.documentNumber}
              </span>
            </h1>
            <div className="row-actions no-print">
              <button onClick={() => window.print()}>Imprimir</button>
              <button onClick={() => downloadEmployeePdf(employee)}>Descargar PDF</button>
            </div>
          </div>

          <div className="tabs no-print">
            <button className={tab === 'datos' ? 'active' : ''} onClick={() => setTab('datos')}>
              Datos personales
            </button>
            <button className={tab === 'afp' ? 'active' : ''} onClick={() => setTab('afp')}>
              AFP
            </button>
            <button className={tab === 'salud' ? 'active' : ''} onClick={() => setTab('salud')}>
              Salud
            </button>
            <button className={tab === 'ahorro' ? 'active' : ''} onClick={() => setTab('ahorro')}>
              Ahorro previsional
            </button>
            <button className={tab === 'posicion' ? 'active' : ''} onClick={() => setTab('posicion')}>
              Posiciones
            </button>
            {can('documents.view') && (
              <button className={tab === 'expediente' ? 'active' : ''} onClick={() => setTab('expediente')}>
                Expediente Digital
              </button>
            )}
          </div>
        </div>
        {id && (
          <EmployeePhotoCapture
            employeeId={id}
            photoUrl={employee.photoUrl}
            initials={employeeInitials(employee)}
            onChange={load}
          />
        )}
      </div>

      {tab === 'datos' && <PersonalDataTab employee={employee} />}
      {tab === 'afp' && id && <AfpTab employeeId={id} onChange={load} />}
      {tab === 'salud' && id && <HealthTab employeeId={id} onChange={load} />}
      {tab === 'ahorro' && id && <PensionSavingsTab employeeId={id} onChange={load} />}
      {tab === 'posicion' && <PositionsTab employee={employee} />}
      {tab === 'expediente' && id && <EmployeeFileTab employeeId={id} />}
    </div>
  );
}

function PersonalDataTab({ employee }: { employee: Employee }) {
  const [options, setOptions] = useState<PersonOptions | null>(null);
  useEffect(() => {
    api.get<PersonOptions>('/employees/options').then(setOptions).catch(() => setOptions(null));
  }, []);
  const label = (list: PersonOptions['sexes'] | undefined, value?: string | null) =>
    value ? (list?.find((o) => o.value === value)?.label ?? value) : '-';
  const docType = options?.documentTypes.find((t) => t.value === employee.documentType);

  const rows: Array<[string, string]> = [
    ['Tipo de documento', docType?.label ?? employee.documentType],
    ['Número de documento', docType?.chileanRun ? formatRutDisplay(employee.documentNumber) : employee.documentNumber],
    ['RUT', formatRutDisplay(employee.rut)],
    ['Nombres', employee.firstName],
    ['Apellido paterno', employee.lastName],
    ['Apellido materno', employee.secondLastName ?? '-'],
    ['Nombre social', employee.socialName ?? '-'],
    ['Sexo registral', label(options?.sexes, employee.gender)],
    ['Estado civil', label(options?.maritalStatuses, employee.maritalStatus)],
    ['Fecha de nacimiento', employee.birthDate ? employee.birthDate.slice(0, 10).split('-').reverse().join('-') : '-'],
    ['País de nacimiento', employee.birthCountry ?? '-'],
    ['Región de nacimiento', employee.birthRegion ?? '-'],
    ['Comuna de nacimiento', employee.birthCommune ?? '-'],
    ['Correo', employee.email ?? '-'],
    ['Estado', employee.status],
  ];
  return (
    <div>
      <h3 className="person-section-title">Datos de Persona</h3>
      <table className="table">
        <tbody>
          {rows.map(([rowLabel, value]) => (
            <tr key={rowLabel}>
              <th>{rowLabel}</th>
              <td>{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <PersonRelatedAccess
        employeeId={employee.id}
        expectedRut={employee.rut}
        personLabel={`${employee.socialName || employee.firstName} ${employee.lastName}`}
      />
    </div>
  );
}


/** POS-03: posiciones del colaborador (desde sus contratos): unidad, cobertura y versión de la posición utilizada. */
function PositionsTab({ employee }: { employee: Employee }) {
  type C = { id: string; contractNumber: string; startDate: string; endDate: string | null; weeklyHours: number; coverageType?: string; coveredWeeklyHours?: string | null; positionVersionId?: string | null;
    position?: { code: string | null; title: string; department?: { code: string | null; name: string; level?: number } | null } | null };
  const contracts = ((employee as unknown as { contracts?: C[] }).contracts ?? []).slice().sort((a, b) => b.startDate.localeCompare(a.startDate));
  const today = todayCivil();
  return (
    <div>
      <h3 className="person-section-title">Posiciones y estructura</h3>
      <table className="table">
        <thead><tr><th>Contrato</th><th>Posición</th><th>Unidad</th><th>Cobertura</th><th>Horas</th><th>Vigencia</th><th>Versión de la posición</th></tr></thead>
        <tbody>
          {contracts.map((c) => {
            const active = c.startDate.slice(0, 10) <= today && (!c.endDate || c.endDate.slice(0, 10) >= today);
            return (
              <tr key={c.id}>
                <td>{c.contractNumber}</td>
                <td>{c.position ? `${c.position.code ?? ''} ${c.position.title}` : '—'}</td>
                <td>{c.position?.department ? `${c.position.department.level ? `N${c.position.department.level} · ` : ''}${c.position.department.name}` : '—'}</td>
                <td>{c.coverageType === 'REEMPLAZO' ? `Reemplazo (${Number(c.coveredWeeklyHours ?? 0)} h)` : 'Titular'}</td>
                <td>{c.weeklyHours}</td>
                <td>{c.startDate.slice(0, 10)} – {c.endDate ? c.endDate.slice(0, 10) : 'indefinido'}{active ? ' · vigente' : ''}</td>
                <td>{c.positionVersionId ? 'registrada al formalizar' : 'anterior al versionamiento'}</td>
              </tr>
            );
          })}
          {contracts.length === 0 && <tr><td colSpan={7} className="empty">Sin contratos registrados.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}
