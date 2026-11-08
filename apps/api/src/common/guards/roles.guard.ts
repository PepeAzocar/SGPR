import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PATH_METADATA } from '@nestjs/common/constants.js';
import { ROLES_KEY } from '../decorators/roles.decorator.js';
import { UserRole } from '../../generated/prisma/enums.js';

type Area = 'people' | 'payroll' | 'utilities' | 'security';

// Consolidación RBAC (Fase 12): cada controlador con roles legados pertenece a un área
// funcional; un operador con el permiso RBAC equivalente no depende de ADMIN/RRHH.
const AREA_BY_CONTROLLER: Record<string, Area> = {
  employees: 'people',
  contracts: 'people',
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
  'payroll-concepts': 'payroll',
  'payroll-inputs': 'payroll',
  'payroll-periods': 'payroll',
  'payroll-results': 'payroll',
  'payroll-corrections': 'payroll',
  'payroll-regularizations': 'payroll',
  'cost-centers': 'payroll',
  auth: 'security',
};

const VIEW_PERMISSIONS = ['people.view', 'payroll.view', 'utilities.view'];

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
    if (requiredRoles.includes(user?.role)) return true; // compatibilidad con roles legados

    const permissions: string[] = user?.permissions ?? [];
    if (!permissions.length) return false;
    const controllerPath = String(Reflect.getMetadata(PATH_METADATA, context.getClass()) ?? '').replace(/^\//, '');
    return equivalentPermissions(controllerPath, request.method, requiredRoles).some((all) =>
      all.every((permission) => permissions.includes(permission)),
    );
  }
}
