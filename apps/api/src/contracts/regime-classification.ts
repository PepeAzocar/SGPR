/**
 * MREG-01 — Clasificación de la relación contractual antes del formulario (empleador + régimen).
 * Regla pura, sin reglas legales nuevas: decide si el régimen se puede FORMALIZAR en el módulo
 * Contratos según su perfil de contratación (OPERATIVO / PREPARADO / INACTIVO), la compatibilidad
 * configurada del empleador y la pertenencia de la categoría y la modalidad al régimen.
 */
export const HIRING_STATUS = ['OPERATIVO', 'PREPARADO', 'INACTIVO'] as const;
export type HiringStatus = (typeof HIRING_STATUS)[number];

export const DEFAULT_BLOCKED_MESSAGE =
  'Régimen preparado para configuración contractual. La formalización estará disponible una vez incorporadas y validadas sus reglas específicas.';

export type ClassificationInput = {
  regime: { id: string; code: string; name: string; isActive: boolean; engineRegime: string | null } | null;
  profile: { code: string; hiringStatus: string; blockedMessage: string | null; employerNatures?: string[] } | null;
  /** Naturaleza jurídica del empleador (NULL: no informada; la revisión lo exige cuando el régimen depende de ella). */
  employerNature?: string | null;
  /** Regímenes configurados para el empleador; null = sin configuración (sin restricción adicional). */
  employerRegimeIds: string[] | null;
  employerName?: string | null;
  staffCategory?: { laborRegimeId: string; isActive: boolean; code: string } | null;
  contractType?: { laborRegimeId: string; isActive: boolean; code: string } | null;
};

export type ClassificationResult = {
  /** Se puede formalizar (crear el contrato) con este empleador y régimen. */
  formalizable: boolean;
  /** El régimen está preparado: clasificación y estructura visibles, formalización bloqueada. */
  preparatory: boolean;
  /** Impedimentos de la clasificación (empleador, régimen, categoría o modalidad). */
  blockers: string[];
  /** Mensaje del régimen preparado (formalización bloqueada); null si no aplica. */
  blockedMessage: string | null;
};

export function classifyHiring(i: ClassificationInput): ClassificationResult {
  const blockers: string[] = [];
  const r = i.regime;
  if (!r) return { formalizable: false, preparatory: false, blockers: ['Régimen laboral inexistente'], blockedMessage: null };
  // Honorarios: prestación de servicios, no contrato laboral; se administra en su módulo.
  if (r.code === 'HONORARIOS' || r.engineRegime === 'HONORARIOS') {
    return { formalizable: false, preparatory: false, blockers: ['Las prestaciones a honorarios se administran en el módulo Honorarios; no se registran como contrato laboral'], blockedMessage: null };
  }
  if (!r.isActive) blockers.push(`El régimen ${r.name} no está activo`);
  const status = i.profile?.hiringStatus;
  if (!i.profile || status === 'INACTIVO') blockers.push(`El régimen ${r.name} no está habilitado para la contratación laboral en este módulo`);
  if (i.employerRegimeIds && !i.employerRegimeIds.includes(r.id)) {
    blockers.push(`El empleador${i.employerName ? ` ${i.employerName}` : ''} no tiene habilitado el régimen ${r.name}`);
  }
  // MREG-04: la normativa depende de la naturaleza del empleador (p. ej., asistentes: SLEP → Ley 21.109).
  const natures = i.profile?.employerNatures ?? [];
  if (natures.length && i.employerNature && !natures.includes(i.employerNature)) {
    blockers.push(`${r.name} no se aplica a un empleador de naturaleza ${i.employerNature}`);
  }
  if (i.staffCategory && i.staffCategory.laborRegimeId !== r.id) blockers.push(`La categoría o estamento ${i.staffCategory.code} no pertenece al régimen ${r.name}`);
  if (i.contractType && i.contractType.laborRegimeId !== r.id) blockers.push(`La modalidad ${i.contractType.code} no pertenece al régimen ${r.name}`);
  const preparatory = status === 'PREPARADO';
  const blockedMessage = preparatory ? i.profile?.blockedMessage || DEFAULT_BLOCKED_MESSAGE : null;
  return { formalizable: blockers.length === 0 && status === 'OPERATIVO', preparatory, blockers, blockedMessage };
}
