/**
 * FICHA-ACC: contexto de la persona seleccionada en la Ficha del Colaborador.
 *
 * Una persona natural tiene UNA identidad (Employee, RUN normalizado) y puede tener relaciones de distinta
 * naturaleza con uno o más empleadores:
 *  - LABORAL: contratos de trabajo (tabla Contract), regidos por el régimen laboral que corresponda.
 *  - HONORARIOS: contratos de prestación de servicios (tabla hon_contrato), sin vínculo de subordinación.
 * Las relaciones NO se mezclan: los honorarios nunca se presentan como contrato laboral ni al revés.
 * Este módulo solo clasifica; no crea, fusiona ni modifica registros.
 */

export type RelationKind = 'LABORAL' | 'HONORARIOS';
export type RelationType = 'LABORAL' | 'HONORARIOS' | 'LABORAL_Y_HONORARIOS' | 'SIN_RELACION';

export interface LaborRow { id: string; legalEntityId: string; startDate: Date; endDate: Date | null; isActive: boolean }
export interface HonRow { id: string; legalEntityId: string; status: string; startDate: Date; endDate: Date }

const day = (d: Date) => d.toISOString().slice(0, 10);

/** Contrato laboral vigente a la fecha: iniciado, no terminado y activo. */
export function laborActive(c: LaborRow, today: string): boolean {
  return c.isActive && day(c.startDate) <= today && (!c.endDate || day(c.endDate) >= today);
}

/** Prestación de honorarios vigente: estado VIGENTE del módulo Honorarios (la fuente de verdad es su ciclo). */
export function honActive(c: HonRow): boolean {
  return c.status === 'VIGENTE';
}

/** Filtra por el alcance de empresas del usuario (null = sin restricción). */
export function inScope<T extends { legalEntityId: string }>(rows: T[], scope: string[] | null): T[] {
  return scope ? rows.filter((r) => scope.includes(r.legalEntityId)) : rows;
}

/**
 * ¿Puede el usuario consultar a esta persona? Con alcance restringido, la persona debe tener alguna relación
 * (laboral o de honorarios) con una empresa del alcance. Una persona sin ninguna relación registrada (recién
 * ingresada) sigue el criterio de la ficha existente y se puede consultar.
 */
export function canSeePerson(labor: Array<{ legalEntityId: string }>, hon: Array<{ legalEntityId: string }>, scope: string[] | null): boolean {
  if (!scope) return true;
  if (!labor.length && !hon.length) return true;
  return inScope(labor, scope).length > 0 || inScope(hon, scope).length > 0;
}

/** Tipo de relación según los registros visibles (los honorarios solo cuentan si el usuario puede verlos). */
export function relationType(labor: number, hon: number | null): RelationType {
  const h = hon ?? 0;
  if (labor && h) return 'LABORAL_Y_HONORARIOS';
  if (labor) return 'LABORAL';
  if (h) return 'HONORARIOS';
  return 'SIN_RELACION';
}

export const RELATION_LABEL: Record<RelationType, string> = {
  LABORAL: 'Colaborador con contrato de trabajo',
  HONORARIOS: 'Prestador de servicios a honorarios (sin contrato de trabajo)',
  LABORAL_Y_HONORARIOS: 'Colaborador con contrato de trabajo y prestación de servicios a honorarios',
  SIN_RELACION: 'Persona sin relaciones laborales ni de honorarios registradas',
};

/** Empleadores vinculados, indicando por qué tipo de relación (sin duplicar la empresa). */
export function employersOf(labor: LaborRow[], hon: HonRow[] | null, names: Map<string, { name: string; rut: string | null }>) {
  const out = new Map<string, { legalEntityId: string; name: string; rut: string | null; relations: RelationKind[] }>();
  const add = (id: string, kind: RelationKind) => {
    const cur = out.get(id) ?? { legalEntityId: id, name: names.get(id)?.name ?? id, rut: names.get(id)?.rut ?? null, relations: [] };
    if (!cur.relations.includes(kind)) cur.relations.push(kind);
    out.set(id, cur);
  };
  labor.forEach((c) => add(c.legalEntityId, 'LABORAL'));
  (hon ?? []).forEach((c) => add(c.legalEntityId, 'HONORARIOS'));
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, 'es'));
}
