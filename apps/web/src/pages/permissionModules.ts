/**
 * AUT-01 — Módulos de permisos de Seguridad → Roles y perfiles. Se muestran TODOS los módulos que entrega la API
 * (los conocidos primero, con su denominación): un permiso nuevo nunca queda fuera de la pantalla.
 */
export const MODULE_LABELS: Record<string, string> = {
  PEOPLE: 'Gestión de personas', PAYROLL: 'Nómina', MASTERDATA: 'Mantenedores y parámetros (por área y operación)', SECURITY: 'Seguridad', UTILITIES: 'Utilitarios',
  ORGANIZATION: 'Estructura organizacional', DOCUMENTS: 'Gestión documental', SIGNATURE: 'Firma electrónica', MEDICAL_LEAVES: 'Licencias médicas',
  VACATIONS: 'Feriados y descansos', FAMILY_ALLOWANCE: 'Asignación familiar', CERTIFICATES: 'Certificados', PORTAL: 'Portal del colaborador',
};
const MODULE_ORDER = ['PEOPLE', 'PAYROLL', 'MASTERDATA', 'SECURITY', 'UTILITIES', 'ORGANIZATION'];

export function permissionModules(permissions: Array<{ module: string }>): string[] {
  const mods = [...new Set(permissions.map((p) => p.module))].sort();
  return [...MODULE_ORDER.filter((m) => mods.includes(m)), ...mods.filter((m) => !MODULE_ORDER.includes(m))];
}
