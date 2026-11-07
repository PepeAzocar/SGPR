import { SetMetadata } from '@nestjs/common';

export const PERMISSIONS_KEY = 'permissions';
export const Permissions = (...permissions: string[]) => SetMetadata(PERMISSIONS_KEY, permissions);

/**
 * REV-01: basta UNO de los permisos indicados (rutas de aprobación por circuito, donde cada nivel tiene
 * su propio permiso). El servicio valida después el permiso exacto del nivel, identidad y segregación.
 */
export const ANY_PERMISSIONS_KEY = 'anyPermissions';
export const AnyPermissions = (...permissions: string[]) => SetMetadata(ANY_PERMISSIONS_KEY, permissions);
