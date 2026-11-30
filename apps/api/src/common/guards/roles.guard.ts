import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PATH_METADATA } from '@nestjs/common/constants.js';
import { ROLES_KEY } from '../decorators/roles.decorator.js';
import { UserRole } from '../../generated/prisma/enums.js';
import { granularRouteGrant } from '../../master-data/registry.js';
import { canonicalPath } from '../../master-data/canonical-path.js';

type Area = 'people' | 'payroll' | 'utilities' | 'security';

// Consolidación RBAC (Fase 12): cada controlador con roles legados pertenece a un área
// funcional; un operador con el permiso RBAC equivalente no depende de ADMIN/RRHH.
const AREA_BY_CONTROLLER: Record<string, Area> = {
  employees: 'people',
  contracts: 'people',
  // MREG-01: configuración y clasificación multirrégimen de Contratos (consulta people.view, operación people.manage).
  'contract-regimes': 'people',
  'employee-afp': 'people',
  'employee-bank-accounts': 'people',
  'employee-events': 'people',
  'employee-pension-savings': 'people',
  'health-affiliations': 'people',
  'generated-documents': 'people',
  'legal-entities': 'people',
  'business-units': 'people',
  divisions: 'people',
  departments: 'people',
  cargos: 'people',
  positions: 'people',
  'aps-bienniums': 'people',
  'aps-employee-training-years': 'people',
  'aps-training-activities': 'people',
  // ASF: Grupo Familiar y Asignación Familiar son de Gestión de Personas (consulta people.view, registro people.manage).
  'family-group': 'people',
  'family-allowance': 'people',
  // PERM-HRS: antecedentes complementarios de Gestión de Personas (consulta people.view, mantenimiento people.manage).
  'hr-supplemental-records': 'people',
  'payroll-concepts': 'payroll',
  // ACUM-01: mantenedor de acumuladores (consulta payroll.view, mantenimiento payroll.manage; aprobación con permiso explícito).
  accumulators: 'payroll',
  'payroll-inputs': 'payroll',
  'payroll-periods': 'payroll',
  'payroll-results': 'payroll',
  'payroll-corrections': 'payroll',
  'payroll-regularizations': 'payroll',
  'cost-centers': 'payroll',
  auth: 'security',
};

const VIEW_PERMISSIONS = ['people.view', 'payroll.view', 'utilities.view'];

/**
 * Ley 21.719: datos sensibles o de terceros (cuentas bancarias, cargas familiares). Sin el atajo del
 * rol legado RRHH: se exige el permiso granular (consulta o registro). ADMIN conserva su acceso.
 */
export const SENSITIVE_CONTROLLERS: Record<string, { view: string; manage: string }> = {
  'employee-bank-accounts': { view: 'people.bank.view', manage: 'people.bank.manage' },
  'family-group': { view: 'people.family.view', manage: 'people.family.manage' },
  'family-allowance': { view: 'people.family.view', manage: 'people.family.manage' },
};

/** Decisión para controladores sensibles: null si la ruta no es sensible. */
export function sensitiveDecision(controllerPath: string, method: string, requiredRoles: string[], user: { role?: string | null; permissions?: string[] | null } | null | undefined): boolean | null {
  const rule = SENSITIVE_CONTROLLERS[controllerPath.split('/')[0]];
  if (!rule) return null;
  if (user?.role === 'ADMIN' && requiredRoles.includes('ADMIN')) return true;
  const perms = user?.permissions ?? [];
  const onlyAdmin = !requiredRoles.includes('RRHH');
  if (method === 'GET' && !onlyAdmin) return perms.includes(rule.view) || perms.includes(rule.manage);
  return perms.includes(rule.manage);
}

// Lecturas compartidas con otra área (solo GET): los Centros de Costo son
// obligatorios en los contratos, por eso Gestión de Personas puede consultarlos.
// Crear/modificar/eliminar sigue exigiendo el permiso administrativo del área.
const SHARED_READ_PERMISSIONS: Record<string, string[]> = {
  'cost-centers': ['people.view'],
};

/** Permisos RBAC que equivalen a los roles legados exigidos por la ruta. */
export function equivalentPermissions(controllerPath: string, method: string, roles: UserRole[]): string[][] {
  const area = AREA_BY_CONTROLLER[controllerPath.split('/')[0]] ?? 'utilities';
  const read = method === 'GET' && roles.includes('RRHH');
  if (!read) return [[`${area}.manage`]];
  // Los catálogos de utilidades son listas de consulta de las demás áreas.
  if (area === 'utilities') return VIEW_PERMISSIONS.map((p) => [p]);
  const controller = controllerPath.split('/')[0];
  return [[`${area}.view`], ...(SHARED_READ_PERMISSIONS[controller] ?? []).map((p) => [p])];
}

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!requiredRoles || requiredRoles.length === 0) return true;

    const request = context.switchToHttp().getRequest();
    const user = request.user;
    // MNT-01: operación de mantenedor concedida por permiso granular explícito (masterdata.<categoría>.<operación>).
    if (granularRouteGrant(user, request.method, canonicalPath(context), request.body)) return true;
    const path = String(Reflect.getMetadata(PATH_METADATA, context.getClass()) ?? '').replace(/^\//, '');
    const sensitive = sensitiveDecision(path, request.method, requiredRoles, user);
    if (sensitive !== null) return sensitive;
    if (requiredRoles.includes(user?.role)) return true; // compatibilidad con roles legados

    const permissions: string[] = user?.permissions ?? [];
    if (!permissions.length) return false;
    const controllerPath = String(Reflect.getMetadata(PATH_METADATA, context.getClass()) ?? '').replace(/^\//, '');
    return equivalentPermissions(controllerPath, request.method, requiredRoles).some((all) =>
      all.every((permission) => permissions.includes(permission)),
    );
  }
}
