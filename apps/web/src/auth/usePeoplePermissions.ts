import { useAuth } from './AuthContext';

/** Mismo criterio que el backend: rol legado ADMIN/RRHH o permiso RBAC people.*. */
export function usePeoplePermissions() {
  const { user } = useAuth();
  const legacy = user?.role === 'ADMIN' || user?.role === 'RRHH';
  const permissions = user?.permissions ?? [];
  return {
    canView: legacy || permissions.includes('people.view'),
    canManage: legacy || permissions.includes('people.manage'),
  };
}
