import { useEffect, useMemo, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { ReturnToFicha } from './person-related/ReturnToFicha';
import { useAuth, type AuthUser } from '../auth/AuthContext';
import { landingPath } from '../auth/landing';
import { api } from '../api/client';
import { Icon } from './Icon';
import { childGating, findTrail, isVisible, linkIsActive, menuTree, type NavGroupNode, type NavNode } from '../navigation/menu';

/**
 * UI-01: navegación compacta. El menú es un panel flotante por módulos (sin barra lateral permanente)
 * que aplica exactamente las mismas reglas de visibilidad del árbol del menú (isVisible / childGating).
 */
function MenuLinks({ nodes, user, gated }: { nodes: NavNode[]; user?: AuthUser | null; gated: boolean }) {
  const location = useLocation();
  return (
    <>
      {nodes.map((node) => {
        if (!isVisible(node, user, gated)) return null;
        if (node.type === 'link') {
          if (node.pending) {
            return (
              <span key={node.label} className="mega-link pending" title="Funcionalidad aún no disponible">
                <span className="nav-label">{node.label}</span><span className="nav-tag">Pronto</span>
              </span>
            );
          }
          const active = linkIsActive(node.to, location.pathname, location.search, node.end);
          return (
            <NavLink key={`${node.to}-${node.label}`} to={node.to} end={node.end} className={() => `mega-link ${active ? 'active' : ''}`}>
              <span className="nav-label">{node.label}</span>
            </NavLink>
          );
        }
        return (
          <div className="mega-sub" key={node.label}>
            <span className="mega-sub-title">{node.label}</span>
            <MenuLinks nodes={node.children} user={user} gated={childGating(node, user, gated) ?? true} />
          </div>
        );
      })}
    </>
  );
}

function ModulePanel({ node, user }: { node: NavGroupNode; user?: AuthUser | null }) {
  const gated = childGating(node, user, false) ?? true;
  const direct = node.children.filter((c) => c.type === 'link');
  const groups = node.children.filter((c): c is NavGroupNode => c.type === 'group');
  const showDirect = direct.some((c) => isVisible(c, user, gated));
  return (
    <div className="mega-columns">
      {showDirect && (
        <section className="mega-section">
          <h4>{node.label}</h4>
          <MenuLinks nodes={direct} user={user} gated={gated} />
        </section>
      )}
      {groups.map((g) => isVisible(g, user, gated) && (
        <section className="mega-section" key={g.label}>
          <h4>{g.label}</h4>
          <MenuLinks nodes={g.children} user={user} gated={childGating(g, user, gated) ?? true} />
        </section>
      ))}
    </div>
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

type Company = { id: string; name: string; status?: string };

export function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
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

  // Al navegar se cierran el menú y el panel de usuario (ajuste durante el render, sin efecto).
  const navKey = location.pathname + location.search;
  const [lastNav, setLastNav] = useState(navKey);
  if (lastNav !== navKey) {
    setLastNav(navKey);
    setMenuOpen(false);
    setUserOpen(false);
  }

  useEffect(() => {
    if (!menuOpen && !userOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setMenuOpen(false); setUserOpen(false); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuOpen, userOpen]);

  function handleLogout() {
    logout();
    navigate('/login');
  }

  function chooseCompany(id: string) {
    setCompany(id);
    try { localStorage.setItem('gpr_company', id); } catch { /* preferencia opcional */ }
  }

  const trail = findTrail(location.pathname, location.search) ?? (location.pathname.startsWith('/employees/') ? ['Gestión de Personas', 'Ficha Persona'] : null);
  const title = trail?.[trail.length - 1] ?? 'GPR';
  const activeModule = trail && trail.length > 1 ? trail[0] : null;
  const topNodes = menuTree.filter((n) => isVisible(n, user, false));
  const topGroups = topNodes.filter((n): n is NavGroupNode => n.type === 'group');
  const current = topGroups.find((g) => g.label === (selected ?? activeModule)) ?? topGroups[0];
  const selectedCompany = companies.find((c) => c.id === company) ?? companies[0];
  const initials = (user?.email ?? '?').slice(0, 2).toUpperCase();
  const inboxPath = seesPeople ? '/leaves' : '/team-requests';
  const home = landingPath(user);
  // Período de referencia: mes calendario en curso (no se consulta el estado de la nómina).
  const period = new Date().toLocaleDateString('es-CL', { month: 'long', year: 'numeric' });

  function openMenu() {
    setSelected(activeModule);
    setUserOpen(false);
    setMenuOpen((o) => !o);
  }

  return (
    <div className="app-shell">
      {/* El menú es texto de la aplicación: no se traduce automáticamente ('Nómina' se mostraba como 'Nombre'). */}
      <header className="topbar notranslate" translate="no">
        <button type="button" className={`menu-launcher ${menuOpen ? 'open' : ''}`} onClick={openMenu} aria-expanded={menuOpen} aria-controls="gpr-menu" aria-label={menuOpen ? 'Cerrar menú' : 'Abrir menú'}>
          <Icon name={menuOpen ? 'close' : 'menu'} />
          <span className="menu-launcher-text">Menú</span>
        </button>
        <Link to={home} className="brand" title="GPR · Inicio">
          <span className="brand-mark">GPR</span>
          <span className="brand-text">
            <strong>GPR</strong>
            <span>Gestión de Personas y Remuneraciones</span>
          </span>
        </Link>
        {activeModule && <span className="module-chip" title="Módulo activo">{activeModule}</span>}
        <div className="topbar-spacer" />
        <label className="company-picker" title="Empresa activa">
          <Icon name="building" size={16} />
          {companies.length > 1 ? (
            <select aria-label="Empresa activa" value={selectedCompany?.id ?? ''} onChange={(e) => chooseCompany(e.target.value)}>
              {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          ) : (
            <span>{selectedCompany?.name ?? 'Compañía no disponible'}</span>
          )}
        </label>
        <span className="period-chip" title="Período de referencia (mes calendario en curso)">
          <Icon name="calendar" size={16} />
          <span>{period}</span>
        </span>
        {(seesPeople || reviewsTeam) && (
          <button type="button" className="icon-btn bell" onClick={() => navigate(inboxPath)} aria-label="Solicitudes pendientes" title="Solicitudes pendientes">
            <Icon name="bell" />
            {!!pendingCount && <span className="bell-count">{pendingCount}</span>}
          </button>
        )}
        <div className="user-menu">
          <button type="button" className="user-chip" onClick={() => { setMenuOpen(false); setUserOpen((o) => !o); }} aria-expanded={userOpen} aria-label="Usuario">
            <span className="avatar">{initials}</span>
            <span className="user-meta">
              <strong>{user?.email}</strong>
              <span>{roleLabel(user)}</span>
            </span>
          </button>
          {userOpen && (
            <div className="user-popover" role="menu">
              <div className="user-popover-head"><strong>{user?.email}</strong><span>{roleLabel(user)}</span></div>
              <div className="user-popover-head">
                <span>Empresa activa</span><strong>{selectedCompany?.name ?? 'Compañía no disponible'}</strong>
                <span>Período</span><strong className="capitalize">{period}</strong>
              </div>
              <button type="button" className="user-popover-item" role="menuitem" onClick={handleLogout}><Icon name="logout" size={16} /> Cerrar sesión</button>
            </div>
          )}
        </div>
      </header>

      {menuOpen && (
        <div className="mega-backdrop notranslate" translate="no" onClick={() => setMenuOpen(false)}>
          <nav id="gpr-menu" className="mega-menu" aria-label="Menú principal" onClick={(e) => e.stopPropagation()}>
            <div className="mega-rail">
              {topNodes.map((node) => {
                if (node.type === 'link') {
                  const active = linkIsActive(node.to, location.pathname, location.search, node.end);
                  return (
                    <NavLink key={node.to} to={node.to} end={node.end} className={() => `mega-rail-item ${active ? 'active' : ''}`}>
                      <Icon name={node.icon ?? 'file'} size={17} /><span className="nav-label">{node.label}</span>
                    </NavLink>
                  );
                }
                const isCurrent = current?.label === node.label;
                return (
                  <button type="button" key={node.label} className={`mega-rail-item group ${isCurrent ? 'selected' : ''} ${activeModule === node.label ? 'active-module' : ''}`}
                    onClick={() => setSelected(node.label)} onMouseEnter={() => setSelected(node.label)} aria-pressed={isCurrent}>
                    <Icon name={node.icon ?? 'layers'} size={17} /><span className="nav-label">{node.label}</span><Icon name="chevron" size={14} className="chevron" />
                  </button>
                );
              })}
              <button type="button" className="mega-rail-item logout" onClick={handleLogout}><Icon name="logout" size={17} /><span className="nav-label">Cerrar sesión</span></button>
            </div>
            <div className="mega-body">
              {current ? (
                <>
                  <div className="mega-body-head"><Icon name={current.icon ?? 'layers'} size={20} /><h3>{current.label}</h3></div>
                  <ModulePanel node={current} user={user} />
                </>
              ) : <p className="empty-state">Sin módulos disponibles para su cuenta.</p>}
            </div>
          </nav>
        </div>
      )}

      <div className="context-bar notranslate" translate="no">
        <nav className="breadcrumb" aria-label="Ruta de navegación">
          <Link to={home}>Inicio</Link>
          {trail && trail.slice(0, -1).map((label) => (
            <span key={label} className="crumb"><Icon name="chevron" size={12} />{label}</span>
          ))}
          {trail && trail.length > 0 && location.pathname !== '/' && <span className="crumb current"><Icon name="chevron" size={12} />{title}</span>}
        </nav>
      </div>

      <main className="content">
        <ReturnToFicha />
        <Outlet />
      </main>
    </div>
  );
}
