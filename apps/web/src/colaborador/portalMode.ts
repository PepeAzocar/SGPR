import { createContext, useContext } from 'react';

/** Identificación visible de la sesión de asistencia (Portal Local). */
export interface AssistInfo { id: string; operator: string; reason: string; employeeName: string; rut: string | null; expiresAt: string; readOnly: true }

/**
 * Modo de presentación del portal. El mismo Shell y las mismas páginas sirven al Portal Público
 * (/colaborador, sesión del colaborador) y al Portal Local en modo asistencia (/portal/asistencia,
 * sesión del operador, solo lectura).
 */
export interface PortalMode { base: string; readOnly: boolean; assist: AssistInfo | null }

export const PortalModeCtx = createContext<PortalMode>({ base: '/colaborador', readOnly: false, assist: null });
export const usePortalMode = () => useContext(PortalModeCtx);
/** Ruta interna del portal según el modo (p. ej. to('/vacaciones')). */
export const usePortalPath = () => {
  const { base } = usePortalMode();
  return (p = '') => `${base}${p}`;
};
