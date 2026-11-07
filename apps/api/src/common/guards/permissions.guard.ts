import { hasEffectivePermission } from '../security/approval-permissions.js';
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PERMISSIONS_KEY } from '../decorators/permissions.decorator.js';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, [context.getHandler(), context.getClass()]);
    if (!required?.length) return true;
    const user = context.switchToHttp().getRequest().user;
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
