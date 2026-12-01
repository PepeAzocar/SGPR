/**
 * POS-04 — Reglas de presentación de la posición (mismo criterio que la API, apps/api/src/positions/position-rules.ts):
 * distribución entre centros de costo, herencia de clasificación desde el cargo y tipos de ubicación física.
 */

/** Tipos de ubicación física (COLEGIO y CLINICA_DENTAL son los códigos ya en uso en los datos). */
export const WORKPLACE_KINDS: Record<string, string> = {
  CASA_MATRIZ: 'Casa Matriz', OFICINA: 'Oficinas', CESFAM: 'CESFAM', CLINICA_DENTAL: 'Clínica odontológica', SALUD_MENTAL: 'Salud mental', COLEGIO: 'Establecimiento educacional', OTRO: 'Otro',
};

export type AllocRow = { costCenterId: string; percentage: string };
export type AllocState = { mode: 'single' | 'none' | 'split'; total: number; pending: number; errors: string[] };

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Estado de la imputación: sin distribución, el 100 % va al centro principal (no hay «pendiente»); con varios
 * centros, la suma debe ser exactamente 100 %, incluir el principal, sin duplicados ni porcentajes ≤ 0.
 */
export function allocationState(principalId: string, rows: AllocRow[]): AllocState {
  const used = rows.filter((r) => r.costCenterId || r.percentage !== '');
  if (!used.length) return { mode: principalId ? 'single' : 'none', total: principalId ? 100 : 0, pending: 0, errors: [] };
  const total = round2(used.reduce((s, r) => s + (Number(r.percentage) || 0), 0));
  const errors: string[] = [];
  if (!principalId) errors.push('Indique el centro de costo principal');
  if (used.some((r) => !r.costCenterId)) errors.push('Cada línea debe indicar un centro de costo');
  if (used.some((r) => !(Number(r.percentage) > 0))) errors.push('Los porcentajes deben ser mayores que 0');
  if (new Set(used.map((r) => r.costCenterId).filter(Boolean)).size !== used.filter((r) => r.costCenterId).length) errors.push('Un centro de costo está repetido');
  if (principalId && !used.some((r) => r.costCenterId === principalId)) errors.push('La distribución debe incluir el centro principal');
  if (total !== 100) errors.push(total < 100 ? `Pendiente por asignar: ${round2(100 - total)} %` : `Exceso: ${round2(total - 100)} %`);
  return { mode: 'split', total, pending: round2(100 - total), errors };
}

/** Campos en que la posición se aparta de su cargo (requieren justificación). */
export function classificationDeviations(cargo: { occupationalFamilyId?: string | null; responsibilityLevelId?: string | null } | null | undefined, form: { occupationalFamilyId?: string; responsibilityLevelId?: string }): string[] {
  if (!cargo) return [];
  const out: string[] = [];
  if (cargo.occupationalFamilyId && (form.occupationalFamilyId || null) !== cargo.occupationalFamilyId) out.push('Familia ocupacional');
  if (cargo.responsibilityLevelId && (form.responsibilityLevelId || null) !== cargo.responsibilityLevelId) out.push('Nivel de responsabilidad');
  return out;
}

/** Ids de la posición y todas sus dependientes (no pueden ser su superior). */
export function descendantsOf(id: string, rows: Array<{ id: string; parentPositionId?: unknown }>): Set<string> {
  const out = new Set<string>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const r of rows) if (r.parentPositionId && out.has(String(r.parentPositionId)) && !out.has(r.id)) { out.add(r.id); grew = true; }
  }
  return out;
}

/** Vigente hoy (sin fechas = vigente). */
export function validToday(row: { status?: string | null; effectiveFrom?: string | null; effectiveTo?: string | null; validAt?: boolean }): boolean {
  if (row.validAt !== undefined) return row.validAt;
  const t = new Date().toLocaleDateString('en-CA');
  return (!row.status || row.status === 'ACTIVE') && (!row.effectiveFrom || String(row.effectiveFrom).slice(0, 10) <= t) && (!row.effectiveTo || String(row.effectiveTo).slice(0, 10) >= t);
}

/**
 * REG-POS — Regímenes laborales permitidos (mismo criterio que la API, regimeSelectionErrors).
 * Lista vacía = sin restricción. Se ofrecen los regímenes activos y vigentes a la fecha, más los ya asignados
 * aunque luego se hayan desactivado (se conservan). Los regímenes de contratos vigentes de la posición quedan
 * fijos mientras exista restricción: al empezar a restringir se incluyen solos y no pueden desmarcarse.
 */
export type RegimeOpt = { id: string; name?: string; code?: string | null; isActive?: boolean; effectiveFrom?: string | null; effectiveTo?: string | null };
export function regimeAvailable(r: RegimeOpt, today: string): boolean {
  const from = r.effectiveFrom?.slice(0, 10), to = r.effectiveTo?.slice(0, 10);
  return r.isActive !== false && !(from && from > today) && !(to && to < today);
}
export function regimeChoices<T extends RegimeOpt>(all: readonly T[] | undefined, selected: readonly string[], inUse: readonly string[], today: string): T[] {
  return (all ?? []).filter((r) => regimeAvailable(r, today) || selected.includes(r.id) || inUse.includes(r.id));
}
export function toggleRegime(selected: readonly string[], id: string, inUse: readonly string[]): string[] {
  if (selected.includes(id)) return inUse.includes(id) ? [...selected] : selected.filter((x) => x !== id);
  return [...new Set([...selected, ...inUse, id])];
}

/**
 * PROF-ESP-01 — Especialidades y profesiones (asociación de muchos a muchos; misma regla que la API).
 * Alcance: ESPECIFICA (profesiones asociadas), EXCLUSIVA (una sola profesión a la vez) o TRANSVERSAL (cualquier profesión).
 */
export const SPECIALTY_SCOPES: Record<string, string> = { ESPECIFICA: 'Específica (profesiones asociadas)', EXCLUSIVA: 'Exclusiva de una profesión', TRANSVERSAL: 'Transversal (cualquier profesión)' };
export const specialtyScope = (row: { attributes?: { alcance?: unknown } | null } | null | undefined): string => {
  const v = row?.attributes?.alcance;
  return v === 'EXCLUSIVA' || v === 'TRANSVERSAL' ? v : 'ESPECIFICA';
};
export type SpecLink = { professionId: string; specialtyId: string };
/** Especialidades seleccionables según las profesiones exigidas: transversales y las asociadas a alguna de ellas. */
export function specialtiesFor<T extends { id: string; attributes?: { alcance?: unknown } | null }>(all: T[], professionIds: string[], links: SpecLink[]): T[] {
  const set = new Set(professionIds);
  const linked = new Set(links.filter((l) => set.has(l.professionId)).map((l) => l.specialtyId));
  return all.filter((s) => specialtyScope(s) === 'TRANSVERSAL' || linked.has(s.id));
}
/** Errores de compatibilidad de los requisitos profesionales (ver specialtyCompatibilityErrors en la API). */
export function specialtyCompatibilityErrors(i: { selected: string[]; previous: string[]; items: Array<{ id: string; catalogType: string; name: string; scope?: string }>; links: SpecLink[] }): string[] {
  const byId = new Map(i.items.map((x) => [x.id, x]));
  const profs = (ids: string[]) => new Set(ids.filter((id) => byId.get(id)?.catalogType === 'PROFESSION'));
  const now = profs(i.selected), before = profs(i.previous);
  const fits = (s: { id: string; scope?: string }, set: Set<string>) => s.scope === 'TRANSVERSAL' || i.links.some((l) => l.specialtyId === s.id && set.has(l.professionId));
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
 * POS-SUP — Posiciones seleccionables como superior: de la misma empresa (la lista ya viene acotada), activas, con
 * vigencia compatible con la de la posición, sin ella misma ni sus dependientes (evita ciclos directos e indirectos).
 * Ocupadas o vacantes por igual; la elegida actualmente se conserva aunque ya no cumpla (no se reescribe lo registrado).
 */
export function parentCandidates<T extends { id: string; status?: string | null; effectiveFrom?: string | null; effectiveTo?: string | null; parentPositionId?: unknown }>(
  all: T[], editing: string | null, current: string | null | undefined, period: { from?: string | null; to?: string | null }): T[] {
  const banned = editing ? descendantsOf(editing, all) : new Set<string>();
  const fits = (p: T) => (!period.to || !p.effectiveFrom || p.effectiveFrom.slice(0, 10) <= period.to) && (!period.from || !p.effectiveTo || p.effectiveTo.slice(0, 10) >= period.from);
  return all.filter((p) => !banned.has(p.id) && ((p.status === 'ACTIVE' && fits(p)) || p.id === current));
}

/**
 * POS-SUP — Alta rápida de una posición superior desde el formulario de otra posición: datos mínimos obligatorios y
 * vigencia compatible con la de la posición de origen (la API aplica además todas las validaciones de Posiciones).
 */
export type QuickParent = { code: string; title: string; departmentId: string; cargoId: string; effectiveFrom: string; effectiveTo: string };
export function quickParentErrors(d: QuickParent, origin: { effectiveFrom?: string | null; effectiveTo?: string | null }): string[] {
  const e: string[] = [];
  if (!d.code.trim()) e.push('Indique el código de la posición superior');
  if (d.title.trim().length < 2) e.push('Indique la denominación de la posición superior');
  if (!d.departmentId) e.push('Seleccione la unidad organizacional');
  if (!d.cargoId) e.push('Seleccione el cargo');
  if (!d.effectiveFrom) e.push('Indique la vigencia desde');
  if (d.effectiveFrom && d.effectiveTo && d.effectiveTo < d.effectiveFrom) e.push('La vigencia hasta no puede ser anterior a la vigencia desde');
  const of = origin.effectiveFrom || null, ot = origin.effectiveTo || null;
  if (d.effectiveFrom && ((ot && d.effectiveFrom > ot) || (of && d.effectiveTo && d.effectiveTo < of)))
    e.push('La vigencia de la posición superior no es compatible con la de la posición que se está registrando');
  return e;
}

/**
 * POS-RAIZ — Presentación única de la posición superior. Sin superior asignada, la posición es raíz de la estructura
 * (el modelo no registra un estado «pendiente de informar»: la ausencia de superior es la condición de raíz).
 */
export const ROOT_POSITION_LABEL = 'Sin superior – Posición raíz';
export const parentPositionLabel = (p: { parentPosition?: { code?: string | null; title?: string | null } | null } | null | undefined): string =>
  p?.parentPosition ? `${p.parentPosition.code ?? ''} ${p.parentPosition.title ?? ''}`.trim() : ROOT_POSITION_LABEL;
