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
