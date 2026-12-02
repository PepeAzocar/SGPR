import type { AuthUser } from '../auth/AuthContext';
import { landingPath } from '../auth/landing';
import { DOCUMENT_MANAGEMENT, ELECTRONIC_SIGNATURE, type ModuleSection } from './documentModules';

/** Árbol del menú lateral y reglas de visibilidad (módulo puro, sin React: probado en menu.test.ts). */
export interface NavLinkNode {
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
  /** MNT-01: visible también para quien tenga algún permiso con este prefijo (p. ej. 'masterdata.'). */
  anyPrefix?: string;
  icon?: string;
  /** UI-01: acceso repetido a una ruta de otro módulo (no define el módulo activo ni la ruta de navegación). */
  alias?: boolean;
}

export interface NavGroupNode {
  type: 'group';
  label: string;
  children: NavNode[];
  permission?: string;
  icon?: string;
}

export type NavNode = NavLinkNode | NavGroupNode;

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
function moduleGroup(section: ModuleSection, extra: NavNode[] = []): NavGroupNode {
  return group(section.label, [...section.options.map((option) => link(option.path, option.label, { permission: option.permission ?? section.permission })), ...extra], section.permission, section.icon);
}
/** DOC-01: acceso al verificador documental público existente (misma ruta que el QR; no es una vista del módulo). */
export const VERIFY_PATH = '/verificar-documento';
const PAYROLL_ADMIN = { adminOnly: true, manage: 'payroll.manage' };

// Menú principal por módulos (Estructura Organizacional, Gestión de Personas, Nómina, Gestión de Honorarios,
// Utilidades, Administración del Sistema y Seguridad).
export const menuTree: NavNode[] = [
  link('/', 'Inicio', { end: true, dashboard: true, icon: 'home' }),
  link('/portal', 'Portal del Colaborador', { icon: 'portal' }),
  link('/team-requests', 'Solicitudes de mi equipo', { permission: 'requests.team.review', strict: true, icon: 'team' }),
  // Portal del Colaborador (gestión interna): feriados, descansos compensatorios, certificados y Agente Auditor.
  link('/vacations/admin', 'Feriados, descansos y certificados', { permission: 'vacations.view', strict: true, icon: 'team' }),
  // UI-01: Estructura Organizacional en el primer nivel, con Posiciones debajo. Conserva el permiso de
  // consulta de Gestión de Personas (people.view) que antes heredaba de su grupo contenedor.
  group('Estructura Organizacional', [
    link('/org-designer', 'Diseñador Organizacional'),
    link('/org-structure', 'Mantenedor de Unidades'),
    link('/positions', 'Posiciones'),
    link('/org-import', 'Importar / Exportar estructura', PEOPLE_ADMIN),
    link('/cargos', 'Mantenedor de Cargos', PEOPLE_ADMIN),
    link('/cost-centers', 'Mantenedor de Centros de Costos', PAYROLL_ADMIN),
    link('/salary-bands', 'Mantenedor de Bandas Salariales'),
    link('/professions', 'Mantenedor de Profesiones y Especialidades'),
  ], 'people.view', 'org'),
  group('Gestión de Personas', [
    pending('Perfil del Colaborador'),
    link('/employees', 'Ficha Persona'),
    // UI-01: los contratos a honorarios siguen disponibles desde Contratos (misma ruta del módulo Honorarios).
    group('Contratos', [
      link('/contracts', 'Contratos laborales'),
      link('/honorarios', 'Contratos a honorarios', { permission: 'honorarios.view', end: true, alias: true }),
      link('/contract-regimes', 'Regímenes contractuales'),
      link('/vinculaciones', 'Vinculaciones (laborales y honorarios)'),
    ]),
    link('/movements', 'Registro de eventos'),
    pending('Monitor de réplica'),
    group('Licencias Médicas', [
      link('/medical-leaves', 'Registro de licencias', { permission: 'medical_leaves.view', end: true }),
      link('/medical-leaves/economic-control', 'Control Económico y Reembolsos', { permission: 'medical_leaves.economic.view' }),
    ], 'medical_leaves.view'),
    link('/work-requests?tipo=SCHEDULE_EXTENSION', 'Extensiones Horarias'),
    link('/leaves', 'Ausencias'),
    link('/hr-supplemental', 'Antecedentes complementarios'),
    group('Desvinculaciones y Finiquitos', [
      link('/separations/solicitudes', 'Solicitudes de Desvinculación', { permission: 'finiquito.view' }),
      link('/separations/evaluacion', 'Evaluación Legal y Previsional', { permission: 'finiquito.view' }),
      link('/separations/calculo', 'Simulación y Cálculo de Finiquitos', { permission: 'finiquito.view' }),
      link('/separations/cartas', 'Cartas y Notificaciones', { permission: 'finiquito.view' }),
      link('/separations/ratificacion', 'Documentos y Ratificación', { permission: 'finiquito.view' }),
      link('/separations/pagos', 'Pagos y Conciliación', { permission: 'finiquito.view' }),
      link('/separations/auditoria', 'Auditoría e Informes', { permission: 'finiquito.view' }),
    ], 'finiquito.view'),
    group('Retenciones Judiciales', [
      link('/judicial-retentions/expedientes', 'Expedientes Judiciales', { permission: 'judicial.view', end: true }),
      link('/judicial-retentions/resoluciones', 'Órdenes y Resoluciones', { permission: 'judicial.view' }),
      link('/judicial-retentions/destinatarios', 'Destinatarios y Cuentas Judiciales', { permission: 'judicial.view' }),
      link('/judicial-retentions/control', 'Control de Retenciones', { permission: 'judicial.view' }),
      link('/judicial-retentions/pagos', 'Pagos y Conciliación', { permission: 'judicial.view' }),
      link('/judicial-retentions/auditoria', 'Auditoría e Informes', { permission: 'judicial.view' }),
    ], 'judicial.view'),
    // Ingreso operativo (como Contratos): visible con Gestión de Personas; registrar exige people.manage (API).
    link('/family-group', 'Grupo Familiar'),
    group('Asignación Familiar', [
      link('/family-allowance/import', 'Importación Masiva', PEOPLE_ADMIN),
      link('/family-allowance/control', 'Conciliación y Control', PEOPLE_ADMIN),
    ]),
    link('/work-requests?tipo=OVERTIME', 'Reg. Hrs. Extras'),
    link('/aps-training-years', 'Registro de Capacitación', { permission: 'aps.view' }),
    // APS-01: matrices de carrera y sueldos y validación técnica de cursos (Ley 19.378).
    link('/aps-career', 'Carrera APS', { permission: 'aps.view' }),
    link('/biennium-control', 'Control de Bienios'),
    link('/unions', 'Sindicatos & Gremios'),
    moduleGroup(DOCUMENT_MANAGEMENT, [link(VERIFY_PATH, 'Verificación documental', { permission: DOCUMENT_MANAGEMENT.permission })]),
    moduleGroup(ELECTRONIC_SIGNATURE),
    // Registro bancario: se accede desde Ficha Persona → Información asociada.
    // La ruta /bank-accounts se conserva para no romper enlaces existentes.
  ], 'people.view', 'people'),
  group('Nómina', [
    link('/concept-master', 'Maestro de conceptos de nómina', PAYROLL_ADMIN),
    link('/payroll-accounting', 'Plan de cuentas en tránsito', { adminOnly: true, manage: 'accounting.view', anyPrefix: 'accounting.' }),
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
    link('/payroll-regularizations', 'Regularizaciones'),
    link('/payroll-mass', 'Correcciones masivas'),
    link('/extra-payments', 'Pagos extraordinarios'),
    link('/bank-payments', 'Lotes bancarios'),
    link('/tax-declarations', 'Declaraciones juradas'),
    link('/integration-inbox', 'Bandeja de integración'),
    link('/data-classes', 'Clases de Datos'),
    link('/payroll-periods', 'Control de Nómina'),
    link('/calculation-process', 'Proceso de cálculo', PAYROLL_ADMIN),
    link('/payslip-lookup', 'Recibos de liquidación'),
    // LRE-01: libros legales de nómina. Honorarios queda visible, deshabilitado, hasta su habilitación.
    group('Libros', [
      link('/payroll-books/remuneraciones', 'Libro de Remuneraciones', { permission: 'payroll.books.view' }),
      pending('Libro de Honorarios (pendiente de habilitación)'),
    ]),
    link('/previred-file', 'Archivo Previred', { permission: 'payroll.previred.view' }),
    pending('Centralización Contable'),
  ], 'payroll.view', 'payroll'),
  // UI-01: Gestión de Honorarios como módulo independiente (mismas rutas y permisos de Honorarios).
  group('Gestión de Honorarios', [
    link('/honorarios/prestadores', 'Prestadores de servicios', { permission: 'honorarios.view' }),
    link('/honorarios', 'Contratos de honorarios', { permission: 'honorarios.view', end: true }),
    link('/honorarios/boletas', 'Boletas de honorarios', { permission: 'honorarios.view' }),
    link('/honorarios/informes', 'Informes y entregables', { permission: 'honorarios.view' }),
    link('/honorarios/recepcion', 'Recepción conforme / Ministro de fe', { permission: 'honorarios.view' }),
    link('/honorarios/imputaciones', 'Centros de costos e imputaciones', { permission: 'honorarios.view' }),
    link('/honorarios/nomina', 'Nómina mensual de honorarios', { permission: 'honorarios.view' }),
    link('/honorarios/extraordinarios', 'Pagos extraordinarios', { permission: 'honorarios.view' }),
    link('/honorarios/preparacion-pagos', 'Preparación y validación de pagos', { permission: 'honorarios.view' }),
    link('/honorarios/transferencias', 'Transferencias y conciliación', { permission: 'honorarios.view' }),
    link('/honorarios/historial', 'Historial y reportes', { permission: 'honorarios.view' }),
    link('/honorarios/configuracion', 'Configuración y responsables', { permission: 'honorarios.view' }),
  ], 'honorarios.view', 'briefcase'),
  group('Utilidades', [
    group('Define compañía', [
      link('/legal-entities', 'Entidades legales', PEOPLE_ADMIN),
      link('/business-units', 'Unidades de negocio', PEOPLE_ADMIN),
      link('/divisions', 'Divisiones', PEOPLE_ADMIN),
      link('/departments', 'Departamentos'),
      link('/position-catalogs', 'Catálogos de posiciones'),
    ]),
    group('Parámetros del sistema', [
      // MNT-01: concentrador por áreas de todos los mantenedores (accesos a los mismos mantenedores, sin copias).
      link('/system-parameters', 'Mantenedores y parámetros', { anyPrefix: 'masterdata.' }),
      link('/catalogs', 'Catálogos'),
      link('/legal-parameters', 'Parámetros legales'),
      link('/geo-catalogs', 'Catálogos geográficos'),
      link('/union-organizations', 'Sindicatos y Gremios'),
    ]),
    link('/payroll-formulas', 'Def. Proc. Cálculo'),
    link('/contract-documents', 'Matrices de contrato'),
    link('/event-reason-config', 'Motivos de eventos'),
    link('/aps-catalogs', 'Cursos e Institución'),
  ], 'utilities.view', 'tools'),
  group('Administración del Sistema', [
    group('Protección de Datos Personales', [
      link('/privacy/tratamientos', 'Inventario de Tratamientos', { permission: 'privacy.view' }),
      link('/privacy/politicas', 'Políticas de Privacidad', { permission: 'privacy.view' }),
      link('/privacy/derechos', 'Derechos de los Titulares', { permission: 'privacy.view' }),
      link('/privacy/seguridad', 'Seguridad y Accesos', { permission: 'privacy.audit' }),
      link('/privacy/incidentes', 'Incidentes de Seguridad', { permission: 'privacy.view' }),
      link('/privacy/evaluaciones', 'Evaluaciones de Impacto', { permission: 'privacy.view' }),
      link('/privacy/auditoria', 'Auditoría de Cumplimiento', { permission: 'privacy.view' }),
    ], 'privacy.view'),
  ], 'privacy.view', 'shield'),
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

/** Permiso RBAC efectivamente concedido (sin la compatibilidad legada de usuarios sin roles). */
function grants(user: AuthUser | null | undefined, permission?: string): boolean {
  if (!permission) return false;
  return user?.role === 'ADMIN' || (user?.permissions ?? []).includes(permission);
}

/**
 * gated: el usuario no tiene el permiso del grupo contenedor (p. ej. un aprobador de firmas sin
 * people.view). Dentro de un grupo así solo se muestran las opciones con permiso propio que el
 * usuario tiene explícitamente (Firma Electrónica, Gestión Documental): no se exponen las demás.
 */
export function isVisible(node: NavNode, user?: AuthUser | null, gated = false): boolean {
  if (node.type === 'link') {
    if (node.anyPrefix && !node.pending && (user?.permissions ?? []).some((p) => p.startsWith(node.anyPrefix!))) return true;
    if (gated) return !node.pending && !node.dashboard && grants(user, node.permission) && !(node.adminOnly && user?.role !== 'ADMIN' && !grants(user, node.manage));
    if (node.pending) return true;
    if (node.dashboard) return landingPath(user) === '/';
    if (node.strict) return !!node.permission && (user?.permissions ?? []).includes(node.permission);
    if (node.adminOnly && user?.role !== 'ADMIN' && !(node.manage && (user?.permissions ?? []).includes(node.manage))) return false;
    return hasPermission(user, node.permission);
  }
  const childGated = childGating(node, user, gated);
  if (childGated === null) return false;
  return node.children.some((child) => child.type === 'group' ? isVisible(child, user, childGated) : !child.pending && isVisible(child, user, childGated));
}

/** null: grupo oculto; true/false: si sus hijos se evalúan en modo restringido. */
export function childGating(node: NavGroupNode, user: AuthUser | null | undefined, gated: boolean): boolean | null {
  const legacyEmployee = user?.role === 'EMPLOYEE' && !user?.accessRoles?.length && ['Estructura Organizacional', 'Gestión de Personas', 'Nómina', 'Utilidades', 'Seguridad', 'Gestión de Honorarios', 'Administración del Sistema'].includes(node.label);
  const own = !legacyEmployee && (gated ? grants(user, node.permission) : hasPermission(user, node.permission));
  if (own) return false;
  // Sin acceso al grupo: se recorre solo para encontrar módulos con permiso propio (nunca para usuarios legados sin roles).
  if (legacyEmployee || !user?.accessRoles?.length) return null;
  return true;
}


/** Etiquetas visibles del menú para un usuario (rutas de las opciones navegables). */
export function visibleLinks(user: AuthUser | null | undefined, nodes: NavNode[] = menuTree, gated = false): string[] {
  const out: string[] = [];
  for (const node of nodes) {
    if (!isVisible(node, user, gated)) continue;
    if (node.type === 'link') { if (!node.pending) out.push(node.to); continue; }
    out.push(...visibleLinks(user, node.children, childGating(node, user, gated) ?? true));
  }
  return out;
}

/** UI-01: coincidencia de una opción del menú con la ruta actual (misma regla que el menú lateral anterior). */
export function linkIsActive(to: string, pathname: string, search: string, end?: boolean): boolean {
  const [path, query] = to.split('?');
  const pathMatch = end ? pathname === path : pathname === path || pathname.startsWith(path + '/');
  if (!pathMatch) return false;
  return query ? search.includes(query) : true;
}

/**
 * UI-01: ruta de navegación (módulo → grupo → opción) de la pantalla actual. Los accesos repetidos
 * (alias) solo se usan si la ruta no pertenece a ningún otro módulo.
 */
export function findTrail(pathname: string, search = '', nodes: NavNode[] = menuTree): string[] | null {
  const walk = (list: NavNode[], useAlias: boolean): string[] | null => {
    for (const node of list) {
      if (node.type === 'link') {
        if (!node.pending && (useAlias || !node.alias) && linkIsActive(node.to, pathname, search, node.end)) return [node.label];
        continue;
      }
      const found = walk(node.children, useAlias);
      if (found) return [node.label, ...found];
    }
    return null;
  };
  return walk(nodes, false) ?? walk(nodes, true);
}
