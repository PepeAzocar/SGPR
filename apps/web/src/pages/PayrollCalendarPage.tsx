import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import type { LaborRegime, LegalEntity, PayrollCalendar, PayrollPeriod } from '../api/types';

const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

/** Hoy en America/Santiago (zona horaria de operación de la nómina). */
export function todayChile(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
}

export const fmtDay = (v: string) => `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}`;

/** Estado de una ventana respecto de hoy: abierta, próxima o cerrada. */
export function WindowBadge({ from, to, today, label }: { from: string; to: string; today: string; label?: string }) {
  const f = from.slice(0, 10);
  const t = to.slice(0, 10);
  const state = today < f ? { label: 'Próxima', badge: 'open' } : today > t ? { label: 'Cerrada', badge: 'inactive' } : { label: 'Abierta', badge: 'active' };
  return (
    <div style={{ whiteSpace: 'nowrap', lineHeight: 1.7 }}>
      {label && <span className="hint">{label}: </span>}
      {fmtDay(f)} → {fmtDay(t)} <span className={`badge ${state.badge}`}>{state.label}</span>
    </div>
  );
}

const periodLabel = (p: Pick<PayrollPeriod, 'month' | 'year'>) => `${MONTHS[p.month - 1]} ${p.year}`;

const emptyForm = {
  legalEntityId: '',
  laborRegimeId: '',
  integrationFrom: '',
  integrationTo: '',
  regularFrom: '',
  regularTo: '',
  correctionFrom: '',
  correctionTo: '',
  notes: '',
};

const WINDOWS: Array<{ label: string; from: keyof typeof emptyForm; to: keyof typeof emptyForm; hint: string }> = [
  { label: 'Integración de novedades', from: 'integrationFrom', to: 'integrationTo', hint: 'Recepción de novedades de Gestión de Personas e imputaciones.' },
  { label: 'Cálculo de nómina regular', from: 'regularFrom', to: 'regularTo', hint: 'Cálculo y recálculo de la nómina regular.' },
  { label: 'Nómina de corrección', from: 'correctionFrom', to: 'correctionTo', hint: 'Correcciones posteriores al cierre de la regular.' },
];

/**
 * Programación mensual de nómina (B3): ventanas de integración, cálculo regular y
 * corrección. La programación común aplica a todos los empleadores y regímenes; una
 * específica prevalece para su empleador y/o régimen. Cada régimen tiene su propio proceso.
 */
export function PayrollCalendarPage() {
  const { user } = useAuth();
  const canWrite = user?.role === 'ADMIN';
  const today = todayChile();
  const [periods, setPeriods] = useState<PayrollPeriod[]>([]);
  const [periodId, setPeriodId] = useState('');
  const [calendars, setCalendars] = useState<PayrollCalendar[]>([]);
  const [entities, setEntities] = useState<LegalEntity[]>([]);
  const [regimes, setRegimes] = useState<LaborRegime[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [newMonth, setNewMonth] = useState(Number(today.slice(5, 7)));
  const [newYear, setNewYear] = useState(Number(today.slice(0, 4)));
  const [error, setError] = useState<string | null>(null);

  async function loadPeriods(select?: string) {
    const list = await api.get<PayrollPeriod[]>('/payroll-periods');
    setPeriods(list);
    const target = select ?? periodId ?? '';
    const chosen = list.find((p) => p.id === target) ?? list.find((p) => p.code === today.slice(0, 7)) ?? list[0];
    setPeriodId(chosen?.id ?? '');
  }

  async function loadCalendars(id = periodId) {
    const list = id ? await api.get<PayrollCalendar[]>(`/payroll-calendars?payrollPeriodId=${id}`) : [];
    // La programación común primero; luego las específicas.
    const rank = (c: PayrollCalendar) => (c.legalEntityId ? 2 : 0) + (c.laborRegimeId ? 1 : 0);
    setCalendars([...list].sort((a, b) => rank(a) - rank(b)));
  }

  useEffect(() => {
    Promise.all([
      loadPeriods(),
      api.get<LegalEntity[]>('/legal-entities').then(setEntities),
      api.get<LaborRegime[]>('/labor-regimes').then((r) => setRegimes(r.filter((x) => x.isActive))),
    ]).catch((err) => setError(err instanceof ApiError ? err.message : 'Error al cargar'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    loadCalendars().catch((err) => setError(err instanceof ApiError ? err.message : 'Error al cargar el calendario'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [periodId]);

  async function createPeriod(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const created = await api.post<PayrollPeriod>('/payroll-periods', { month: newMonth, year: newYear });
      await loadPeriods(created.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo crear el período');
    }
  }

  function startCreate() {
    const period = periods.find((p) => p.id === periodId);
    // Propuesta inicial dentro del mes del período; el operador la ajusta.
    const ym = period ? `${period.year}-${String(period.month).padStart(2, '0')}` : today.slice(0, 7);
    const last = period ? new Date(Date.UTC(period.year, period.month, 0)).toISOString().slice(0, 10) : `${ym}-28`;
    setForm({ ...emptyForm, integrationFrom: `${ym}-01`, integrationTo: `${ym}-20`, regularFrom: `${ym}-15`, regularTo: last, correctionFrom: last, correctionTo: last });
    setEditingId(null);
    setFormOpen(true);
  }

  function startEdit(c: PayrollCalendar) {
    setForm({
      legalEntityId: c.legalEntityId ?? '',
      laborRegimeId: c.laborRegimeId ?? '',
      integrationFrom: c.integrationFrom.slice(0, 10),
      integrationTo: c.integrationTo.slice(0, 10),
      regularFrom: c.regularFrom.slice(0, 10),
      regularTo: c.regularTo.slice(0, 10),
      correctionFrom: c.correctionFrom.slice(0, 10),
      correctionTo: c.correctionTo.slice(0, 10),
      notes: c.notes ?? '',
    });
    setEditingId(c.id);
    setFormOpen(true);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const dates = Object.fromEntries(WINDOWS.flatMap((w) => [[w.from, form[w.from]], [w.to, form[w.to]]]));
    try {
      if (editingId) {
        await api.patch(`/payroll-calendars/${editingId}`, { ...dates, notes: form.notes || undefined });
      } else {
        await api.post('/payroll-calendars', {
          payrollPeriodId: periodId,
          legalEntityId: form.legalEntityId || undefined,
          laborRegimeId: form.laborRegimeId || undefined,
          ...dates,
          notes: form.notes || undefined,
        });
      }
      setFormOpen(false);
      await loadCalendars();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar la programación');
    }
  }

  async function remove(c: PayrollCalendar) {
    if (!window.confirm('¿Eliminar esta programación?')) return;
    setError(null);
    try {
      await api.delete(`/payroll-calendars/${c.id}`);
      await loadCalendars();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo eliminar la programación');
    }
  }

  const scopeLabel = (c: PayrollCalendar) =>
    !c.legalEntityId && !c.laborRegimeId ? 'Común (todos los empleadores y regímenes)' : [c.legalEntity?.name ?? 'Todos los empleadores', c.laborRegime?.name ?? 'todos los regímenes'].join(' · ');

  return (
    <div>
      <div className="page-header">
        <h1>Calendario de nómina</h1>
        {canWrite && periodId && (
          <div className="row-actions">
            <button onClick={formOpen ? () => setFormOpen(false) : startCreate}>{formOpen ? 'Cancelar' : 'Nueva programación'}</button>
          </div>
        )}
      </div>
      <p className="hint">
        Programación mensual con tres ventanas independientes. Las fechas se evalúan en la zona horaria de Chile (hoy: {fmtDay(today)}).
        Cambiar una fecha no reabre procesos cerrados: las operaciones exigen además el estado del proceso.
      </p>
      {error && <p className="error">{error}</p>}

      <div className="contract-filter">
        <label>
          Período de nómina
          <select value={periodId} onChange={(e) => setPeriodId(e.target.value)}>
            {periods.length === 0 && <option value="">Sin períodos</option>}
            {periods.map((p) => (
              <option key={p.id} value={p.id}>
                {periodLabel(p)} ({p.code ?? `${p.year}-${String(p.month).padStart(2, '0')}`})
              </option>
            ))}
          </select>
        </label>
        {canWrite && (
          <form className="row-actions" onSubmit={createPeriod}>
            <select value={newMonth} onChange={(e) => setNewMonth(Number(e.target.value))} aria-label="Mes del nuevo período">
              {MONTHS.map((m, i) => (
                <option key={m} value={i + 1}>{m}</option>
              ))}
            </select>
            <input type="number" min={2000} value={newYear} onChange={(e) => setNewYear(Number(e.target.value))} aria-label="Año del nuevo período" style={{ width: '6rem' }} />
            <button type="submit">Crear período</button>
          </form>
        )}
      </div>

      {formOpen && (
        <form className="card form-grid" onSubmit={submit}>
          <h3 className="person-section-title">{editingId ? 'Modificar programación' : 'Nueva programación'}</h3>
          <label>
            Empleador
            <select value={form.legalEntityId} disabled={!!editingId} onChange={(e) => setForm({ ...form, legalEntityId: e.target.value })}>
              <option value="">Todos (programación común)</option>
              {entities.map((x) => (
                <option key={x.id} value={x.id}>{x.name}</option>
              ))}
            </select>
          </label>
          <label>
            Régimen jurídico
            <select value={form.laborRegimeId} disabled={!!editingId} onChange={(e) => setForm({ ...form, laborRegimeId: e.target.value })}>
              <option value="">Todos (programación común)</option>
              {regimes.map((x) => (
                <option key={x.id} value={x.id}>{x.name}</option>
              ))}
            </select>
          </label>
          {WINDOWS.map((w) => (
            <fieldset key={w.label} className="card" style={{ gridColumn: '1 / -1', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.75rem' }}>
              <legend><strong>{w.label}</strong></legend>
              <span className="hint" style={{ gridColumn: '1 / -1' }}>{w.hint}</span>
              <label>
                Desde
                <input type="date" value={form[w.from]} onChange={(e) => setForm({ ...form, [w.from]: e.target.value })} required />
              </label>
              <label>
                Hasta
                <input type="date" value={form[w.to]} onChange={(e) => setForm({ ...form, [w.to]: e.target.value })} required />
              </label>
            </fieldset>
          ))}
          <label style={{ gridColumn: '1 / -1' }}>
            Notas
            <textarea value={form.notes} maxLength={500} rows={2} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </label>
          <div className="form-actions row-actions">
            <button type="submit">{editingId ? 'Guardar cambios' : 'Guardar'}</button>
            <button type="button" onClick={() => setFormOpen(false)}>Cancelar</button>
          </div>
        </form>
      )}

      <h3 className="section-title">Programación del período</h3>
      <div style={{ overflowX: 'auto' }}>
      <table className="table">
        <thead>
          <tr>
            <th>Ámbito</th>
            <th>Integración de novedades</th>
            <th>Cálculo regular</th>
            <th>Corrección</th>
            <th>Notas</th>
            {canWrite && <th>Acciones</th>}
          </tr>
        </thead>
        <tbody>
          {calendars.length === 0 && (
            <tr>
              <td colSpan={canWrite ? 6 : 5} className="empty">El período no tiene programación: ninguna operación de nómina está habilitada.</td>
            </tr>
          )}
          {calendars.map((c) => (
            <tr key={c.id}>
              <td><strong>{scopeLabel(c)}</strong></td>
              <td><WindowBadge from={c.integrationFrom} to={c.integrationTo} today={today} /></td>
              <td><WindowBadge from={c.regularFrom} to={c.regularTo} today={today} /></td>
              <td><WindowBadge from={c.correctionFrom} to={c.correctionTo} today={today} /></td>
              <td>{c.notes ?? '—'}</td>
              {canWrite && (
                <td className="row-actions">
                  <button onClick={() => startEdit(c)}>Editar</button>
                  <button onClick={() => remove(c)}>Eliminar</button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  );
}
