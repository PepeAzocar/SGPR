import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { landingPath } from '../auth/landing';
import { useMaintainerFor } from '../api/masterData';

/**
 * Acceso por rol legado o, en la consolidación RBAC, por el permiso equivalente.
 * MNT-01: `maintainer` (recurso del mantenedor) admite además a quien la API reconoce con permiso de consulta
 * granular (masterdata.<área>.view); la API vuelve a validar cada operación.
 */
export function RequireRole({ roles, permission, maintainer, children }: { roles: Array<'ADMIN' | 'RRHH' | 'EMPLOYEE'>; permission?: string; maintainer?: string; children: ReactNode }) {
  const { user } = useAuth();
  const allowed = !!user && (roles.includes(user.role) || (!!permission && (user.permissions ?? []).includes(permission)));
  const md = useMaintainerFor(!allowed && maintainer ? maintainer : null);
  if (allowed) return <>{children}</>;
  if (maintainer && user && !md.loaded) return <p className="hint">Verificando acceso…</p>;
  if (maintainer && md.def?.can.view) return <>{children}</>;
  return <Navigate to={landingPath(user)} replace />;
}
