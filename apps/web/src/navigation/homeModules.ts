import type { AuthUser } from '../auth/AuthContext';
import { visibleLinks } from './menu';

/**
 * UI-01: clasificación de la pantalla principal (Bento) en tres niveles. Solo agrupa accesos que ya
 * existen en el menú: cada acceso se muestra si el menú lo muestra al usuario (mismas reglas de permisos).
 */
export interface HomeShortcut { to: string; label: string; pending?: boolean }
export interface HomeModule { key: string; title: string; description: string; icon: string; shortcuts: HomeShortcut[] }

const s = (to: string, label: string): HomeShortcut => ({ to, label });

export const HOME_LEVEL_1: HomeModule[] = [
  { key: 'payroll', title: 'Remuneraciones', icon: 'payroll', description: 'Períodos, cálculo, haberes y descuentos, conceptos, acumuladores, recibos y pagos.', shortcuts: [
    s('/payroll-periods', 'Control de Nómina'), s('/calculation-process', 'Proceso de cálculo'), s('/earnings-imputation', 'Ingreso de Haberes'),
    s('/deductions-imputation', 'Ingreso de Dctos'), s('/concept-master', 'Maestro de conceptos'), s('/accumulators', 'Acumuladores'),
    s('/payroll-processes', 'Procesos de nómina'), s('/payslip-lookup', 'Recibos de liquidación'), s('/bank-payments', 'Lotes bancarios'),
  ] },
  { key: 'people', title: 'Gestión de Personas', icon: 'people', description: 'Ficha de la persona, eventos, grupo familiar, desvinculaciones y retenciones judiciales.', shortcuts: [
    s('/employees', 'Ficha Persona'), s('/movements', 'Registro de eventos'), s('/hr-supplemental', 'Antecedentes complementarios'),
    s('/family-group', 'Grupo Familiar'), s('/separations/solicitudes', 'Desvinculaciones y Finiquitos'),
    s('/judicial-retentions/expedientes', 'Retenciones Judiciales'), s('/unions', 'Sindicatos & Gremios'),
  ] },
  { key: 'org', title: 'Estructura Organizacional', icon: 'org', description: 'Diseño de la organización, unidades, posiciones, cargos y centros de costos.', shortcuts: [
    s('/org-designer', 'Diseñador Organizacional'), s('/org-structure', 'Unidades'), s('/positions', 'Posiciones'),
    s('/cargos', 'Cargos'), s('/cost-centers', 'Centros de Costos'),
  ] },
  { key: 'contracts', title: 'Gestión Contractual', icon: 'contract', description: 'Contratos laborales y a honorarios, regímenes y vinculaciones de la persona.', shortcuts: [
    s('/contracts', 'Contratos laborales'), s('/honorarios', 'Contratos a honorarios'), s('/contract-regimes', 'Regímenes contractuales'),
    s('/vinculaciones', 'Vinculaciones'),
  ] },
  { key: 'honorarios', title: 'Gestión de Honorarios', icon: 'briefcase', description: 'Prestadores, contratos, boletas, recepción conforme, nómina mensual y pagos.', shortcuts: [
    s('/honorarios/prestadores', 'Prestadores de servicios'), s('/honorarios', 'Contratos de honorarios'), s('/honorarios/boletas', 'Boletas'),
    s('/honorarios/recepcion', 'Recepción conforme'), s('/honorarios/nomina', 'Nómina mensual'), s('/honorarios/preparacion-pagos', 'Preparación de pagos'),
  ] },
  { key: 'career', title: 'Carrera Funcionaria', icon: 'graduation', description: 'Carrera APS, registro de capacitación y control de bienios.', shortcuts: [
    s('/aps-career', 'Carrera APS'), s('/aps-training-years', 'Registro de Capacitación'), s('/biennium-control', 'Control de Bienios'),
    s('/biennium-factors', 'Factores de bienios'),
  ] },
];

export const HOME_LEVEL_2: HomeModule[] = [
  { key: 'accounting', title: 'Contabilidad', icon: 'coins', description: 'Plan de cuentas en tránsito de la nómina.', shortcuts: [
    s('/payroll-accounting', 'Plan de cuentas en tránsito'), { to: '', label: 'Centralización Contable', pending: true },
  ] },
  { key: 'attendance', title: 'Asistencia y ausencias', icon: 'calendar', description: 'Ausencias, horas extra, extensiones horarias y feriados.', shortcuts: [
    s('/leaves', 'Ausencias'), s('/work-requests?tipo=OVERTIME', 'Reg. Hrs. Extras'), s('/work-requests?tipo=SCHEDULE_EXTENSION', 'Extensiones Horarias'),
    s('/vacations/admin', 'Feriados y certificados'), s('/team-requests', 'Solicitudes de mi equipo'),
  ] },
  { key: 'medical', title: 'Licencias médicas', icon: 'medical', description: 'Registro y control económico.', shortcuts: [
    s('/medical-leaves', 'Registro de licencias'), s('/medical-leaves/economic-control', 'Control Económico'),
  ] },
  { key: 'documents', title: 'Gestión documental', icon: 'folder', description: 'Expedientes y firma electrónica.', shortcuts: [
    s('/document-management/employee-files', 'Expedientes Digitales'), s('/document-management/pending', 'Documentos pendientes'),
    s('/electronic-signature/requests', 'Solicitudes de firma'),
  ] },
  { key: 'integrations', title: 'Integraciones', icon: 'plug', description: 'Bandeja, Previred e importaciones.', shortcuts: [
    s('/integration-inbox', 'Bandeja de integración'), s('/previred-file', 'Archivo Previred'), s('/family-allowance/import', 'Importación Asig. Familiar'),
  ] },
  { key: 'reports', title: 'Informes', icon: 'chart', description: 'Libros, declaraciones y trazabilidad.', shortcuts: [
    s('/payroll-books/remuneraciones', 'Libro de Remuneraciones'), s('/tax-declarations', 'Declaraciones juradas'),
    s('/payroll-trace', 'Trazabilidad del cálculo'), s('/honorarios/historial', 'Historial de honorarios'),
  ] },
];

export const HOME_LEVEL_3: HomeModule[] = [
  { key: 'admin', title: 'Administración', icon: 'building', description: 'Define compañía.', shortcuts: [
    s('/legal-entities', 'Entidades legales'), s('/business-units', 'Unidades de negocio'), s('/divisions', 'Divisiones'),
    s('/departments', 'Departamentos'), s('/position-catalogs', 'Catálogos de posiciones'),
  ] },
  { key: 'params', title: 'Parametrización', icon: 'settings', description: 'Mantenedores, catálogos y parámetros.', shortcuts: [
    s('/system-parameters', 'Mantenedores y parámetros'), s('/catalogs', 'Catálogos'), s('/legal-parameters', 'Parámetros legales'),
    s('/payroll-formulas', 'Def. Proc. Cálculo'), s('/contract-documents', 'Matrices de contrato'), s('/event-reason-config', 'Motivos de eventos'),
  ] },
  { key: 'security', title: 'Seguridad', icon: 'shield', description: 'Roles, perfiles y usuarios.', shortcuts: [
    s('/security/roles', 'Roles y perfiles'), s('/security/users', 'Usuarios'),
  ] },
  { key: 'audit', title: 'Auditoría', icon: 'audit', description: 'Protección de datos y cumplimiento.', shortcuts: [
    s('/privacy/auditoria', 'Auditoría de Cumplimiento'), s('/privacy/tratamientos', 'Inventario de Tratamientos'),
    s('/privacy/seguridad', 'Seguridad y Accesos'), s('/privacy/incidentes', 'Incidentes de Seguridad'),
  ] },
];

/** Módulos con al menos un acceso visible para el usuario, con solo esos accesos (los pendientes se conservan). */
export function visibleHomeModules(modules: HomeModule[], user: AuthUser | null | undefined): HomeModule[] {
  const allowed = new Set(visibleLinks(user));
  return modules
    .map((m) => ({ ...m, shortcuts: m.shortcuts.filter((x) => x.pending || allowed.has(x.to)) }))
    .filter((m) => m.shortcuts.some((x) => !x.pending));
}
