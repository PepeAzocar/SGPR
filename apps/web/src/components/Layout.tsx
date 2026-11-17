import { useEffect, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { ReturnToFicha } from './person-related/ReturnToFicha';
import { useAuth, type AuthUser } from '../auth/AuthContext';
import { api } from '../api/client';
import { Icon } from './Icon';
import { childGating, isVisible, menuTree, type NavNode } from '../navigation/menu';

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

function NavTree({ nodes, user, depth, openGroups, onToggle, gated = false }: {
  nodes: NavNode[];
  user?: AuthUser | null;
  gated?: boolean;
  depth: number;
  openGroups: Record<string, boolean>;
  onToggle: (label: string) => void;
}) {
  const location = useLocation();
  return (
    <>
      {nodes.map((node) => {
        if (!isVisible(node, user, gated)) return null;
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
                <NavTree nodes={node.children} user={user} gated={childGating(node, user, gated) ?? true} depth={depth + 1} openGroups={openGroups} onToggle={onToggle} />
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

  // Empresas autorizadas del usuario (todas las cuentas, no solo quien tiene people.view). Una empresa
  // guardada en el navegador que ya no está autorizada se descarta: se selecciona la primera autorizada.
  useEffect(() => {
    if (!user) return;
    api.get<Company[]>('/me/companies')
      .then((rows) => {
        setCompanies(rows);
        setCompany((current) => {
          if (rows.some((c) => c.id === current)) return current;
          const next = rows[0]?.id ?? '';
          try { if (next) localStorage.setItem('gpr_company', next); else localStorage.removeItem('gpr_company'); } catch { /* preferencia opcional */ }
          return next;
        });
      })
      .catch(() => setCompanies([]));
  }, [user]);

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
          <ReturnToFicha />
          <Outlet />
        </main>
      </div>
    </div>
  );
}
