import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth, type AuthUser } from '../auth/AuthContext';
import { Icon } from '../components/Icon';
import type { Employee, Leave, PayrollPeriod } from '../api/types';

type LeaveRow = Leave & { createdAt?: string };
type WorkRow = { id: string; type: 'OVERTIME' | 'SCHEDULE_EXTENSION'; status: string; workDate: string; minutes: number; createdAt?: string; firstName?: string; lastName?: string };

const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const PERIOD_STATUS: Record<PayrollPeriod['status'], string> = { OPEN: 'Abierto', CALCULATED: 'Calculado', CLOSED: 'Cerrado', PAID: 'Pagado' };
const LEAVE_TYPE: Record<Leave['type'], string> = { VACATION: 'Vacaciones', SICK_LEAVE: 'Licencia médica', PARENTAL: 'Permiso parental', UNPAID: 'Permiso sin goce', OTHER: 'Otro permiso' };
const REQUEST_STATUS: Record<string, string> = { PENDING: 'Pendiente', APPROVED: 'Aprobada', REJECTED: 'Rechazada' };

function can(user: AuthUser | null, permission: string): boolean {
  if (user?.role === 'ADMIN') return true;
  // RRHH legado conserva las consultas que el backend le permite (rutas ADMIN/RRHH).
  if (user?.role === 'RRHH' && !user.accessRoles?.length) return permission.endsWith('.view') && !permission.startsWith('security.');
  return (user?.permissions ?? []).includes(permission);
}

function load<T>(path: string, enabled: boolean): Promise<T | null> {
  return enabled ? api.get<T>(path).catch(() => null) : Promise.resolve(null);
}

function periodName(p: PayrollPeriod) {
  return `${MONTHS[p.month - 1] ?? p.month} ${p.year}`;
}

function dateOnly(value: string) {
  return new Date(value).toLocaleDateString('es-CL', { timeZone: 'UTC' });
}

function Kpi({ icon, tone, label, value, detail, to }: { icon: string; tone: string; label: string; value: string; detail: string; to?: string }) {
  const body = (
    <>
      <div className={`kpi-icon ${tone}`}><Icon name={icon} size={22} /></div>
      <div className="kpi-body">
        <span className="kpi-label">{label}</span>
        <strong className="kpi-value">{value}</strong>
        <span className="kpi-detail">{detail}</span>
      </div>
    </>
  );
  return to ? <Link to={to} className="kpi-card">{body}</Link> : <div className="kpi-card">{body}</div>;
}

export function DashboardPage() {
  const { user } = useAuth();
  const [employees, setEmployees] = useState<Employee[] | null>(null);
  const [leaves, setLeaves] = useState<LeaveRow[] | null>(null);
  const [work, setWork] = useState<WorkRow[] | null>(null);
  const [periods, setPeriods] = useState<PayrollPeriod[] | null>(null);
  const [loading, setLoading] = useState(true);

  const people = can(user, 'people.view');
  const payroll = can(user, 'payroll.view');

  useEffect(() => {
    Promise.all([
      load<Employee[]>('/employees', people),
      load<LeaveRow[]>('/leaves', people),
      load<WorkRow[]>('/work-requests', people),
      load<PayrollPeriod[]>('/payroll-periods', payroll),
    ]).then(([e, l, w, p]) => {
      setEmployees(e); setLeaves(l); setWork(w); setPeriods(p); setLoading(false);
    });
  }, [people, payroll]);

  const active = employees?.filter((e) => e.status === 'ACTIVE').length;
  const onLeave = employees?.filter((e) => e.status === 'ON_LEAVE').length;
  const pendingLeaves = leaves?.filter((l) => l.status === 'PENDING').length;
  const pendingWork = work?.filter((w) => w.status === 'PENDING').length;
  const pendingTotal = pendingLeaves == null && pendingWork == null ? null : (pendingLeaves ?? 0) + (pendingWork ?? 0);
  const today = new Date().toISOString().slice(0, 10);
  const current = leaves?.filter((l) => l.status === 'APPROVED' && l.startDate.slice(0, 10) <= today && l.endDate.slice(0, 10) >= today);
  const sick = leaves?.filter((l) => l.type === 'SICK_LEAVE' && l.status !== 'REJECTED').length;
  const sortedPeriods = [...(periods ?? [])].sort((a, b) => b.year - a.year || b.month - a.month);
  const openPeriod = sortedPeriods.find((p) => p.status === 'OPEN');
  const lastPeriod = openPeriod ?? sortedPeriods[0];

  const activity = [
    ...(leaves ?? []).map((l) => ({ id: `l-${l.id}`, at: l.createdAt ?? l.startDate, icon: 'calendar', title: `${LEAVE_TYPE[l.type]} · ${l.days} día(s)`, who: [l.employee?.firstName, l.employee?.lastName].filter(Boolean).join(' '), status: l.status, to: '/leaves' })),
    ...(work ?? []).map((w) => ({ id: `w-${w.id}`, at: w.createdAt ?? w.workDate, icon: 'clock', title: `${w.type === 'OVERTIME' ? 'Hora extra' : 'Extensión horaria'} · ${Math.floor(w.minutes / 60)}h ${w.minutes % 60}m`, who: [w.firstName, w.lastName].filter(Boolean).join(' '), status: w.status, to: `/work-requests?tipo=${w.type}` })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 6);

  const shortcuts = [
    { to: '/employees', label: 'Ficha Persona', icon: 'people', ok: people },
    { to: '/contracts', label: 'Contratos', icon: 'file', ok: people },
    { to: '/leaves', label: 'Ausencias', icon: 'calendar', ok: people },
    { to: '/work-requests?tipo=OVERTIME', label: 'Reg. Hrs. Extras', icon: 'clock', ok: people },
    { to: '/earnings-imputation', label: 'Ingreso de Haberes', icon: 'wallet', ok: can(user, 'payroll.manage') },
    { to: '/calculation-process', label: 'Proceso de cálculo', icon: 'payroll', ok: can(user, 'payroll.manage') },
    { to: '/payslip-lookup', label: 'Recibos de liquidación', icon: 'file', ok: payroll },
    { to: '/portal', label: 'Portal del Colaborador', icon: 'portal', ok: true },
  ].filter((s) => s.ok);

  const dash = loading ? '…' : '—';

  return (
    <div className="dashboard">
      <div className="dashboard-hero">
        <div>
          <span className="eyebrow">Panel de administración</span>
          <h1>Bienvenido a GPR</h1>
          <p>Resumen de personas, solicitudes y nómina con la información registrada en el sistema.</p>
        </div>
        <div className="hero-date"><Icon name="calendar" /> {new Date().toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div>
      </div>

      <div className="kpi-grid">
        <Kpi icon="people" tone="blue" label="Colaboradores activos" value={active == null ? dash : String(active)}
          detail={employees ? `${employees.length} registrados · ${onLeave ?? 0} con licencia` : 'Sin datos'} to={people ? '/employees' : undefined} />
        <Kpi icon="alert" tone="amber" label="Solicitudes pendientes" value={pendingTotal == null ? dash : String(pendingTotal)}
          detail={pendingTotal == null ? 'Sin datos' : `${pendingLeaves ?? 0} ausencias · ${pendingWork ?? 0} de jornada`} to={people ? '/leaves' : undefined} />
        <Kpi icon="calendar" tone="teal" label="Ausencias en curso" value={current == null ? dash : String(current.length)}
          detail={leaves ? `${sick ?? 0} licencias médicas registradas` : 'Sin datos'} to={people ? '/leaves' : undefined} />
        <Kpi icon="payroll" tone="violet" label="Nómina" value={lastPeriod ? periodName(lastPeriod) : dash}
          detail={lastPeriod ? `Período ${PERIOD_STATUS[lastPeriod.status].toLowerCase()}` : 'Sin períodos registrados'} to={payroll ? '/payroll-periods' : undefined} />
      </div>

      <div className="dashboard-grid">
        <section className="panel">
          <header className="panel-header"><h3>Accesos rápidos</h3></header>
          <div className="shortcut-grid">
            {shortcuts.map((s) => (
              <Link key={s.to} to={s.to} className="shortcut"><span className="shortcut-icon"><Icon name={s.icon} size={20} /></span>{s.label}</Link>
            ))}
          </div>
        </section>

        <section className="panel">
          <header className="panel-header"><h3>Últimas actividades</h3></header>
          {activity.length === 0 ? (
            <p className="empty-state">{loading ? 'Cargando…' : 'Sin actividad registrada.'}</p>
          ) : (
            <ul className="activity-list">
              {activity.map((a) => (
                <li key={a.id}>
                  <Link to={a.to}>
                    <span className="activity-icon"><Icon name={a.icon} /></span>
                    <span className="activity-text"><strong>{a.title}</strong><span>{a.who || 'Colaborador'} · {dateOnly(a.at)}</span></span>
                    <span className={`status-pill ${a.status.toLowerCase()}`}>{REQUEST_STATUS[a.status] ?? a.status}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel">
          <header className="panel-header"><h3>Estado de nómina</h3>{payroll && <Link to="/payroll-periods">Ver todo</Link>}</header>
          {sortedPeriods.length === 0 ? (
            <p className="empty-state">{loading ? 'Cargando…' : 'Sin datos de nómina.'}</p>
          ) : (
            <ul className="period-list">
              {sortedPeriods.slice(0, 5).map((p) => (
                <li key={p.id}><span>{periodName(p)}</span><span className={`status-pill ${p.status.toLowerCase()}`}>{PERIOD_STATUS[p.status]}</span></li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel">
          <header className="panel-header"><h3>Personas y ausencias</h3></header>
          <ul className="metric-list">
            <li><span>Colaboradores registrados</span><strong>{employees?.length ?? dash}</strong></li>
            <li><span>Con licencia o ausencia</span><strong>{onLeave ?? dash}</strong></li>
            <li><span>Ausencias pendientes</span><strong>{pendingLeaves ?? dash}</strong></li>
            <li><span>Horas extra / extensiones pendientes</span><strong>{pendingWork ?? dash}</strong></li>
            <li><span>Saldo de vacaciones</span><strong className="muted">Sin datos</strong></li>
          </ul>
        </section>
      </div>
    </div>
  );
}
