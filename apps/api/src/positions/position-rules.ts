/**
 * POS-04 — Reglas puras de la posición (sin acceso a datos), compartidas por el servicio y sus pruebas:
 * distribución entre centros de costo, herencia de clasificación desde el cargo y compatibilidad de vigencias.
 */

export type Allocation = { costCenterId: string; percentage: number };

/** Errores de la distribución entre centros de costo (vacía = 100 % al centro principal). */
export function allocationErrors(principalId: string | null | undefined, allocations: Allocation[] | undefined): string[] {
  const list = allocations ?? [];
  if (!list.length) return [];
  const errors: string[] = [];
  if (!principalId) errors.push('Indique el centro de costo principal antes de distribuir entre varios centros');
  if (list.some((a) => !a.costCenterId)) errors.push('Cada línea de la distribución debe indicar un centro de costo');
  if (list.some((a) => !(Number(a.percentage) > 0))) errors.push('Los porcentajes de la distribución deben ser mayores que 0 (sin negativos ni ceros)');
  if (new Set(list.map((a) => a.costCenterId)).size !== list.length) errors.push('Un centro de costo figura más de una vez en la distribución');
  const total = Math.round(list.reduce((s, a) => s + Number(a.percentage || 0), 0) * 100) / 100;
  if (total !== 100) errors.push(`La distribución entre centros de costo debe sumar exactamente 100 % (suma ${total} %, ${total < 100 ? `pendiente ${Math.round((100 - total) * 100) / 100} %` : `exceso ${Math.round((total - 100) * 100) / 100} %`})`);
  if (principalId && !list.some((a) => a.costCenterId === principalId)) errors.push('El centro de costo principal debe formar parte de la distribución');
  return errors;
}

/** Campos de clasificación en que la posición se aparta de lo definido en su cargo (excepción que exige justificación). */
export function classificationDeviations(
  cargo: { occupationalFamilyId: string | null; responsibilityLevelId: string | null } | null,
  position: { occupationalFamilyId: string | null | undefined; responsibilityLevelId: string | null | undefined },
): string[] {
  if (!cargo) return [];
  const out: string[] = [];
  if (cargo.occupationalFamilyId && (position.occupationalFamilyId ?? null) !== cargo.occupationalFamilyId) out.push('Familia ocupacional');
  if (cargo.responsibilityLevelId && (position.responsibilityLevelId ?? null) !== cargo.responsibilityLevelId) out.push('Nivel de responsabilidad');
  return out;
}

const day = (d: Date | string | null | undefined) => (d ? (typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10)) : null);

/** Dos vigencias [desde, hasta] (hasta vacío = indefinida) se superponen al menos un día. */
export function validityOverlaps(a: { from: Date | string | null | undefined; to: Date | string | null | undefined }, b: { from: Date | string | null | undefined; to: Date | string | null | undefined }) {
  const af = day(a.from) ?? '0000-01-01', at = day(a.to) ?? '9999-12-31', bf = day(b.from) ?? '0000-01-01', bt = day(b.to) ?? '9999-12-31';
  return af <= bt && bf <= at;
}

/** Un elemento referenciado está vigente en algún momento de la vigencia de la posición. */
export function referenceValidFor(ref: { effectiveFrom: Date | string | null; effectiveTo: Date | string | null }, pos: { from: Date | string | null | undefined; to: Date | string | null | undefined }) {
  return validityOverlaps({ from: ref.effectiveFrom, to: ref.effectiveTo }, pos);
}

/** Ancestros de una posición siguiendo la dependencia (para detectar ciclos); se detiene ante un ciclo existente. */
export function wouldCreateCycle(positionId: string | null, parentId: string, parentOf: (id: string) => string | null | undefined): boolean {
  if (positionId && parentId === positionId) return true;
  const seen = new Set<string>();
  let cur: string | null | undefined = parentId;
  while (cur) {
    if (positionId && cur === positionId) return true;
    if (seen.has(cur)) return true;
    seen.add(cur);
    cur = parentOf(cur);
  }
  return false;
}

/**
 * REG-POS — Regímenes laborales permitidos de la posición. Lista vacía = sin restricción (se admite cualquier
 * régimen). Un régimen que se AGREGA debe existir y estar activo y vigente a la fecha; los ya asignados se conservan
 * aunque luego se hayan desactivado (no se reescribe la historia). El régimen de un contrato vigente es inmutable:
 * una lista con restricción no puede excluir el régimen de un contrato vigente de la posición.
 */
export type RegimeRef = { id: string; name: string; isActive: boolean; effectiveFrom: Date | string | null; effectiveTo: Date | string | null };
export function regimeSelectionErrors(i: { selected: string[]; previous: string[]; inUse: string[]; regimes: RegimeRef[]; today: string }): string[] {
  const errors: string[] = [];
  const selected = [...new Set(i.selected)];
  const byId = new Map(i.regimes.map((r) => [r.id, r]));
  const day = (v: Date | string | null) => (v ? (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10) : null);
  for (const id of selected) {
    const r = byId.get(id);
    if (!r) { errors.push('Un régimen laboral permitido no existe'); continue; }
    if (i.previous.includes(id)) continue;
    const from = day(r.effectiveFrom), to = day(r.effectiveTo);
    if (!r.isActive || (from && from > i.today) || (to && to < i.today)) errors.push(`El régimen laboral «${r.name}» no está activo ni vigente: no puede agregarse`);
  }
  if (selected.length) {
    const excluded = [...new Set(i.inUse)].filter((id) => !selected.includes(id));
    if (excluded.length) errors.push(`La posición tiene contratos vigentes con el régimen ${excluded.map((id) => `«${byId.get(id)?.name ?? id}»`).join(', ')}: no puede quedar fuera de los regímenes permitidos (el régimen del contrato vigente es inmutable)`);
  }
  return [...new Set(errors)];
}
