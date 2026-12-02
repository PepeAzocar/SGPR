import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth, type AuthUser } from '../auth/AuthContext';
import { Icon } from '../components/Icon';
import type { Employee, Leave, PayrollPeriod } from '../api/types';
import { HOME_LEVEL_1, HOME_LEVEL_2, HOME_LEVEL_3, visibleHomeModules, type HomeModule } from '../navigation/homeModules';
import { todayCivil } from '../lib/datetime';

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

/** UI-01: indicador existente del panel (mismos datos de siempre, sin consultas nuevas). */
function Stat({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="bento-stat">
      <span className="bento-stat-label">{label}</span>
      <strong className="bento-stat-value">{value}</strong>
      <span className="bento-stat-detail">{detail}</span>
    </div>
  );
}

function Tile({ module, level, children }: { module: HomeModule; level: 1 | 2 | 3; children?: ReactNode }) {
  return (
    <article className={`bento-tile l${level} k-${module.key}`} aria-label={module.title}>
      <header className="bento-head">
        <span className="bento-icon"><Icon name={module.icon} size={level === 3 ? 18 : 22} /></span>
        <div className="bento-title">
          <h3>{module.title}</h3>
          <p>{module.description}</p>
        </div>
      </header>
      {children && <div className="bento-stats">{children}</div>}
      <div className="bento-links">
        {module.shortcuts.map((x) => x.pending ? (
          <span key={x.label} className="bento-link pending" title="Funcionalidad aún no disponible">{x.label}<span className="nav-tag">Pronto</span></span>
        ) : (
          <Link key={x.to} to={x.to} className="bento-link">{x.label}<Icon name="arrow" size={14} /></Link>
        ))}
      </div>
    </article>
  );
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
  const today = todayCivil();
  const current = leaves?.filter((l) => l.status === 'APPROVED' && l.startDate.slice(0, 10) <= today && l.endDate.slice(0, 10) >= today);
  const sick = leaves?.filter((l) => l.type === 'SICK_LEAVE' && l.status !== 'REJECTED').length;
  const sortedPeriods = [...(periods ?? [])].sort((a, b) => b.year - a.year || b.month - a.month);
  const openPeriod = sortedPeriods.find((p) => p.status === 'OPEN');
  const lastPeriod = openPeriod ?? sortedPeriods[0];

  const activity = [
    ...(leaves ?? []).map((l) => ({ id: `l-${l.id}`, at: l.createdAt ?? l.startDate, icon: 'calendar', title: `${LEAVE_TYPE[l.type]} · ${l.days} día(s)`, who: [l.employee?.firstName, l.employee?.lastName].filter(Boolean).join(' '), status: l.status, to: '/leaves' })),
    ...(work ?? []).map((w) => ({ id: `w-${w.id}`, at: w.createdAt ?? w.workDate, icon: 'clock', title: `${w.type === 'OVERTIME' ? 'Hora extra' : 'Extensión horaria'} · ${Math.floor(w.minutes / 60)}h ${w.minutes % 60}m`, who: [w.firstName, w.lastName].filter(Boolean).join(' '), status: w.status, to: `/work-requests?tipo=${w.type}` })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 6);

  const dash = loading ? '…' : '—';
  const level1 = visibleHomeModules(HOME_LEVEL_1, user);
  const level2 = visibleHomeModules(HOME_LEVEL_2, user);
  const level3 = visibleHomeModules(HOME_LEVEL_3, user);

  const stats: Record<string, ReactNode> = {
    people: <Stat label="Colaboradores activos" value={active == null ? dash : String(active)} detail={employees ? `${employees.length} registrados · ${onLeave ?? 0} con licencia` : 'Sin datos'} />,
    payroll: <Stat label="Nómina" value={lastPeriod ? periodName(lastPeriod) : dash} detail={lastPeriod ? `Período ${PERIOD_STATUS[lastPeriod.status].toLowerCase()}` : 'Sin períodos registrados'} />,
    attendance: (
      <>
        <Stat label="Solicitudes pendientes" value={pendingTotal == null ? dash : String(pendingTotal)} detail={pendingTotal == null ? 'Sin datos' : `${pendingLeaves ?? 0} ausencias · ${pendingWork ?? 0} de jornada`} />
        <Stat label="Ausencias en curso" value={current == null ? dash : String(current.length)} detail={leaves ? `${sick ?? 0} licencias médicas registradas` : 'Sin datos'} />
      </>
    ),
  };

  return (
    <div className="dashboard bento">
      <div className="dashboard-hero">
        <div>
          <span className="eyebrow">Panel de administración</span>
          <h1>Bienvenido a GPR</h1>
          <p>Accesos por módulo según su perfil, con la información registrada en el sistema.</p>
        </div>
        <div className="hero-side">
          <div className="hero-date"><Icon name="calendar" /> {new Date().toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div>
          <Link to="/portal" className="hero-link"><Icon name="portal" size={16} /> Portal del Colaborador</Link>
        </div>
      </div>

      {level1.length > 0 && (
        <section className="bento-level" aria-labelledby="bento-l1">
          <h2 id="bento-l1" className="bento-level-title">Módulos principales</h2>
          <div className="bento-grid l1">
            {level1.map((m) => <Tile key={m.key} module={m} level={1}>{stats[m.key]}</Tile>)}
          </div>
        </section>
      )}

      {level2.length > 0 && (
        <section className="bento-level" aria-labelledby="bento-l2">
          <h2 id="bento-l2" className="bento-level-title">Operación y control</h2>
          <div className="bento-grid l2">
            {level2.map((m) => <Tile key={m.key} module={m} level={2}>{stats[m.key]}</Tile>)}
          </div>
        </section>
      )}

      {level3.length > 0 && (
        <section className="bento-level" aria-labelledby="bento-l3">
          <h2 id="bento-l3" className="bento-level-title">Administración del sistema</h2>
          <div className="bento-grid l3">
            {level3.map((m) => <Tile key={m.key} module={m} level={3} />)}
          </div>
        </section>
      )}

      <div className="dashboard-grid">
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
      </div>
    </div>
  );
}
