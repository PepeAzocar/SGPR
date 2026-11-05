import { useEffect, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth, type AuthUser } from '../auth/AuthContext';
import { landingPath } from '../auth/landing';
import { api } from '../api/client';
import { Icon } from './Icon';
import { DOCUMENT_MANAGEMENT, ELECTRONIC_SIGNATURE, type ModuleSection } from '../navigation/documentModules';

interface NavLinkNode {
  type: 'link';
  to: string;
  label: string;
  end?: boolean;
  adminOnly?: boolean;
  permission?: string;
  /** Solo quien tiene explícitamente el permiso (sin compatibilidad legada). */
  strict?: boolean;
  /** Opciones de administración: ADMIN o el permiso RBAC de gestión del área. */
  manage?: string;
  /** Opción aún sin funcionalidad: se muestra deshabilitada, sin inventar pantallas. */
  pending?: boolean;
  /** Inicio administrativo: solo para quien aterriza en el dashboard. */
  dashboard?: boolean;
  icon?: string;
}

interface NavGroupNode {
  type: 'group';
  label: string;
  children: NavNode[];
  permission?: string;
  icon?: string;
}

type NavNode = NavLinkNode | NavGroupNode;

function link(to: string, label: string, opts?: Partial<Omit<NavLinkNode, 'type' | 'to' | 'label'>>): NavLinkNode {
  return { type: 'link', to, label, ...opts };
}

function pending(label: string): NavLinkNode {
  return { type: 'link', to: '', label, pending: true };
}

function group(label: string, children: NavNode[], permission?: string, icon?: string): NavGroupNode {
  return { type: 'group', label, children, permission, icon };
}

const PEOPLE_ADMIN = { adminOnly: true, manage: 'people.manage' };

// GPR-GD / GPR-FE: grupo desplegable con sus opciones; visible con el permiso de consulta del módulo.
function moduleGroup(section: ModuleSection): NavGroupNode {
  return group(section.label, section.options.map((option) => link(option.path, option.label, { permission: section.permission })), section.permission, section.icon);
}
const PAYROLL_ADMIN = { adminOnly: true, manage: 'payroll.manage' };

// Menú principal en cuatro bloques (Gestión de Personas, Nómina, Utilidades, Seguridad).
const menuTree: NavNode[] = [
  link('/', 'Inicio', { end: true, dashboard: true, icon: 'home' }),
  link('/portal', 'Portal del Colaborador', { icon: 'portal' }),
  link('/team-requests', 'Solicitudes de mi equipo', { permission: 'requests.team.review', strict: true, icon: 'team' }),
  group('Gestión de Personas', [
    group('Estructura Organizacional', [
      link('/org-designer', 'Diseñador Organizacional'),
      link('/org-structure', 'Mantenedor de Unidades'),
      link('/cargos', 'Mantenedor de Cargos', PEOPLE_ADMIN),
      link('/cost-centers', 'Mantenedor de Centros de Costos', PAYROLL_ADMIN),
      link('/salary-bands', 'Mantenedor de Bandas Salariales'),
      link('/professions', 'Mantenedor de Profesiones y Especialidades'),
    ]),
    link('/positions', 'Posiciones'),
    pending('Perfil del Colaborador'),
    link('/employees', 'Ficha Persona'),
    link('/contracts', 'Contratos'),
    link('/movements', 'Registro de eventos'),
    pending('Monitor de réplica'),
    group('Licencias Médicas', [
      link('/medical-leaves', 'Registro de licencias', { permission: 'medical_leaves.view', end: true }),
      link('/medical-leaves/economic-control', 'Control Económico y Reembolsos', { permission: 'medical_leaves.economic.view' }),
    ], 'medical_leaves.view'),
    link('/work-requests?tipo=SCHEDULE_EXTENSION', 'Extensiones Horarias'),
    link('/leaves', 'Ausencias'),
    link('/hr-supplemental', 'Antecedentes complementarios'),
    // Ingreso operativo (como Contratos): visible con Gestión de Personas; registrar exige people.manage (API).
    link('/family-group', 'Grupo Familiar'),
    group('Asignación Familiar', [
      link('/family-allowance/import', 'Importación Masiva', PEOPLE_ADMIN),
      link('/family-allowance/control', 'Conciliación y Control', PEOPLE_ADMIN),
    ]),
    link('/work-requests?tipo=OVERTIME', 'Reg. Hrs. Extras'),
    link('/aps-training-years', 'Registro de Capacitación'),
    link('/biennium-control', 'Control de Bienios'),
    link('/unions', 'Sindicatos & Gremios'),
    moduleGroup(DOCUMENT_MANAGEMENT),
    moduleGroup(ELECTRONIC_SIGNATURE),
    // Registro bancario: se accede desde Ficha Persona → Información asociada.
    // La ruta /bank-accounts se conserva para no romper enlaces existentes.
  ], 'people.view', 'people'),
  group('Nómina', [
    link('/concept-master', 'Maestro de conceptos de nómina', PAYROLL_ADMIN),
    link('/target-groups', 'Grupos Objetivo', PAYROLL_ADMIN),
    link('/accumulators', 'Acumuladores', PAYROLL_ADMIN),
    link('/payroll-simulator', 'Simulador de cálculo', PAYROLL_ADMIN),
    link('/payroll-trace', 'Trazabilidad del cálculo', PAYROLL_ADMIN),
    link('/concept-creation', 'Definición técnica de haberes', PAYROLL_ADMIN),
    link('/biennium-factors', 'Factores de bienios', PAYROLL_ADMIN),
    link('/earnings-imputation', 'Ingreso de Haberes', PAYROLL_ADMIN),
    link('/deductions-imputation', 'Ingreso de Dctos', PAYROLL_ADMIN),
    link('/payroll-calendar', 'Calendario de nómina'),
    link('/payroll-processes', 'Procesos de nómina'),
    link('/integration-inbox', 'Bandeja de integración'),
    link('/data-classes', 'Clases de Datos'),
    link('/payroll-periods', 'Control de Nómina'),
    link('/calculation-process', 'Proceso de cálculo', PAYROLL_ADMIN),
    link('/payslip-lookup', 'Recibos de liquidación'),
    link('/previred-file', 'Arch. Previred', PAYROLL_ADMIN),
    pending('Centralización Contable'),
  ], 'payroll.view', 'payroll'),
  group('Utilidades', [
    group('Define compañía', [
      link('/legal-entities', 'Entidades legales', PEOPLE_ADMIN),
      link('/business-units', 'Unidades de negocio', PEOPLE_ADMIN),
      link('/divisions', 'Divisiones', PEOPLE_ADMIN),
      link('/departments', 'Departamentos'),
      link('/position-catalogs', 'Catálogos de posiciones'),
    ]),
    group('Parámetros del sistema', [
      link('/catalogs', 'Catálogos'),
      link('/legal-parameters', 'Parámetros legales'),
      link('/geo-catalogs', 'Catálogos geográficos'),
      link('/union-organizations', 'Sindicatos y Gremios'),
    ]),
    link('/payroll-formulas', 'Def. Proc. Cálculo'),
    link('/contract-documents', 'Matrices de contrato'),
    link('/aps-catalogs', 'Cursos e Institución'),
  ], 'utilities.view', 'tools'),
  group('Seguridad', [
    link('/security/roles', 'Define Roles y perfiles', { permission: 'security.view' }),
    link('/security/users', 'Definición y control de usuarios', { permission: 'security.view' }),
  ], 'security.view', 'shield'),
];

function hasPermission(user: AuthUser | null | undefined, permission?: string): boolean {
  if (!permission) return true;
  if (user?.role === 'ADMIN') return true; // compatibilidad transitoria
  // Mientras un usuario no tenga roles RBAC, conserva el comportamiento histórico.
  if (!user?.accessRoles?.length) return true;
  return user.permissions?.includes(permission) ?? false;
}

function isVisible(node: NavNode, user?: AuthUser | null): boolean {
  if (node.type === 'link') {
    if (node.pending) return true;
    if (node.dashboard) return landingPath(user) === '/';
    if (node.strict) return !!node.permission && (user?.permissions ?? []).includes(node.permission);
    if (node.adminOnly && user?.role !== 'ADMIN' && !(node.manage && (user?.permissions ?? []).includes(node.manage))) return false;
    return hasPermission(user, node.permission);
  }
  if (!hasPermission(user, node.permission)) return false;
  if (user?.role === 'EMPLOYEE' && !user?.accessRoles?.length && ['Gestión de Personas', 'Nómina', 'Utilidades', 'Seguridad'].includes(node.label)) return false;
  return node.children.some((child) => child.type === 'group' ? isVisible(child, user) : !child.pending && isVisible(child, user));
}

function linkIsActive(to: string, pathname: string, search: string, end?: boolean): boolean {
  const [path, query] = to.split('?');
  const pathMatch = end ? pathname === path : pathname === path || pathname.startsWith(path + '/');
  if (!pathMatch) return false;
  return query ? search.includes(query) : true;
}

function findLabel(nodes: NavNode[], pathname: string, search: string): string | null {
  for (const node of nodes) {
    if (node.type === 'link' && !node.pending && linkIsActive(node.to, pathname, search, node.end)) return node.label;
    if (node.type === 'group') {
      const found = findLabel(node.children, pathname, search);
      if (found) return found;
    }
  }
  return null;
}

function NavTree({ nodes, user, depth, openGroups, onToggle }: {
  nodes: NavNode[];
  user?: AuthUser | null;
  depth: number;
  openGroups: Record<string, boolean>;
  onToggle: (label: string) => void;
}) {
  const location = useLocation();
  return (
    <>
      {nodes.map((node) => {
        if (!isVisible(node, user)) return null;
        if (node.type === 'link') {
          if (node.pending) {
            return (
              <span key={node.label} className="nav-item pending" title="Funcionalidad aún no disponible">
                {node.label}<span className="nav-tag">Pronto</span>
              </span>
            );
          }
          const active = linkIsActive(node.to, location.pathname, location.search, node.end);
          return (
            <NavLink key={node.to} to={node.to} end={node.end} className={() => `nav-item ${depth === 0 ? 'top' : ''} ${active ? 'active' : ''}`}>
              {node.icon && <Icon name={node.icon} />}
              <span className="nav-label">{node.label}</span>
            </NavLink>
          );
        }
        const isOpen = openGroups[node.label] ?? depth === 0;
        return (
          <div className={`nav-group depth-${depth}`} key={node.label}>
            <button type="button" className="nav-group-toggle" onClick={() => onToggle(node.label)} aria-expanded={isOpen} title={node.label}>
              {node.icon && <Icon name={node.icon} />}
              <span className="nav-label">{node.label}</span>
              <Icon name="chevron" size={14} className={`chevron ${isOpen ? 'open' : ''}`} />
            </button>
            {isOpen && (
              <div className="nav-group-children">
                <NavTree nodes={node.children} user={user} depth={depth + 1} openGroups={openGroups} onToggle={onToggle} />
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

const ROLE_LABEL: Record<string, string> = {
  SYSTEM_ADMIN: 'Administrador del Sistema',
  HR_OPERATOR: 'Operador RR.HH.',
  PAYROLL_OPERATOR: 'Operador de Nómina',
  PEOPLE_MANAGER: 'Jefatura',
};

function roleLabel(user?: AuthUser | null): string {
  if (!user) return '';
  if (user.accessRoles?.length) return user.accessRoles.map((r) => ROLE_LABEL[r] ?? r).join(' · ');
  return { ADMIN: 'Administrador', RRHH: 'Recursos Humanos', EMPLOYEE: 'Colaborador' }[user.role] ?? user.role;
}

function readFlag(key: string): boolean {
  try { return localStorage.getItem(key) === '1'; } catch { return false; }
}

type Company = { id: string; name: string; status?: string };

export function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [collapsed, setCollapsed] = useState(() => readFlag('gpr_sidebar_collapsed'));
  const [companies, setCompanies] = useState<Company[]>([]);
  const [company, setCompany] = useState(() => { try { return localStorage.getItem('gpr_company') ?? ''; } catch { return ''; } });
  const [pendingCount, setPendingCount] = useState<number | null>(null);

  const permissions = useMemo(() => user?.permissions ?? [], [user]);
  const seesPeople = user?.role === 'ADMIN' || user?.role === 'RRHH' || permissions.includes('people.view');
  const reviewsTeam = permissions.includes('requests.team.review');

  useEffect(() => {
    if (!seesPeople) return;
    api.get<Company[]>('/legal-entities').then(setCompanies).catch(() => setCompanies([]));
  }, [seesPeople]);

  useEffect(() => {
    type Pend = { status: string; managerDecision?: string | null };
    const count = (rows: Pend[], team: boolean) => rows.filter((r) => r.status === 'PENDING' && (!team || !r.managerDecision)).length;
    if (seesPeople) {
      Promise.all([api.get<Pend[]>('/leaves'), api.get<Pend[]>('/work-requests')])
        .then(([l, w]) => setPendingCount(count(l, false) + count(w, false)))
        .catch(() => setPendingCount(null));
    } else if (reviewsTeam) {
      Promise.all([api.get<Pend[]>('/leaves/team/requests'), api.get<Pend[]>('/work-requests/team')])
        .then(([l, w]) => setPendingCount(count(l, true) + count(w, true)))
        .catch(() => setPendingCount(null));
    }
  }, [seesPeople, reviewsTeam, location.pathname]);

  function handleLogout() {
    logout();
    navigate('/login');
  }

  function toggleGroup(label: string) {
    if (collapsed) {
      setCollapsed(false);
      try { localStorage.setItem('gpr_sidebar_collapsed', '0'); } catch { /* preferencia opcional */ }
      setOpenGroups((prev) => ({ ...prev, [label]: true }));
      return;
    }
    setOpenGroups((prev) => ({ ...prev, [label]: !(prev[label] ?? true) }));
  }

  function toggleSidebar() {
    setCollapsed((c) => {
      try { localStorage.setItem('gpr_sidebar_collapsed', c ? '0' : '1'); } catch { /* preferencia opcional */ }
      return !c;
    });
  }

  function chooseCompany(id: string) {
    setCompany(id);
    try { localStorage.setItem('gpr_company', id); } catch { /* preferencia opcional */ }
  }

  const title = findLabel(menuTree, location.pathname, location.search) ?? (location.pathname.startsWith('/employees/') ? 'Ficha Persona' : 'GPR');
  const selectedCompany = companies.find((c) => c.id === company) ?? companies[0];
  const initials = (user?.email ?? '?').slice(0, 2).toUpperCase();
  const inboxPath = seesPeople ? '/leaves' : '/team-requests';

  return (
    <div className={`app-shell ${collapsed ? 'collapsed' : ''}`}>
      {/* El menú es texto de la aplicación: no se traduce automáticamente ('Nómina' se mostraba como 'Nombre'). */}
      <aside className="sidebar notranslate" translate="no">
        <div className="brand">
          <div className="brand-mark">GPR</div>
          <div className="brand-text">
            <strong>GPR</strong>
            <span>Sistema de Gestión de Personas y Remuneraciones</span>
          </div>
        </div>
        <nav>
          <NavTree nodes={menuTree} user={user} depth={0} openGroups={openGroups} onToggle={toggleGroup} />
        </nav>
        <div className="sidebar-footer">
          <button type="button" className="nav-item logout" onClick={handleLogout} title="Cerrar sesión">
            <Icon name="logout" /><span className="nav-label">Cerrar sesión</span>
          </button>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <button type="button" className="icon-btn" onClick={toggleSidebar} aria-label={collapsed ? 'Expandir menú' : 'Contraer menú'}>
            <Icon name="menu" />
          </button>
          <div className="topbar-title">
            <span className="topbar-kicker">GPR</span>
            <h2>{title}</h2>
          </div>
          <div className="topbar-spacer" />
          <label className="company-picker" title="Compañía seleccionada">
            <Icon name="building" />
            {companies.length > 1 ? (
              <select value={selectedCompany?.id ?? ''} onChange={(e) => chooseCompany(e.target.value)}>
                {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            ) : (
              <span>{selectedCompany?.name ?? 'Compañía no disponible'}</span>
            )}
          </label>
          {(seesPeople || reviewsTeam) && (
            <button type="button" className="icon-btn bell" onClick={() => navigate(inboxPath)} aria-label="Solicitudes pendientes" title="Solicitudes pendientes">
              <Icon name="bell" />
              {!!pendingCount && <span className="bell-count">{pendingCount}</span>}
            </button>
          )}
          <div className="user-chip">
            <div className="avatar">{initials}</div>
            <div className="user-meta">
              <strong>{user?.email}</strong>
              <span>{roleLabel(user)}</span>
            </div>
          </div>
        </header>
        <main className="content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
