import type { AuthUser } from './AuthContext';

/** Página de inicio según rol legado y permisos RBAC (nunca una ruta que el usuario no puede ver). */
export function landingPath(user: Pick<AuthUser, 'role' | 'permissions'> | null | undefined): string {
  if (!user) return '/login';
  const permissions = user.permissions ?? [];
  if (user.role === 'ADMIN' || user.role === 'RRHH' || permissions.includes('people.view')) return '/';
  if (permissions.includes('requests.team.review')) return '/team-requests';
  return '/portal';
}
