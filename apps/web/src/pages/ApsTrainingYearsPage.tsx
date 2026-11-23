import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import type { ApsEmployeeTrainingYear, ApsTrainingActivity, EmployeeApsTraining } from '../api/types';
import { PersonField } from '../components/PersonSearch';
import { ActForm, emptyAct, isActComplete, type Act } from '../components/aps/ActForm';

function fmtDate(v?: string | null): string {
  return v ? new Date(v).toLocaleDateString('es-CL') : '-';
}

function employeeName(e?: { firstName: string; lastName: string; secondLastName?: string | null }): string {
  return e ? `${e.firstName} ${e.lastName}${e.secondLastName ? ' ' + e.secondLastName : ''}` : '-';
}

const num = (v?: string | null) => (v === null || v === undefined ? '-' : Number(v).toLocaleString('es-CL'));
const CALC: Record<string, string> = { SIN_CALCULO: 'Sin cálculo', CALCULADO: 'Calculado', PENDIENTE: 'Pendiente', NO_COMPUTABLE: 'No computable' };
const STATUS: Record<string, string> = { REGISTERED: 'Registrado', IN_PROGRESS: 'Validado técnicamente', RECOGNIZED: 'Reconocido', REJECTED: 'Rechazado', APPROVED: 'Aprobado', FAILED: 'Reprobado' };

const emptyYearForm = { employeeId: '', year: String(new Date().getFullYear()) };
const emptyTrainingForm = { trainingActivityId: '', registrationDate: '', careerYear: String(new Date().getFullYear()), finalGrade: '', attendancePercentage: '' };

/**
 * APS-01 — Registro de Capacitación APS (Ley 19.378, DS 1.889).
 * El operador registra el antecedente (curso, fecha, nota y asistencia). El puntaje lo calcula el motor; la validación técnica
 * la hace el Responsable Técnico y el reconocimiento el Responsable de Carrera (personas distintas). El libro anual
 * (art. 54, con traslado de excedentes) lo asienta el motor. Nada se elimina físicamente: se anula con motivo.
 */
export function ApsTrainingYearsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const personFilter = searchParams.get('employeeId') ?? '';
  const [years, setYears] = useState<ApsEmployeeTrainingYear[]>([]);
  const [activities, setActivities] = useState<ApsTrainingActivity[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState(emptyYearForm);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<ApsEmployeeTrainingYear | null>(null);
  const [showAddTraining, setShowAddTraining] = useState(false);
  const [trainingForm, setTrainingForm] = useState(emptyTrainingForm);
  const [act, setAct] = useState<Act>(emptyAct);
  const [recognizing, setRecognizing] = useState<string | null>(null);

  async function loadList() {
    setYears(await api.get<ApsEmployeeTrainingYear[]>(`/aps-employee-training-years${personFilter ? `?employeeId=${encodeURIComponent(personFilter)}` : ''}`));
  }
  async function loadDetail(id: string) {
    setSelected(await api.get<ApsEmployeeTrainingYear>(`/aps-employee-training-years/${id}`));
  }

  useEffect(() => {
    Promise.all([loadList(), api.get<ApsTrainingActivity[]>('/aps-training-activities').then(setActivities)])
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Error al cargar'));
    if (personFilter) setForm((f) => ({ ...f, employeeId: f.employeeId || personFilter }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [personFilter]);

  useEffect(() => {
    if (selectedId) loadDetail(selectedId).catch((err) => setError(err instanceof ApiError ? err.message : 'Error al cargar el control anual'));
    else setSelected(null);
  }, [selectedId]);

  async function run(fn: () => Promise<unknown>, ok: string) {
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(ok);
      await loadList();
      if (selectedId) await loadDetail(selectedId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Operación no realizada');
    }
  }

  function askReason(question: string) {
    const reason = window.prompt(`${question}\nIndique el motivo (mínimo 10 caracteres):`);
    if (reason === null) return null;
    if (reason.trim().length < 10) { setError('El motivo debe tener al menos 10 caracteres'); return null; }
    return reason.trim();
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      const created = await api.post<ApsEmployeeTrainingYear>('/aps-employee-training-years', { employeeId: form.employeeId, year: Number(form.year) });
      setForm(emptyYearForm);
      setShowCreate(false);
      setSelectedId(created.id);
    }, 'Control anual abierto. El tope anual y el libro los aplica el motor.');
  }

  function handleVoidYear(y: ApsEmployeeTrainingYear) {
    const reason = askReason(`Anular el control ${y.year} de ${employeeName(y.employee)} (se conserva en el historial).`);
    if (!reason) return;
    void run(async () => {
      await api.post(`/aps-employee-training-years/${y.id}/void`, { reason });
      if (selectedId === y.id) setSelectedId(null);
    }, 'Control anual anulado (no se borra).');
  }

  async function handleAddTraining(e: FormEvent) {
    e.preventDefault();
    if (!selectedId) return;
    await run(async () => {
      await api.post(`/aps-employee-training-years/${selectedId}/trainings`, {
        trainingActivityId: trainingForm.trainingActivityId,
        registrationDate: trainingForm.registrationDate,
        careerYear: Number(trainingForm.careerYear),
        ...(trainingForm.finalGrade ? { finalGrade: Number(trainingForm.finalGrade.replace(',', '.')) } : {}),
        ...(trainingForm.attendancePercentage ? { attendancePercentage: Number(trainingForm.attendancePercentage.replace(',', '.')) } : {}),
      });
      setTrainingForm(emptyTrainingForm);
      setShowAddTraining(false);
    }, 'Antecedente registrado. Requiere validación técnica de otra persona para calcular su puntaje.');
  }

  function handleVoidTraining(t: EmployeeApsTraining) {
    if (!selectedId) return;
    const reason = askReason(`Anular el curso «${t.trainingActivity?.name ?? ''}».`);
    if (!reason) return;
    void run(() => api.post(`/aps-employee-training-years/${selectedId}/trainings/${t.id}/void`, { reason }), 'Curso anulado (se conserva en el historial).');
  }

  function handleReject(t: EmployeeApsTraining) {
    const reason = askReason(`Rechazar el antecedente «${t.trainingActivity?.name ?? ''}».`);
    if (!reason) return;
    void run(() => api.post(`/aps-career/trainings/${t.id}/reject`, { reason }), 'Antecedente rechazado.');
  }

  const activityValidated = (id: string) => activities.find((a) => a.id === id)?.status === 'VALIDADA';
  const trainings = selected?.trainings ?? [];

  return (
    <div>
      <h1>Registro de Capacitación APS</h1>
      <p className="hint">
        Ley 19.378 / DS 1.889: el operador registra el curso, la nota y la asistencia; el puntaje lo calcula el sistema (arts. 45, 51 a 53)
        con parámetros aprobados. Validar y reconocer lo hacen personas distintas. El libro anual (art. 54) aplica el tope de 150 puntos y
        traslada el excedente al año siguiente. Nada se elimina: se anula con motivo.
      </p>
      {error && <p className="error">{error}</p>}
      {notice && <p className="hint">{notice}</p>}
      {personFilter && (
        <p className="hint">
          Mostrando solo los controles de la persona seleccionada en la ficha.{' '}
          <button type="button" className="secondary" onClick={() => setSearchParams((p) => { p.delete('employeeId'); return p; })}>Ver todos</button>
        </p>
      )}

      <div className="page-header">
        <button onClick={() => setShowCreate((v) => !v)}>{showCreate ? 'Cancelar' : 'Nuevo control anual'}</button>
      </div>

      {showCreate && (
        <form className="card form-grid" onSubmit={handleCreate}>
          <label>
            Funcionario
            <PersonField value={form.employeeId} onChange={(e) => setForm({ ...form, employeeId: e.target.value })} required />
          </label>
          <label>
            Año
            <input type="number" value={form.year} onChange={(e) => setForm({ ...form, year: e.target.value })} required />
          </label>
          <div className="form-actions">
            <button type="submit">Abrir control anual</button>
          </div>
        </form>
      )}

      <table className="table">
        <thead>
          <tr>
            <th>Funcionario</th><th>Año</th><th>Generado</th><th>Trasladado</th><th>Computable</th><th>Excedente pendiente</th><th>Acumulado carrera</th><th>Libro</th><th>Acciones</th>
          </tr>
        </thead>
        <tbody>
          {years.map((y) => (
            <tr key={y.id} style={{ background: y.id === selectedId ? '#eef2ff' : undefined }}>
              <td>{employeeName(y.employee)}</td>
              <td>{y.year}</td>
              <td>{num(y.earnedPoints)}</td>
              <td>{num(y.carriedInPoints)}</td>
              <td>{num(y.computablePoints)}</td>
              <td>{num(y.pendingExcessPoints)}{Number(y.blockedPoints ?? 0) > 0 ? ` (+${num(y.blockedPoints)} retenido PVJ-07)` : ''}</td>
              <td>{num(y.careerAccumulatedPoints)}</td>
              <td>{y.ledgerVersion ? `v${y.ledgerVersion}` : 'Sin asiento'}</td>
              <td className="row-actions">
                <button onClick={() => setSelectedId(y.id === selectedId ? null : y.id)}>{y.id === selectedId ? 'Cerrar vista' : 'Ver detalle'}</button>
                <button className="danger-btn" onClick={() => handleVoidYear(y)}>Anular</button>
              </td>
            </tr>
          ))}
          {years.length === 0 && (
            <tr><td colSpan={9} className="empty">Sin controles anuales registrados.</td></tr>
          )}
        </tbody>
      </table>

      {selected && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Capacitación {selected.year} — {employeeName(selected.employee)}</h2>

          <div className="page-header">
            <h3 style={{ margin: 0 }}>Cursos tomados este año</h3>
            <button onClick={() => setShowAddTraining((v) => !v)}>{showAddTraining ? 'Cancelar' : 'Agregar curso'}</button>
          </div>

          {showAddTraining && (
            <form className="form-grid" onSubmit={handleAddTraining}>
              <label>
                Curso
                <select value={trainingForm.trainingActivityId} onChange={(e) => setTrainingForm({ ...trainingForm, trainingActivityId: e.target.value })} required>
                  <option value="">Seleccionar...</option>
                  {activities.map((a) => (
                    <option key={a.id} value={a.id}>{a.name} ({a.pedagogicalHours} h){a.status === 'VALIDADA' ? '' : ' — sin validar'}</option>
                  ))}
                </select>
              </label>
              <label>
                Fecha de inscripción
                <input type="date" value={trainingForm.registrationDate} onChange={(e) => setTrainingForm({ ...trainingForm, registrationDate: e.target.value })} required />
              </label>
              <label>
                Año de carrera
                <input type="number" value={trainingForm.careerYear} onChange={(e) => setTrainingForm({ ...trainingForm, careerYear: e.target.value })} required />
              </label>
              <label>
                Nota final (1,0 a 7,0)
                <input inputMode="decimal" value={trainingForm.finalGrade} onChange={(e) => setTrainingForm({ ...trainingForm, finalGrade: e.target.value })} placeholder="Ej.: 6,5" />
                <span className="hint">Sin nota final el curso no es computable (art. 45 c).</span>
              </label>
              <label>
                Asistencia (%)
                <input inputMode="decimal" value={trainingForm.attendancePercentage} onChange={(e) => setTrainingForm({ ...trainingForm, attendancePercentage: e.target.value })} placeholder="Ej.: 90" />
              </label>
              <div className="form-actions">
                <button type="submit">Registrar antecedente</button>
              </div>
            </form>
          )}

          <table className="table">
            <thead>
              <tr>
                <th>Curso</th><th>Inscripción</th><th>Asistencia</th><th>Nota</th><th>Cálculo</th><th>Puntaje calculado</th><th>Puntaje reconocido</th><th>Estado</th><th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {trainings.map((t) => (
                <tr key={t.id}>
                  <td>
                    {t.trainingActivity?.name}
                    {!activityValidated(t.trainingActivityId) && <div className="hint">Actividad sin validación técnica</div>}
                  </td>
                  <td>{fmtDate(t.registrationDate)}</td>
                  <td>{t.attendancePercentage ?? '-'}</td>
                  <td>{t.finalGrade ?? '-'}</td>
                  <td>
                    {CALC[t.calcStatus ?? 'SIN_CALCULO']}
                    {(t.calcReasons ?? []).length > 0 && <div className="hint">{(t.calcReasons ?? []).join(' · ')}</div>}
                  </td>
                  <td>{num(t.calculatedPoints)}</td>
                  <td>{num(t.recognizedPoints)}{t.recognitionResolution ? <div className="hint">{t.recognitionResolution}</div> : null}</td>
                  <td>
                    {STATUS[t.status] ?? t.status}
                    {t.rejectionReason && <div className="hint">{t.rejectionReason}</div>}
                  </td>
                  <td className="row-actions">
                    {t.status !== 'RECOGNIZED' && t.status !== 'REJECTED' && !t.technicalValidatedBy && (
                      <button type="button" onClick={() => void run(() => api.post(`/aps-career/trainings/${t.id}/validate`), 'Validación técnica registrada y puntaje calculado por el motor.')}>Validar técnicamente</button>
                    )}
                    {t.status !== 'RECOGNIZED' && t.status !== 'REJECTED' && (
                      <button type="button" className="secondary" onClick={() => void run(() => api.post(`/aps-career/trainings/${t.id}/calculate`), 'Cálculo actualizado con los parámetros aprobados vigentes.')}>Recalcular</button>
                    )}
                    {t.calcStatus === 'CALCULADO' && t.status !== 'RECOGNIZED' && (
                      <button type="button" onClick={() => setRecognizing(recognizing === t.id ? null : t.id)}>{recognizing === t.id ? 'Cancelar' : 'Reconocer'}</button>
                    )}
                    {t.status !== 'RECOGNIZED' && t.status !== 'REJECTED' && (
                      <button type="button" className="secondary" onClick={() => handleReject(t)}>Rechazar</button>
                    )}
                    {t.status !== 'RECOGNIZED' && <button type="button" className="danger-btn" onClick={() => handleVoidTraining(t)}>Anular</button>}
                  </td>
                </tr>
              ))}
              {trainings.length === 0 && (
                <tr><td colSpan={9} className="empty">Sin cursos registrados este año.</td></tr>
              )}
            </tbody>
          </table>

          {recognizing && (
            <div className="card">
              <h3 style={{ marginTop: 0 }}>Reconocer el puntaje calculado</h3>
              <p className="hint">El puntaje reconocido es el calculado por el motor; no se puede modificar. Registre el acto de reconocimiento.</p>
              <ActForm value={act} onChange={setAct} />
              <div className="form-actions">
                <button type="button" disabled={!isActComplete(act)} onClick={() => void run(async () => {
                  await api.post(`/aps-career/trainings/${recognizing}/recognize`, act);
                  setRecognizing(null);
                  setAct(emptyAct);
                }, 'Puntaje reconocido; el libro anual se asentó de nuevo.')}>Reconocer</button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
