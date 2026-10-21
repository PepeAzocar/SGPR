import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import { downloadListPdf } from '../lib/listPdf';
import { AGREEMENT_VALIDITY, fmtDay, periodLabel } from '../lib/effectiveRecords';
import { usePeoplePermissions } from '../auth/usePeoplePermissions';
import { Icon } from '../components/Icon';
import { Modal } from '../components/Modal';
import { ContractDocumentPanel } from '../components/contracts/ContractDocumentPanel';
import { ContractAnnexesMaintainer } from '../components/contracts/ContractAnnexesMaintainer';
import { ReasonSelect } from '../components/contracts/ReasonSelect';
import type {
  ApsContractProfile,
  ApsEmployeeCategory,
  ApsHealthFacility,
  Contract,
  ContractMatrix,
  ContractType,
  CostCenter,
  Employee,
  EventReason,
  LaborRegime,
  LegalEntity,
  Position,
  StaffCategory,
} from '../api/types';

const emptyApsProfileForm = {
  categoryId: '',
  careerLevel: '',
  facilityId: '',
  weeklyHours: '',
  baseSalaryAmount: '',
  primaryCareAssignmentAmount: '',
  zoneAmount: '',
  difficultPerformanceAmount: '',
  responsibilityAmount: '',
  meritAmount: '',
  specialAssignmentAmount: '',
  postgraduateAssignmentAmount: '',
};

// Perfil remuneracional APS del contrato — sólo aplica cuando el régimen
// jurídico del contrato es Ley N°19.378. Nunca se edita: cada guardado crea
// una nueva versión (ver ApsContractProfilesService.create en el backend).
function ApsContractProfilePanel({ contractId }: { contractId: string }) {
  const [profile, setProfile] = useState<ApsContractProfile | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [categories, setCategories] = useState<ApsEmployeeCategory[]>([]);
  const [facilities, setFacilities] = useState<ApsHealthFacility[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(emptyApsProfileForm);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setNotFound(false);
    try {
      setProfile(await api.get<ApsContractProfile>(`/contracts/${contractId}/aps-profile`));
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setProfile(null);
        setNotFound(true);
      } else {
        setError(err instanceof ApiError ? err.message : 'Error al cargar el perfil APS');
      }
    }
  }

  useEffect(() => {
    load();
    Promise.all([
      api.get<ApsEmployeeCategory[]>('/aps-employee-categories').then(setCategories),
      api.get<ApsHealthFacility[]>('/aps-health-facilities').then(setFacilities),
    ]).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contractId]);

  function startNewVersion() {
    setForm(
      profile
        ? {
            categoryId: profile.categoryId,
            careerLevel: String(profile.careerLevel),
            facilityId: profile.facilityId,
            weeklyHours: String(profile.weeklyHours),
            baseSalaryAmount: profile.baseSalaryAmount,
            primaryCareAssignmentAmount: profile.primaryCareAssignmentAmount ?? '',
            zoneAmount: profile.zoneAmount ?? '',
            difficultPerformanceAmount: profile.difficultPerformanceAmount ?? '',
            responsibilityAmount: profile.responsibilityAmount ?? '',
            meritAmount: profile.meritAmount ?? '',
            specialAssignmentAmount: profile.specialAssignmentAmount ?? '',
            postgraduateAssignmentAmount: profile.postgraduateAssignmentAmount ?? '',
          }
        : emptyApsProfileForm,
    );
    setShowForm(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const num = (v: string) => (v === '' ? undefined : Number(v));
    try {
      await api.post(`/contracts/${contractId}/aps-profile`, {
        categoryId: form.categoryId,
        careerLevel: Number(form.careerLevel),
        facilityId: form.facilityId,
        weeklyHours: Number(form.weeklyHours),
        baseSalaryAmount: Number(form.baseSalaryAmount),
        primaryCareAssignmentAmount: num(form.primaryCareAssignmentAmount),
        zoneAmount: num(form.zoneAmount),
        difficultPerformanceAmount: num(form.difficultPerformanceAmount),
        responsibilityAmount: num(form.responsibilityAmount),
        meritAmount: num(form.meritAmount),
        specialAssignmentAmount: num(form.specialAssignmentAmount),
        postgraduateAssignmentAmount: num(form.postgraduateAssignmentAmount),
      });
      setShowForm(false);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar el perfil APS');
    }
  }

  return (
    <div className="card">
      <div className="page-header">
        <h3 style={{ margin: 0 }}>Perfil remuneracional APS (Ley N°19.378)</h3>
        <button type="button" onClick={() => (showForm ? setShowForm(false) : startNewVersion())}>
          {showForm ? 'Cancelar' : profile ? 'Nueva versión' : 'Crear perfil'}
        </button>
      </div>
      {error && <p className="error">{error}</p>}

      {!showForm && notFound && <p className="hint">Este contrato aún no tiene un perfil remuneracional APS.</p>}

      {!showForm && profile && (
        <table className="table">
          <tbody>
            <tr>
              <td>Categoría</td>
              <td>{profile.category?.name ?? profile.categoryId}</td>
            </tr>
            <tr>
              <td>Nivel de carrera</td>
              <td>{profile.careerLevel}</td>
            </tr>
            <tr>
              <td>Establecimiento</td>
              <td>{profile.facility?.name ?? profile.facilityId}</td>
            </tr>
            <tr>
              <td>Horas semanales</td>
              <td>{profile.weeklyHours}</td>
            </tr>
            <tr>
              <td>Sueldo base</td>
              <td>${Number(profile.baseSalaryAmount).toLocaleString('es-CL')}</td>
            </tr>
            <tr>
              <td>Total asignaciones APS</td>
              <td>${Number(profile.totalApsAssignments).toLocaleString('es-CL')}</td>
            </tr>
            <tr>
              <td>Versión</td>
              <td>
                {profile.version} · <span className={`badge ${profile.status.toLowerCase()}`}>{profile.status}</span>
              </td>
            </tr>
          </tbody>
        </table>
      )}

      {showForm && (
        <form className="form-grid" onSubmit={handleSubmit}>
          <label>
            Categoría funcionaria
            <select value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })} required>
              <option value="">Seleccionar...</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} — {c.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Nivel de carrera (1–15)
            <input
              type="number"
              min={1}
              max={15}
              value={form.careerLevel}
              onChange={(e) => setForm({ ...form, careerLevel: e.target.value })}
              required
            />
          </label>
          <label>
            Establecimiento
            <select value={form.facilityId} onChange={(e) => setForm({ ...form, facilityId: e.target.value })} required>
              <option value="">Seleccionar...</option>
              {facilities.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Horas semanales
            <input
              type="number"
              min={1}
              value={form.weeklyHours}
              onChange={(e) => setForm({ ...form, weeklyHours: e.target.value })}
              required
            />
          </label>
          <label>
            Sueldo base (CLP)
            <input
              type="number"
              min={0}
              value={form.baseSalaryAmount}
              onChange={(e) => setForm({ ...form, baseSalaryAmount: e.target.value })}
              required
            />
          </label>
          <label>
            Asignación APS municipal
            <input
              type="number"
              min={0}
              value={form.primaryCareAssignmentAmount}
              onChange={(e) => setForm({ ...form, primaryCareAssignmentAmount: e.target.value })}
            />
          </label>
          <label>
            Asignación de zona
            <input type="number" min={0} value={form.zoneAmount} onChange={(e) => setForm({ ...form, zoneAmount: e.target.value })} />
          </label>
          <label>
            Desempeño difícil
            <input
              type="number"
              min={0}
              value={form.difficultPerformanceAmount}
              onChange={(e) => setForm({ ...form, difficultPerformanceAmount: e.target.value })}
            />
          </label>
          <label>
            Responsabilidad directiva
            <input
              type="number"
              min={0}
              value={form.responsibilityAmount}
              onChange={(e) => setForm({ ...form, responsibilityAmount: e.target.value })}
            />
          </label>
          <label>
            Mérito
            <input type="number" min={0} value={form.meritAmount} onChange={(e) => setForm({ ...form, meritAmount: e.target.value })} />
          </label>
          <label>
            Asignación especial transitoria
            <input
              type="number"
              min={0}
              value={form.specialAssignmentAmount}
              onChange={(e) => setForm({ ...form, specialAssignmentAmount: e.target.value })}
            />
          </label>
          <label>
            Asignación de postgrado
            <input
              type="number"
              min={0}
              value={form.postgraduateAssignmentAmount}
              onChange={(e) => setForm({ ...form, postgraduateAssignmentAmount: e.target.value })}
            />
          </label>
          <div className="form-actions">
            <button type="submit">Guardar nueva versión</button>
          </div>
        </form>
      )}
    </div>
  );
}

type Mode = 'closed' | 'create' | 'edit' | 'view';

const emptyForm = {
  employeeId: '',
  positionId: '',
  legalEntityId: '',
  laborRegimeId: '',
  contractTypeId: '',
  staffCategoryId: '',
  contractNumber: '',
  sequenceNumber: '1',
  startDate: '',
  endDate: '',
  baseSalary: '',
  weeklyHours: '45',
  isActive: 'true',
  costCenterId: '',
  matrixId: '',
  eventReasonId: '',
  gratificationMode: '',
};

function contractToForm(c: Contract): typeof emptyForm {
  return {
    employeeId: c.employeeId,
    positionId: c.positionId,
    legalEntityId: c.legalEntityId,
    laborRegimeId: c.laborRegimeId,
    contractTypeId: c.contractTypeId,
    staffCategoryId: c.staffCategoryId,
    contractNumber: c.contractNumber,
    sequenceNumber: String(c.sequenceNumber),
    startDate: c.startDate.slice(0, 10),
    endDate: c.endDate ? c.endDate.slice(0, 10) : '',
    baseSalary: c.baseSalary,
    weeklyHours: String(c.weeklyHours),
    isActive: String(c.isActive),
    costCenterId: c.costCenterId ?? '',
    matrixId: c.matrixId ?? '',
    eventReasonId: c.eventReasonId ?? '',
    gratificationMode: c.gratificationMode ?? '',
  };
}

function employeeName(c: Contract): string {
  return `${c.employee?.firstName ?? ''} ${c.employee?.lastName ?? ''}`.trim();
}

function positionLabel(p: Position): string {
  return `${p.title}${p.department?.name ? ` — ${p.department.name}` : ''}`;
}

export function ContractsPage() {
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [legalEntities, setLegalEntities] = useState<LegalEntity[]>([]);
  const [laborRegimes, setLaborRegimes] = useState<LaborRegime[]>([]);
  const [contractTypes, setContractTypes] = useState<ContractType[]>([]);
  const [staffCategories, setStaffCategories] = useState<StaffCategory[]>([]);
  const [costCenters, setCostCenters] = useState<CostCenter[]>([]);
  const [matrices, setMatrices] = useState<ContractMatrix[]>([]);
  const [reasons, setReasons] = useState<EventReason[]>([]);
  const [employeeFilter, setEmployeeFilter] = useState('');
  const [documentContract, setDocumentContract] = useState<Contract | null>(null);
  const [annexContract, setAnnexContract] = useState<Contract | null>(null);
  const { canManage } = usePeoplePermissions();
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('closed');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Historial contractual: todos los contratos (del colaborador filtrado o de todos).
  async function loadContracts(employeeId = employeeFilter) {
    const list = await api.get<Contract[]>(`/contracts${employeeId ? `?employeeId=${employeeId}` : ''}`);
    setContracts(list);
    return list;
  }

  async function load() {
    const [, e, p, le, lr, ct, sc] = await Promise.all([
      loadContracts(),
      api.get<Employee[]>('/employees'),
      api.get<Position[]>('/positions'),
      api.get<LegalEntity[]>('/legal-entities'),
      api.get<LaborRegime[]>('/labor-regimes'),
      api.get<ContractType[]>('/contract-types'),
      api.get<StaffCategory[]>('/staff-categories'),
    ]);
    setEmployees(e);
    setPositions(p);
    setLegalEntities(le);
    setLaborRegimes(lr);
    setContractTypes(ct);
    setStaffCategories(sc);
    // Catálogos del acuerdo contractual (no bloquean el historial si fallan).
    Promise.all([
      api.get<CostCenter[]>('/cost-centers').then(setCostCenters),
      api.get<ContractMatrix[]>('/contract-matrices?documentType=CONTRATO&status=ACTIVE').then(setMatrices),
      api.get<EventReason[]>('/event-reasons').then((r) => setReasons(r.filter((x) => x.isActive))),
    ]).catch(() => setError('No se pudieron cargar centros de costo, matrices o motivos'));
  }

  useEffect(() => {
    load().catch((err) => setError(err instanceof ApiError ? err.message : 'Error al cargar'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function changeEmployeeFilter(employeeId: string) {
    setEmployeeFilter(employeeId);
    loadContracts(employeeId).catch((err) => setError(err instanceof ApiError ? err.message : 'Error al cargar el historial'));
  }

  // Refresca el contrato abierto en un modal tras emitir documentos.
  async function refreshDocumentContract() {
    const list = await loadContracts();
    setDocumentContract((current) => (current ? (list.find((c) => c.id === current.id) ?? current) : null));
  }

  const contractTypeOptions = contractTypes.filter((ct) => ct.laborRegimeId === form.laborRegimeId);
  // Estamentos del régimen elegido: los activos, más el ya asignado al contrato que se edita.
  const staffCategoryOptions = staffCategories.filter(
    (sc) => sc.laborRegimeId === form.laborRegimeId && (sc.isActive || sc.id === form.staffCategoryId),
  );
  const readOnly = mode === 'view';
  const selectedLaborRegime = laborRegimes.find((lr) => lr.id === form.laborRegimeId);
  const isApsRegime = selectedLaborRegime?.code === 'LEY_19378';
  const editingContract = contracts.find((c) => c.id === editingId);
  // La matriz de origen se elige al crear (o se asigna por primera vez a un contrato anterior a la regla).
  const matrixLocked = mode !== 'create' && !!editingContract?.matrixId;
  const matrixOptions = matrices.filter(
    (m) =>
      (!m.contractTypeId || m.contractTypeId === form.contractTypeId) &&
      (!m.legalRegimeId || m.legalRegimeId === form.laborRegimeId),
  );
  const activeCostCenters = costCenters.filter((cc) => cc.status === 'ACTIVE' || cc.id === form.costCenterId);

  // Al cambiar el régimen se limpian tipo y estamento; si el régimen tiene un solo
  // estamento activo se propone ese (el operador puede cambiarlo).
  function changeLaborRegime(laborRegimeId: string) {
    const active = staffCategories.filter((sc) => sc.laborRegimeId === laborRegimeId && sc.isActive);
    setForm((f) => ({ ...f, laborRegimeId, contractTypeId: '', staffCategoryId: active.length === 1 ? active[0].id : '' }));
  }

  function startCreate() {
    setEditingId(null);
    setForm({ ...emptyForm, employeeId: employeeFilter });
    setMode('create');
  }

  // Sugiere el centro de costo de la posición; el operador lo confirma o cambia.
  function changePosition(positionId: string) {
    const position = positions.find((p) => p.id === positionId);
    setForm((f) => ({ ...f, positionId, costCenterId: f.costCenterId || position?.costCenterId || '' }));
  }

  function startEdit(c: Contract) {
    setEditingId(c.id);
    setForm(contractToForm(c));
    setMode('edit');
  }

  function startView(c: Contract) {
    setEditingId(c.id);
    setForm(contractToForm(c));
    setMode('view');
  }

  function closeForm() {
    setMode('closed');
    setEditingId(null);
    setForm(emptyForm);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const payload = {
      employeeId: form.employeeId,
      positionId: form.positionId,
      legalEntityId: form.legalEntityId,
      laborRegimeId: form.laborRegimeId,
      contractTypeId: form.contractTypeId,
      staffCategoryId: form.staffCategoryId,
      contractNumber: form.contractNumber,
      sequenceNumber: Number(form.sequenceNumber) || 1,
      startDate: form.startDate,
      endDate: form.endDate || undefined,
      baseSalary: Number(form.baseSalary),
      weeklyHours: Number(form.weeklyHours) || undefined,
      isActive: form.isActive === 'true',
      costCenterId: form.costCenterId,
      matrixId: matrixLocked ? undefined : form.matrixId || undefined,
      eventReasonId: form.eventReasonId || undefined,
      gratificationMode: form.gratificationMode || null,
    };
    try {
      let created: Contract | null = null;
      if (mode === 'edit' && editingId) {
        await api.patch(`/contracts/${editingId}`, payload);
      } else {
        created = await api.post<Contract>('/contracts', payload);
      }
      closeForm();
      await load();
      // Contrato nuevo: continúa con la generación personalizada del documento desde su matriz.
      if (created) setDocumentContract(created);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar el contrato');
    }
  }

  async function handleDelete(c: Contract) {
    const label = `${c.employee?.firstName ?? ''} ${c.employee?.lastName ?? ''} (${c.contractNumber})`;
    if (!window.confirm(`¿Eliminar el contrato de ${label}? Esta acción no se puede deshacer.`)) return;
    setError(null);
    setDeletingId(c.id);
    try {
      await api.delete(`/contracts/${c.id}`);
      await load();
    } catch (err) {
      // Un 409 significa que el contrato tiene registros asociados y el
      // backend impide borrar para no romper la integridad referencial.
      setError(err instanceof ApiError ? err.message : 'No se pudo eliminar el contrato');
    } finally {
      setDeletingId(null);
    }
  }

  function handlePdf() {
    downloadListPdf(
      'Contratos',
      [
        { header: 'Empleado', accessor: (r) => { const c = r as Contract; return `${c.employee?.firstName ?? ''} ${c.employee?.lastName ?? ''}`; } },
        { header: 'Posición', accessor: (r) => (r as Contract).position?.title ?? '-' },
        { header: 'N° contrato', accessor: (r) => (r as Contract).contractNumber },
        { header: 'Régimen jurídico', accessor: (r) => (r as Contract).laborRegime?.name ?? '-' },
        { header: 'Tipo', accessor: (r) => (r as Contract).contractType?.name ?? '-' },
        { header: 'Estamento', accessor: (r) => (r as Contract).staffCategory?.name ?? '-' },
        { header: 'Centro de costo', accessor: (r) => (r as Contract).costCenter?.code ?? '-' },
        { header: 'Entidad empleadora', accessor: (r) => (r as Contract).legalEntity?.name ?? '-' },
        { header: 'Inicio', accessor: (r) => new Date((r as Contract).startDate).toLocaleDateString('es-CL') },
        { header: 'Término', accessor: (r) => { const d = (r as Contract).endDate; return d ? new Date(d).toLocaleDateString('es-CL') : '-'; } },
        { header: 'Sueldo base', accessor: (r) => `$${Number((r as Contract).baseSalary).toLocaleString('es-CL')}` },
        { header: 'Estado', accessor: (r) => { const c = r as Contract; return AGREEMENT_VALIDITY[c.validity ?? '']?.label ?? (c.isActive ? 'Activo' : 'Inactivo'); } },
      ],
      contracts,
    );
  }

  return (
    <div>
      <div className="page-header">
        <h1>Contratos</h1>
        <div className="row-actions">
          <button onClick={handlePdf}>Generar PDF</button>
          <button onClick={mode === 'closed' ? startCreate : closeForm}>{mode === 'closed' ? 'Nuevo contrato' : 'Cancelar'}</button>
        </div>
      </div>
      {error && <p className="error">{error}</p>}

      <div className="contract-filter">
        <label>
          Historial contractual de
          <select value={employeeFilter} onChange={(e) => changeEmployeeFilter(e.target.value)}>
            <option value="">Todos los colaboradores</option>
            {employees.map((emp) => (
              <option key={emp.id} value={emp.id}>
                {emp.firstName} {emp.lastName} ({emp.documentNumber})
              </option>
            ))}
          </select>
        </label>
      </div>

      {mode !== 'closed' && (
        <form className="card form-grid" onSubmit={handleSubmit}>
          <h3 className="person-section-title">
            {mode === 'create' ? 'Nuevo contrato' : mode === 'edit' ? 'Modificar contrato' : 'Datos del contrato'}
          </h3>
          <label>
            Empleado
            <select
              value={form.employeeId}
              disabled={readOnly}
              onChange={(e) => setForm({ ...form, employeeId: e.target.value })}
              required
            >
              <option value="">Seleccionar...</option>
              {employees.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  {emp.firstName} {emp.lastName} ({emp.documentNumber})
                </option>
              ))}
            </select>
          </label>
          <label>
            Posición
            <select
              value={form.positionId}
              disabled={readOnly}
              onChange={(e) => changePosition(e.target.value)}
              required
            >
              <option value="">Seleccionar...</option>
              {positions.map((p) => (
                <option key={p.id} value={p.id}>
                  {positionLabel(p)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Centro de costo
            <select
              value={form.costCenterId}
              disabled={readOnly}
              onChange={(e) => setForm({ ...form, costCenterId: e.target.value })}
              required
            >
              <option value="">Seleccionar...</option>
              {activeCostCenters.map((cc) => (
                <option key={cc.id} value={cc.id}>
                  {cc.code} — {cc.name}
                </option>
              ))}
            </select>
            {mode === 'edit' && !editingContract?.costCenterId && (
              <span className="legacy-debt">Contrato anterior a la regla: asigne su Centro de Costo para poder guardarlo.</span>
            )}
          </label>
          <label>
            Entidad empleadora
            <select
              value={form.legalEntityId}
              disabled={readOnly}
              onChange={(e) => setForm({ ...form, legalEntityId: e.target.value })}
              required
            >
              <option value="">Seleccionar...</option>
              {legalEntities.map((le) => (
                <option key={le.id} value={le.id}>
                  {le.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Número de contrato
            <input
              value={form.contractNumber}
              disabled={readOnly}
              onChange={(e) => setForm({ ...form, contractNumber: e.target.value })}
              maxLength={30}
              required
            />
          </label>
          <label>
            Régimen jurídico
            <select
              value={form.laborRegimeId}
              disabled={readOnly}
              onChange={(e) => changeLaborRegime(e.target.value)}
              required
            >
              <option value="">Seleccionar...</option>
              {laborRegimes.map((lr) => (
                <option key={lr.id} value={lr.id}>
                  {lr.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Tipo de contrato
            <select
              value={form.contractTypeId}
              disabled={readOnly || !form.laborRegimeId}
              onChange={(e) => setForm({ ...form, contractTypeId: e.target.value })}
              required
            >
              <option value="">Seleccionar...</option>
              {contractTypeOptions.map((ct) => (
                <option key={ct.id} value={ct.id}>
                  {ct.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Estamento
            <select
              value={form.staffCategoryId}
              disabled={readOnly || !form.laborRegimeId}
              onChange={(e) => setForm({ ...form, staffCategoryId: e.target.value })}
              required
            >
              <option value="">{staffCategoryOptions.length ? 'Seleccionar...' : '-- El régimen no tiene estamentos activos --'}</option>
              {staffCategoryOptions.map((sc) => (
                <option key={sc.id} value={sc.id}>
                  {sc.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Matriz contractual
            {matrixLocked || readOnly ? (
              <input value={editingContract?.matrix ? `${editingContract.matrix.code} — ${editingContract.matrix.name}` : 'Sin matriz (contrato anterior a la regla)'} disabled />
            ) : (
              <select
                value={form.matrixId}
                disabled={!form.contractTypeId}
                onChange={(e) => setForm({ ...form, matrixId: e.target.value })}
                required={mode === 'create'}
              >
                <option value="">{matrixOptions.length ? 'Seleccionar...' : '-- No hay matrices CONTRATO activas para este tipo --'}</option>
                {matrixOptions.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.code} — {m.name}
                  </option>
                ))}
              </select>
            )}
          </label>
          <label>
            Motivo del evento
            <ReasonSelect
              reasons={reasons}
              value={form.eventReasonId}
              disabled={readOnly}
              onChange={(v) => setForm({ ...form, eventReasonId: v })}
            />
          </label>
          <label>
            Fecha de inicio
            <input
              type="date"
              value={form.startDate}
              disabled={readOnly}
              onChange={(e) => setForm({ ...form, startDate: e.target.value })}
              required
            />
          </label>
          <label>
            Fecha de término
            <input
              type="date"
              value={form.endDate}
              disabled={readOnly}
              onChange={(e) => setForm({ ...form, endDate: e.target.value })}
            />
          </label>
          <label>
            Sueldo base (CLP)
            <input
              type="number"
              min={0}
              value={form.baseSalary}
              disabled={readOnly}
              onChange={(e) => setForm({ ...form, baseSalary: e.target.value })}
              required
            />
          </label>
          <label>
            Horas semanales
            <input
              type="number"
              min={0}
              value={form.weeklyHours}
              disabled={readOnly}
              onChange={(e) => setForm({ ...form, weeklyHours: e.target.value })}
            />
          </label>
          <label>
            Modalidad de gratificación
            <select value={form.gratificationMode} disabled={readOnly} onChange={(e) => setForm({ ...form, gratificationMode: e.target.value })}>
              <option value="">No configurada (no se calcula)</option>
              <option value="ART_50">Art. 50 — 25 % mensual con tope 4,75 IMM</option>
              <option value="ART_47">Art. 47 — 30 % de la utilidad (anual)</option>
            </select>
          </label>
          <label>
            Secuencia
            <input
              type="number"
              min={1}
              value={form.sequenceNumber}
              disabled={readOnly}
              onChange={(e) => setForm({ ...form, sequenceNumber: e.target.value })}
            />
          </label>
          <label>
            Estado
            <select value={form.isActive} disabled={readOnly} onChange={(e) => setForm({ ...form, isActive: e.target.value })}>
              <option value="true">Activo</option>
              <option value="false">Inactivo</option>
            </select>
          </label>
          <div className="form-actions row-actions">
            {!readOnly && <button type="submit">{mode === 'edit' ? 'Guardar cambios' : 'Guardar'}</button>}
            <button type="button" onClick={closeForm}>
              {readOnly ? 'Cerrar' : 'Cancelar'}
            </button>
          </div>
        </form>
      )}

      {mode !== 'closed' && mode !== 'create' && editingId && isApsRegime && <ApsContractProfilePanel contractId={editingId} />}

      <h3 className="section-title">Historial contractual</h3>
      <table className="table">
        <thead>
          <tr>
            <th>Contrato</th>
            {!employeeFilter && <th>Colaborador</th>}
            <th>Posición</th>
            <th>Centro de costo</th>
            <th>Período de vigencia</th>
            <th>Estado</th>
            <th>Motivo</th>
            <th>Documento</th>
            <th>Acciones</th>
          </tr>
        </thead>
        <tbody>
          {contracts.map((c) => {
            const v = AGREEMENT_VALIDITY[c.validity ?? ''] ?? { label: c.isActive ? 'Activo' : 'Inactivo', badge: c.isActive ? 'active' : 'inactive' };
            const doc = c.generatedDocuments?.find((d) => d.status === 'GENERATED');
            return (
              <tr key={c.id}>
                <td>
                  <strong>N° {c.contractNumber}</strong>
                  <div className="hint">
                    {c.contractType?.name ?? '-'} · {c.laborRegime?.name ?? '-'} · {c.staffCategory?.name ?? '-'}
                  </div>
                </td>
                {!employeeFilter && <td>{employeeName(c)}</td>}
                <td>{c.position?.title}</td>
                <td>
                  {c.costCenter ? (
                    `${c.costCenter.code} — ${c.costCenter.name}`
                  ) : (
                    <span className="legacy-debt">Sin centro de costo (histórico)</span>
                  )}
                </td>
                <td className="period-cell">
                  {periodLabel(c.startDate, c.endDate)}
                  <div className="hint">
                    Desde {fmtDay(c.startDate)} · Hasta {c.endDate ? fmtDay(c.endDate) : 'sin término'}
                  </div>
                </td>
                <td>
                  <span className={`badge ${v.badge}`}>{v.label}</span>
                </td>
                <td>{c.eventReason ? `${c.eventReason.eventType?.name ?? ''} · ${c.eventReason.name}` : <span className="hint">Sin motivo registrado</span>}</td>
                <td>{doc ? doc.documentNumber : <span className="hint">Sin emitir</span>}</td>
                <td className="row-actions contract-actions">
                  <button onClick={() => startView(c)}>Ver</button>
                  {canManage && <button onClick={() => startEdit(c)}>Editar</button>}
                  <button className="btn-with-icon" title="Documento: vista previa, emisión, ver / imprimir / PDF" onClick={() => setDocumentContract(c)}>
                    <Icon name="file" size={16} /> Documento
                  </button>
                  <button className="btn-with-icon" title="Anexos de contrato" onClick={() => setAnnexContract(c)}>
                    <Icon name="paperclip" size={16} /> Anexos{c._count?.annexes ? ` (${c._count.annexes})` : ''}
                  </button>
                  {canManage && (
                    <button className="danger-btn" disabled={deletingId === c.id} onClick={() => handleDelete(c)}>
                      {deletingId === c.id ? 'Eliminando...' : 'Eliminar'}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
          {contracts.length === 0 && (
            <tr>
              <td colSpan={employeeFilter ? 8 : 9} className="empty">
                Sin contratos registrados.
              </td>
            </tr>
          )}
        </tbody>
      </table>

      {documentContract && (
        <Modal
          title={`Documento del contrato N° ${documentContract.contractNumber}`}
          subtitle={employeeName(documentContract)}
          icon="file"
          onClose={() => setDocumentContract(null)}
        >
          <ContractDocumentPanel contract={documentContract} canManage={canManage} onChange={refreshDocumentContract} />
        </Modal>
      )}

      {annexContract && (
        <Modal
          title={`Anexos de contrato N° ${annexContract.contractNumber}`}
          subtitle={employeeName(annexContract)}
          icon="paperclip"
          onClose={() => {
            setAnnexContract(null);
            loadContracts().catch(() => {});
          }}
        >
          <ContractAnnexesMaintainer contract={annexContract} canManage={canManage} />
        </Modal>
      )}
    </div>
  );
}
