import { GLOBAL_SCOPE } from '../common/security/employer-scope.js';

interface ScopeHolder { userId?: string; role?: string | null; permissions?: string[] | null }
interface ScopeDb { userLegalEntityScope: { findMany(a: { where: { userId: string }; select: { legalEntityId: true } }): Promise<Array<{ legalEntityId: string }>> } }

/**
 * MNT-01 — Alcance por empresa de los datos maestros (OBLIGATORIO).
 * - null = sin restricción: privilegio explícito payroll.scope.global, o ADMIN legado (excepción documentada,
 *   igual que Estructura y Posiciones: el propio administrador no puede asignarse alcance por segregación de funciones).
 * - Lista de empresas: las asignadas al usuario (UserLegalEntityScope). Sin asignaciones = ninguna empresa: solo ve y
 *   opera los registros comunes (sin empresa).
 * Los registros comunes (sin empresa) son catálogos compartidos: visibles para todos y modificables por quien tiene el
 * permiso del mantenedor; convertir un registro de una empresa en común exige alcance sin restricción.
 */
export async function masterScope(db: ScopeDb, user: ScopeHolder | null | undefined): Promise<string[] | null> {
  // Llamadas internas de servicio con el rol ADMIN sintético (p. ej. denominaciones de nivel en Estructura) conservan
  // su comportamiento; una identidad desconocida no tiene alcance.
  if (user?.role === 'ADMIN') return null;
  if (!user?.userId) return [];
  if ((user.permissions ?? []).includes(GLOBAL_SCOPE)) return null;
  return (await db.userLegalEntityScope.findMany({ where: { userId: user.userId }, select: { legalEntityId: true } })).map((r) => r.legalEntityId);
}

/** ¿La empresa (null = común) es visible para el alcance? */
export const inScope = (scope: string[] | null, company: string | null | undefined) => scope === null || !company || scope.includes(company);
