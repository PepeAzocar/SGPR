import { hasEffectivePermission } from '../security/approval-permissions.js';
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ANY_PERMISSIONS_KEY, PERMISSIONS_KEY } from '../decorators/permissions.decorator.js';
import { granularRouteGrant } from '../../master-data/registry.js';
import { canonicalPath } from '../../master-data/canonical-path.js';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    // REV-01: «al menos uno» (sin atajo del rol legado para permisos de aprobación).
    const any = this.reflector.getAllAndOverride<string[]>(ANY_PERMISSIONS_KEY, [context.getHandler(), context.getClass()]);
    if (any?.length && !any.some((permission) => hasEffectivePermission(context.switchToHttp().getRequest().user, permission))) return false;
    const required = this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, [context.getHandler(), context.getClass()]);
    if (!required?.length) return true;
    const req = context.switchToHttp().getRequest();
    const user = req.user;
    // MNT-01: operación de mantenedor concedida por permiso granular explícito (masterdata.<categoría>.<operación>).
    if (granularRouteGrant(user, req.method, canonicalPath(context), req.body)) return true;
    // SEG-CIERRE: el ADMIN legado conserva lo administrativo, pero NO las aprobaciones ni controles económicos.
    if (required.every((permission) => hasEffectivePermission(user, permission))) return true;

    // Compatibilidad transitoria: un RRHH legado conserva Gestión de Personas
    // y revisión de solicitudes hasta que todos los usuarios sean migrados a RBAC.
    if (user?.role === 'RRHH') {
      const legacyAllowed = new Set(['people.view', 'people.manage']);
      return required.every((permission) => legacyAllowed.has(permission));
    }
    return false;
  }
}
