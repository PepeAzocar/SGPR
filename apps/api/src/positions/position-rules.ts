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

/**
 * PROF-ESP-01 — Compatibilidad de las especialidades exigidas por la posición con sus profesiones exigidas.
 * Una especialidad es compatible si es transversal o si tiene una asociación activa (vigente en el período de la
 * posición) con alguna de las profesiones seleccionadas. Se exige al agregar una especialidad; las ya guardadas se
 * conservan, salvo que el cambio quite la profesión que las sustentaba (no se bloquean cambios ajenos a ellas).
 */
export type ReqItem = { id: string; catalogType: string; name: string; scope?: string };
export function specialtyCompatibilityErrors(i: { selected: string[]; previous: string[]; items: ReqItem[]; links: Array<{ professionId: string; specialtyId: string }> }): string[] {
  const byId = new Map(i.items.map((x) => [x.id, x]));
  const profs = (ids: string[]) => new Set(ids.filter((id) => byId.get(id)?.catalogType === 'PROFESSION'));
  const now = profs(i.selected), before = profs(i.previous);
  const fits = (s: ReqItem, set: Set<string>) => s.scope === 'TRANSVERSAL' || i.links.some((l) => l.specialtyId === s.id && set.has(l.professionId));
  const errors: string[] = [];
  for (const id of i.selected) {
    const s = byId.get(id);
    if (!s || s.catalogType !== 'PROFESSIONAL_SPECIALTY' || fits(s, now)) continue;
    if (!i.previous.includes(id)) errors.push(now.size
      ? `La especialidad «${s.name}» no está asociada a ninguna de las profesiones exigidas por la posición (agregue una profesión asociada o elija una especialidad transversal)`
      : `La especialidad «${s.name}» requiere exigir primero una profesión asociada (o elija una especialidad transversal)`);
    else if (fits(s, before)) errors.push(`Quitar la profesión deja sin sustento la especialidad «${s.name}»: quite también la especialidad o mantenga una profesión asociada`);
  }
  return errors;
}

/**
 * DOC-02: versión operativa a una fecha (aprobación y vigencia son eventos distintos): la última APROBADA cuya fecha
 * efectiva ya rige; si no hay, la histórica «No sometida» (anterior a DOC-02, opera mientras se regulariza). Las
 * versiones en borrador, en trámite, rechazadas o aprobadas con vigencia futura no tienen uso operacional.
 * POS-APROB: con `allowLegacy: false` la excepción transitoria «No sometida» se cierra y solo opera una APROBADA.
 */
export function operativeVersion<T extends { version: number; approvalStatus: string; effectiveDate: Date | string }>(versions: T[], onDate: string, opts: { allowLegacy?: boolean } = {}): { version: T | null; legacy: boolean; legacyBlocked: T | null } {
  const day = (d: Date | string) => (typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10));
  const sorted = [...versions].sort((a, b) => b.version - a.version);
  const approved = sorted.find((x) => x.approvalStatus === 'APROBADA' && day(x.effectiveDate) <= onDate);
  if (approved) return { version: approved, legacy: false, legacyBlocked: null };
  const legacy = sorted.find((x) => x.approvalStatus === 'NO_SOMETIDA') ?? null;
  if (legacy && opts.allowLegacy === false) return { version: null, legacy: false, legacyBlocked: legacy };
  return { version: legacy, legacy: !!legacy, legacyBlocked: null };
}

/**
 * POS-APROB: interruptor del cierre de la excepción transitoria. Apagado (por defecto) = las versiones históricas
 * «No sometidas» siguen sirviendo para contratar, con advertencia. Encendido (`POSITION_REQUIRE_APPROVED=on` en .env y
 * API reiniciada) = todo contrato nuevo o cambio de posición exige una versión APROBADA y vigente.
 */
export function legacyPositionVersionsAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.POSITION_REQUIRE_APPROVED ?? '').trim().toLowerCase() !== 'on';
}
