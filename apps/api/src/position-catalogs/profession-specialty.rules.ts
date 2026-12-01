/**
 * PROF-ESP-01 — Reglas puras de la asociación de muchos a muchos entre profesiones y especialidades.
 *
 * Alcance de la especialidad (attributes.alcance del catálogo PROFESSIONAL_SPECIALTY):
 * - ESPECIFICA (por defecto): aplica a las profesiones con las que tiene una asociación activa y vigente (una o varias).
 * - EXCLUSIVA: aplica a una sola profesión a la vez (no admite asociaciones activas superpuestas con otra profesión).
 * - TRANSVERSAL: aplica a cualquier profesión (las asociaciones son referenciales).
 *
 * La asociación describe el catálogo: no constituye una acreditación profesional del colaborador.
 */
export type SpecialtyScope = 'ESPECIFICA' | 'EXCLUSIVA' | 'TRANSVERSAL';
export const SPECIALTY_SCOPES: Record<SpecialtyScope, string> = {
  ESPECIFICA: 'Específica (profesiones asociadas)', EXCLUSIVA: 'Exclusiva de una profesión', TRANSVERSAL: 'Transversal (cualquier profesión)',
};
export const scopeOf = (attributes: unknown): SpecialtyScope => {
  const v = attributes && typeof attributes === 'object' ? (attributes as Record<string, unknown>).alcance : null;
  return v === 'EXCLUSIVA' || v === 'TRANSVERSAL' ? v : 'ESPECIFICA';
};

type D = Date | string | null | undefined;
const day = (d: D) => (d ? (typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10)) : null);
export const periodsOverlap = (a: { effectiveFrom: D; effectiveTo: D }, b: { effectiveFrom: D; effectiveTo: D }) =>
  (day(a.effectiveFrom) ?? '0000-01-01') <= (day(b.effectiveTo) ?? '9999-12-31') && (day(b.effectiveFrom) ?? '0000-01-01') <= (day(a.effectiveTo) ?? '9999-12-31');

export type LinkRef = { id?: string; professionId: string; specialtyId: string; status: string; effectiveFrom: D; effectiveTo: D };
export type ItemRef = { id: string; catalogType: string; code: string; name: string; status: string; effectiveFrom: D; effectiveTo: D; attributes?: unknown };

/**
 * Errores de una asociación nueva o modificada.
 * - `activating`: la asociación queda activa por esta operación (alta o reactivación): exige profesión y especialidad activas.
 * - `others`: las demás asociaciones de la especialidad (de cualquier profesión).
 */
export function linkErrors(i: { link: LinkRef; others: LinkRef[]; profession: ItemRef | null; specialty: ItemRef | null; activating: boolean; professionName?: (id: string) => string }): string[] {
  const e: string[] = [];
  const { link, profession: p, specialty: s } = i;
  if (!p || p.catalogType !== 'PROFESSION') e.push('La profesión indicada no existe en el catálogo de Profesiones');
  if (!s || s.catalogType !== 'PROFESSIONAL_SPECIALTY') e.push('La especialidad indicada no existe en el catálogo de Especialidades profesionales');
  if (!link.effectiveFrom) e.push('La asociación requiere vigencia desde');
  if (link.effectiveFrom && link.effectiveTo && day(link.effectiveTo)! < day(link.effectiveFrom)!) e.push('La vigencia hasta no puede ser anterior a la vigencia desde');
  if (e.length) return e;
  if (link.status === 'ACTIVE') {
    if (i.activating && p!.status !== 'ACTIVE') e.push(`La profesión «${p!.name}» está inactiva: no admite nuevas asociaciones`);
    if (i.activating && s!.status !== 'ACTIVE') e.push(`La especialidad «${s!.name}» está inactiva: no admite nuevas asociaciones`);
    if (!periodsOverlap(link, p!)) e.push(`La vigencia de la asociación no coincide con la vigencia de la profesión «${p!.name}»`);
    if (!periodsOverlap(link, s!)) e.push(`La vigencia de la asociación no coincide con la vigencia de la especialidad «${s!.name}»`);
    const active = i.others.filter((o) => o.id !== link.id && o.status === 'ACTIVE' && periodsOverlap(o, link));
    if (active.some((o) => o.professionId === link.professionId)) e.push(`Ya existe una asociación activa de «${p!.name}» con «${s!.name}» en ese período`);
    const rival = active.find((o) => o.professionId !== link.professionId);
    if (scopeOf(s!.attributes) === 'EXCLUSIVA' && rival) e.push(`La especialidad «${s!.name}» es exclusiva y ya está asociada a ${i.professionName ? `«${i.professionName(rival.professionId)}»` : 'otra profesión'} en ese período`);
  }
  return e;
}

/** Cambio del alcance de una especialidad a EXCLUSIVA: no puede tener asociaciones activas superpuestas con distintas profesiones. */
export function exclusiveScopeErrors(name: string, links: LinkRef[]): string[] {
  const act = links.filter((l) => l.status === 'ACTIVE');
  for (const a of act) for (const b of act) if (a.professionId < b.professionId && periodsOverlap(a, b))
    return [`La especialidad «${name}» tiene asociaciones activas simultáneas con más de una profesión: cierre las que sobran antes de marcarla como exclusiva`];
  return [];
}
