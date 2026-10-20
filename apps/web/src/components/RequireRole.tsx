import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { landingPath } from '../auth/landing';

/** Acceso por rol legado o, en la consolidación RBAC, por el permiso equivalente. */
export function RequireRole({ roles, permission, children }: { roles: Array<'ADMIN' | 'RRHH' | 'EMPLOYEE'>; permission?: string; children: ReactNode }) {
  const { user } = useAuth();
  const allowed = !!user && (roles.includes(user.role) || (!!permission && (user.permissions ?? []).includes(permission)));
  if (!allowed) return <Navigate to={landingPath(user)} replace />;
  return <>{children}</>;
}
