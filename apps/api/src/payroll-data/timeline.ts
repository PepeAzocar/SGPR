/**
 * Clases de Datos de Nómina (B4): reglas puras de vigencia. Construyen los tramos
 * con vigencia de cada elemento a partir de las estructuras de Gestión de Personas
 * (contrato + anexos + eventos, afiliaciones, cuentas, empleador) y planifican la
 * conciliación idempotente contra lo ya registrado. No acceden a la base: PostgreSQL
 * aplica las mismas reglas estructurales (sin traslapes, inmutabilidad, alcance).
 *
 * Las fechas son días calendario 'YYYY-MM-DD'; ambos extremos son inclusivos y
 * `null` en validTo significa vigencia abierta.
 */
export type Day = string;

export type DataValue =
  | { kind: 'numeric'; value: string }
  | { kind: 'text'; value: string }
  | { kind: 'date'; value: Day }
  | { kind: 'bool'; value: boolean }
  | { kind: 'ref'; value: string };

export type DataOrigin =
  | 'CONTRACT'
  | 'CONTRACT_ANNEX'
  | 'EMPLOYEE_EVENT'
  | 'AFP_AFFILIATION'
  | 'HEALTH_AFFILIATION'
  | 'BANK_ACCOUNT'
  | 'EMPLOYEE'
  | 'LEGAL_ENTITY'
  | 'MANUAL'
  | 'PENSION_SAVING'
  | 'LEAVE'
  | 'SUPPLEMENTAL'
  | 'BIENNIUM'
  | 'MEDICAL_LEAVE'
  | 'UNION_AFFILIATION'
  | 'FAMILY_ALLOWANCE'
  | 'JUDICIAL_RETENTION';

export interface Provenance {
  origin: DataOrigin;
  sourceTable: string;
  sourceId: string;
  sourceEventType: string | null;
  sourceEventId: string | null;
}

export interface Subject {
  employeeId: string | null;
  contractId: string | null;
  legalEntityId: string | null;
  /** Instancia dentro del sujeto (elementos multiInstance, p. ej. producto APV). */
  instanceKey?: string | null;
}

export interface PlannedSegment extends Provenance, Subject {
  itemCode: string;
  validFrom: Day;
  validTo: Day | null;
  value: DataValue;
  sourceKey: string;
}

/** Límite inferior técnico para atributos sin vigencia en su origen (p. ej. el RUT). */
export const ORIGIN_OF_TIME: Day = '1900-01-01';

const DAY_MS = 24 * 60 * 60 * 1000;

export const dayOf = (d: Date): Day => d.toISOString().slice(0, 10);

export function addDays(day: Day, n: number): Day {
  return dayOf(new Date(Date.parse(`${day}T00:00:00.000Z`) + n * DAY_MS));
}

/** Número decimal canónico (sin ceros sobrantes) o null si el texto no es un número. */
export function canonicalNumber(raw: string | number | null | undefined): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const negative = s.startsWith('-');
  let [int, frac = ''] = (negative ? s.slice(1) : s).split('.');
  int = int.replace(/^0+(?=\d)/, '');
  frac = frac.replace(/0+$/, '');
  const body = frac ? `${int}.${frac}` : int;
  return negative && body !== '0' ? `-${body}` : body;
}

export function sameValue(a: DataValue, b: DataValue): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'numeric') return canonicalNumber(a.value) === canonicalNumber(b.value as string);
  return a.value === b.value;
}

export const subjectKey = (s: Subject) => `${s.contractId ?? s.employeeId ?? s.legalEntityId ?? ''}${s.instanceKey ? `#${s.instanceKey}` : ''}`;

export function sourceKeyOf(itemCode: string, subject: Subject, validFrom: Day, p: Provenance): string {
  return `${itemCode}|${subjectKey(subject)}|${validFrom}|${p.sourceTable}:${p.sourceId}`;
}

const covers = (from: Day, to: Day | null, day: Day) => from <= day && (to === null || to >= day);

// ---------------------------------------------------------------------------
// Capas con vigencia: un valor base sobre un rango, sobrescrito por cambios con
// fecha. Para un día rige el cambio de vigencia desde más reciente que lo cubre;
// a igual fecha prevalece el registrado después (mismo criterio que los anexos).
// ---------------------------------------------------------------------------
export interface Layer {
  from: Day;
  to: Day | null;
  value: DataValue;
  recordedAt: number;
  prov: Provenance;
}

export interface Segment {
  from: Day;
  to: Day | null;
  value: DataValue;
  prov: Provenance;
}

export function layered(range: { from: Day; to: Day | null }, base: { value: DataValue; prov: Provenance } | null, overrides: Layer[]): Segment[] {
  const inRange = overrides.filter((o) => (range.to === null || o.from <= range.to) && (o.to === null || o.to >= range.from));
  const points = new Set<Day>([range.from]);
  for (const o of inRange) {
    if (o.from > range.from) points.add(o.from);
    if (o.to !== null && (range.to === null || o.to < range.to)) points.add(addDays(o.to, 1));
  }
  const starts = [...points].sort();
  const winnerAt = (day: Day) =>
    inRange
      .filter((o) => covers(o.from, o.to, day))
      .sort((a, b) => (a.from === b.from ? b.recordedAt - a.recordedAt : a.from < b.from ? 1 : -1))[0];

  const out: Segment[] = [];
  starts.forEach((start, i) => {
    const end = i + 1 < starts.length ? addDays(starts[i + 1], -1) : range.to;
    const w = winnerAt(start);
    const pick = w ? { value: w.value, prov: w.prov } : base;
    if (!pick) return;
    const last = out[out.length - 1];
    if (last && last.to !== null && addDays(last.to, 1) === start && sameValue(last.value, pick.value)
        && last.prov.sourceTable === pick.prov.sourceTable && last.prov.sourceId === pick.prov.sourceId) {
      last.to = end;
    } else {
      out.push({ from: start, to: end, value: pick.value, prov: pick.prov });
    }
  });
  return out;
}

// ---------------------------------------------------------------------------
// Clase CTR: contrato + anexos ACTIVOS (AgreementEventValue con imputación) +
// eventos APLICADOS del colaborador sobre ese contrato.
// ---------------------------------------------------------------------------
export interface ContractSource {
  id: string;
  employeeId: string;
  legalEntityId: string;
  laborRegimeId: string;
  contractTypeId: string;
  staffCategoryId: string;
  positionId: string;
  costCenterId: string | null;
  startDate: Day;
  endDate: Day | null;
  baseSalary: string;
  weeklyHours: number;
  /** C2 (D8): modalidad de gratificación pactada (ART_47 / ART_50) o null. */
  gratificationMode?: string | null;
}

export interface AnnexValueSource {
  id: string;
  annexId: string;
  imputationTarget: string;
  newValue: string | null;
  newReferenceId: string | null;
  effectiveFrom: Day;
  effectiveTo: Day | null;
  createdAt: number;
}

/** MREG-05: segmentos de los perfiles del régimen (APS: categoría y nivel; docente: horas de aula). */
export interface ProfileSegmentSource {
  itemCode: 'CTR.CATEGORIA_FUNCIONARIA' | 'CTR.NIVEL' | 'CTR.HORAS_AULA';
  sourceTable: 'ApsContractProfile' | 'TeacherContractProfile';
  sourceId: string;
  value: DataValue;
  from: Day;
  to: Day | null;
}

export interface EventChangeSource {
  eventId: string;
  changeId: string;
  fieldCode: string;
  newValue: string | null;
  newReferenceId: string | null;
  effectiveDate: Day;
  createdAt: number;
}

/** Cambios contractuales que un evento de colaborador aplica con vigencia. */
export const EVENT_CONTRACT_FIELDS: Record<string, string> = {
  BASE_SALARY: 'CTR.SUELDO_BASE',
  WEEKLY_HOURS: 'CTR.JORNADA_SEMANAL',
};

const ANNEX_TARGET_ITEMS: Record<string, string> = {
  CONTRACT_BASE_SALARY: 'CTR.SUELDO_BASE',
  CONTRACT_WEEKLY_HOURS: 'CTR.JORNADA_SEMANAL',
  CONTRACT_COST_CENTER: 'CTR.CENTRO_COSTO',
  CONTRACT_POSITION: 'CTR.POSICION',
};

const ITEM_KIND: Record<string, DataValue['kind']> = {
  'CTR.SUELDO_BASE': 'numeric',
  'CTR.JORNADA_SEMANAL': 'numeric',
  'CTR.CENTRO_COSTO': 'ref',
  'CTR.POSICION': 'ref',
};

/** Valor tipado de un cambio (anexo o evento) para un elemento; null si no es válido. */
export function changeValue(itemCode: string, newValue: string | null, newReferenceId: string | null): DataValue | null {
  const kind = ITEM_KIND[itemCode];
  if (kind === 'ref') {
    const ref = newReferenceId ?? newValue;
    return ref ? { kind: 'ref', value: ref } : null;
  }
  const n = canonicalNumber(newValue);
  if (n === null || n.startsWith('-')) return null;
  if (itemCode === 'CTR.JORNADA_SEMANAL' && (n.includes('.') || Number(n) < 1 || Number(n) > 168)) return null;
  return { kind: 'numeric', value: n };
}

export function contractTimeline(
  c: ContractSource,
  annexValues: AnnexValueSource[],
  eventChanges: EventChangeSource[],
  positionDepartments: Record<string, string | null>,
  profiles: ProfileSegmentSource[] = [],
): PlannedSegment[] {
  const range = { from: c.startDate, to: c.endDate };
  const subject: Subject = { employeeId: c.employeeId, contractId: c.id, legalEntityId: null, instanceKey: null };
  const contractProv: Provenance = { origin: 'CONTRACT', sourceTable: 'Contract', sourceId: c.id, sourceEventType: null, sourceEventId: null };
  const segments: Array<{ itemCode: string } & Segment> = [];
  const whole = (itemCode: string, value: DataValue) => segments.push({ itemCode, from: range.from, to: range.to, value, prov: contractProv });

  whole('CTR.EMPLEADOR', { kind: 'ref', value: c.legalEntityId });
  whole('CTR.REGIMEN', { kind: 'ref', value: c.laborRegimeId });
  whole('CTR.CALIDAD', { kind: 'ref', value: c.contractTypeId });
  whole('CTR.ESTAMENTO', { kind: 'ref', value: c.staffCategoryId });
  whole('CTR.FECHA_INICIO', { kind: 'date', value: c.startDate });
  if (c.endDate) whole('CTR.FECHA_TERMINO', { kind: 'date', value: c.endDate });
  if (c.gratificationMode) whole('CTR.GRATIF_MODALIDAD', { kind: 'text', value: c.gratificationMode });

  const overrides: Record<string, Layer[]> = {};
  for (const v of annexValues) {
    const itemCode = ANNEX_TARGET_ITEMS[v.imputationTarget];
    const value = itemCode ? changeValue(itemCode, v.newValue, v.newReferenceId) : null;
    if (!itemCode || !value) continue;
    (overrides[itemCode] ??= []).push({
      from: v.effectiveFrom, to: v.effectiveTo, value, recordedAt: v.createdAt,
      prov: { origin: 'CONTRACT_ANNEX', sourceTable: 'AgreementEventValue', sourceId: v.id, sourceEventType: 'ContractAnnex', sourceEventId: v.annexId },
    });
  }
  for (const e of eventChanges) {
    const itemCode = EVENT_CONTRACT_FIELDS[e.fieldCode];
    const value = itemCode ? changeValue(itemCode, e.newValue, e.newReferenceId) : null;
    if (!itemCode || !value) continue;
    (overrides[itemCode] ??= []).push({
      from: e.effectiveDate, to: null, value, recordedAt: e.createdAt,
      prov: { origin: 'EMPLOYEE_EVENT', sourceTable: 'EmployeeEventChange', sourceId: e.changeId, sourceEventType: 'EmployeeEvent', sourceEventId: e.eventId },
    });
  }

  const base: Record<string, DataValue | null> = {
    'CTR.SUELDO_BASE': changeValue('CTR.SUELDO_BASE', c.baseSalary, null),
    'CTR.JORNADA_SEMANAL': { kind: 'numeric', value: String(c.weeklyHours) },
    'CTR.POSICION': { kind: 'ref', value: c.positionId },
    'CTR.CENTRO_COSTO': c.costCenterId ? { kind: 'ref', value: c.costCenterId } : null,
  };
  for (const [itemCode, value] of Object.entries(base)) {
    for (const s of layered(range, value ? { value, prov: contractProv } : null, overrides[itemCode] ?? [])) segments.push({ itemCode, ...s });
  }

  // El área es el departamento de la posición vigente: sigue sus tramos.
  const areas: Segment[] = [];
  for (const p of segments.filter((s) => s.itemCode === 'CTR.POSICION')) {
    const dept = positionDepartments[(p.value as { value: string }).value] ?? null;
    if (!dept) continue;
    const last = areas[areas.length - 1];
    if (last && last.to !== null && addDays(last.to, 1) === p.from && last.value.value === dept && last.prov.sourceId === p.prov.sourceId) last.to = p.to;
    else areas.push({ from: p.from, to: p.to, value: { kind: 'ref', value: dept }, prov: p.prov });
  }
  for (const a of areas) segments.push({ itemCode: 'CTR.AREA', ...a });

  // MREG-05: versiones de perfil acotadas a la vigencia del contrato (cada una desde su Fecha Efectiva).
  for (const p of profiles) {
    const from = p.from > range.from ? p.from : range.from;
    const to = range.to === null ? p.to : p.to === null || p.to > range.to ? range.to : p.to;
    if (to !== null && to < from) continue;
    segments.push({ itemCode: p.itemCode, from, to, value: p.value, prov: { origin: 'CONTRACT', sourceTable: p.sourceTable, sourceId: p.sourceId, sourceEventType: null, sourceEventId: null } });
  }

  return segments.map((s) => ({
    itemCode: s.itemCode, ...subject, validFrom: s.from, validTo: s.to, value: s.value, ...s.prov,
    sourceKey: sourceKeyOf(s.itemCode, subject, s.from, s.prov),
  }));
}

/** Valor vigente de un elemento CTR a una fecha (acotada al rango del contrato). */
export function valueOn(segments: PlannedSegment[], itemCode: string, day: Day): PlannedSegment | null {
  return segments.find((s) => s.itemCode === itemCode && covers(s.validFrom, s.validTo, day)) ?? null;
}

export function clampToContract(c: { startDate: Day; endDate: Day | null }, day: Day): Day {
  if (day < c.startDate) return c.startDate;
  if (c.endDate && day > c.endDate) return c.endDate;
  return day;
}

// ---------------------------------------------------------------------------
// Atributos de colaborador / empleador: un tramo por fila de origen con vigencia.
// ---------------------------------------------------------------------------
export function rowSegment(itemCode: string, subject: Subject, from: Day, to: Day | null, value: DataValue | null, prov: Provenance): PlannedSegment[] {
  if (!value) return [];
  return [{ itemCode, ...subject, validFrom: from, validTo: to, value, ...prov, sourceKey: sourceKeyOf(itemCode, subject, from, prov) }];
}

// ---------------------------------------------------------------------------
// Validación de un valor contra las reglas del elemento (espejo del trigger).
// ---------------------------------------------------------------------------
export interface ItemRules {
  code: string;
  valueType: 'DECIMAL' | 'INTEGER' | 'TEXT' | 'DATE' | 'BOOLEAN' | 'REFERENCE';
  storage: 'COMMON' | 'SPECIALIZED';
  isActive: boolean;
  minValue: string | null;
  maxValue: string | null;
  maxLength: number | null;
  allowedValues: string[];
}

const KIND_OF_TYPE: Record<ItemRules['valueType'], DataValue['kind']> = {
  DECIMAL: 'numeric', INTEGER: 'numeric', TEXT: 'text', DATE: 'date', BOOLEAN: 'bool', REFERENCE: 'ref',
};

export function valueErrors(item: ItemRules, v: DataValue): string[] {
  const errors: string[] = [];
  if (item.storage !== 'COMMON') errors.push(`${item.code} se almacena en su tabla especializada`);
  if (!item.isActive) errors.push(`${item.code} no está activo`);
  if (KIND_OF_TYPE[item.valueType] !== v.kind) errors.push(`${item.code}: el tipo de valor no corresponde`);
  if (v.kind === 'numeric') {
    const n = Number(v.value);
    if (item.valueType === 'INTEGER' && !Number.isInteger(n)) errors.push(`${item.code}: requiere un entero`);
    if (item.minValue !== null && n < Number(item.minValue)) errors.push(`${item.code}: bajo el mínimo permitido`);
    if (item.maxValue !== null && n > Number(item.maxValue)) errors.push(`${item.code}: sobre el máximo permitido`);
  }
  if (v.kind === 'text') {
    if (!v.value.trim()) errors.push(`${item.code}: texto vacío`);
    if (item.maxLength !== null && v.value.length > item.maxLength) errors.push(`${item.code}: excede el largo máximo`);
    if (item.allowedValues.length && !item.allowedValues.includes(v.value)) errors.push(`${item.code}: valor no permitido`);
  }
  return errors;
}

// ---------------------------------------------------------------------------
// Conciliación idempotente: lo planificado contra los registros vigentes.
// ---------------------------------------------------------------------------
export interface ExistingRecord extends Subject {
  id: string;
  itemCode: string;
  validFrom: Day;
  validTo: Day | null;
  value: DataValue;
  sourceKey: string;
  sourceEventId: string | null;
}

export interface ReconcilePlan {
  keep: string[];
  supersede: Array<{ id: string; reason: string }>;
  insert: Array<PlannedSegment & { replacesId: string | null }>;
  conflicts: Array<{ itemCode: string; subject: string; message: string }>;
}

/** Tramos de un mismo elemento y sujeto que se traslapan (deben corregirse en el origen). */
type Range = { from: Day; to: Day | null };
const fmt = (r: Range) => `${r.from} a ${r.to ?? 'vigente'}`;
const intersect = (a: Range, b: Range): Range | null => {
  const from = a.from > b.from ? a.from : b.from;
  const to = a.to === null ? b.to : b.to === null ? a.to : a.to < b.to ? a.to : b.to;
  return to !== null && to < from ? null : { from, to };
};

/** Resta a un tramo los rangos ambiguos (ordenados y disjuntos): devuelve las partes sin conflicto. */
function subtract(seg: Range, cuts: Range[]): Range[] {
  let pieces: Range[] = [seg];
  for (const c of cuts) {
    pieces = pieces.flatMap((p) => {
      if (!intersect(p, c)) return [p];
      const out: Range[] = [];
      if (p.from < c.from) out.push({ from: p.from, to: addDays(c.from, -1) });
      if (c.to !== null && (p.to === null || p.to > c.to)) out.push({ from: addDays(c.to, 1), to: p.to });
      return out;
    });
  }
  return pieces;
}

/**
 * Tramos de un mismo elemento y sujeto que se traslapan en el origen. Informa EXACTAMENTE
 * qué registros, con qué vigencias, y qué días quedan ambiguos (INT-001). Esos días no
 * reciben valor (nunca se elige un registro arbitrariamente); el resto de cada vigencia
 * se integra normalmente.
 */
export function overlapConflicts(planned: PlannedSegment[]): Array<ReconcilePlan['conflicts'][number] & { ambiguous: Range[] }> {
  const groups = new Map<string, PlannedSegment[]>();
  for (const p of planned) {
    const k = `${p.itemCode}|${subjectKey(p)}`;
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  const conflicts: Array<ReconcilePlan['conflicts'][number] & { ambiguous: Range[] }> = [];
  for (const rows of groups.values()) {
    const pairs: string[] = [];
    const ranges: Range[] = [];
    for (let i = 0; i < rows.length; i++) {
      for (let j = i + 1; j < rows.length; j++) {
        const a = rows[i], b = rows[j];
        const hit = intersect({ from: a.validFrom, to: a.validTo }, { from: b.validFrom, to: b.validTo });
        if (!hit) continue;
        ranges.push(hit);
        pairs.push(`${a.sourceTable} ${a.sourceId} [${fmt({ from: a.validFrom, to: a.validTo })}] y ${b.sourceTable} ${b.sourceId} [${fmt({ from: b.validFrom, to: b.validTo })}] se superponen del ${fmt(hit)}`);
      }
    }
    if (!pairs.length) continue;
    // Unión ordenada de los rangos ambiguos.
    const merged: Range[] = [];
    for (const r of ranges.sort((x, y) => (x.from < y.from ? -1 : 1))) {
      const last = merged[merged.length - 1];
      if (last && (last.to === null || addDays(last.to, 1) >= r.from)) {
        last.to = last.to === null || r.to === null ? null : last.to > r.to ? last.to : r.to;
      } else merged.push({ ...r });
    }
    conflicts.push({
      itemCode: rows[0].itemCode, subject: subjectKey(rows[0]), ambiguous: merged,
      message: `Vigencias traslapadas en el origen: ${pairs.join('; ')}. Días sin valor hasta regularizar: ${merged.map(fmt).join(', ')}`,
    });
  }
  return conflicts;
}

/**
 * `extra`: inconsistencias detectadas fuera de las reglas del elemento (identidad, integridad
 * referencial, coherencia contractual). Su grupo (elemento + sujeto) no se integra.
 */
export function planReconcile(planned: PlannedSegment[], existing: ExistingRecord[], rules: Record<string, ItemRules>, extra: ReconcilePlan['conflicts'] = []): ReconcilePlan {
  const overlaps = overlapConflicts(planned);
  const plan: ReconcilePlan = { keep: [], supersede: [], insert: [], conflicts: overlaps.map(({ ambiguous: _a, ...c }) => c) };
  // Traslapes: cada tramo pierde solo los días ambiguos; el resto se integra (INT-001).
  const ambiguousOf = new Map(overlaps.map((o) => [`${o.itemCode}|${o.subject}`, o.ambiguous]));
  planned = planned.flatMap((p) => {
    const cuts = ambiguousOf.get(`${p.itemCode}|${subjectKey(p)}`);
    if (!cuts) return [p];
    return subtract({ from: p.validFrom, to: p.validTo }, cuts).map((r) => ({ ...p, validFrom: r.from, validTo: r.to, sourceKey: sourceKeyOf(p.itemCode, p, r.from, p) }));
  });
  for (const p of planned) {
    const item = rules[p.itemCode];
    const errors = item ? valueErrors(item, p.value) : [`${p.itemCode} no existe en el catálogo`];
    if (errors.length) plan.conflicts.push({ itemCode: p.itemCode, subject: subjectKey(p), message: errors.join('; ') });
  }
  plan.conflicts.push(...extra);
  // Un grupo con valores inválidos no se toca: se conserva lo registrado.
  const invalid = plan.conflicts.filter((c) => !ambiguousOf.has(`${c.itemCode}|${c.subject}`) || !c.message.startsWith('Vigencias traslapadas'));
  const blocked = new Set(invalid.map((c) => `${c.itemCode}|${c.subject}`));
  const groupOf = (r: { itemCode: string } & Subject) => `${r.itemCode}|${subjectKey(r)}`;

  const byKey = new Map(existing.map((e) => [e.sourceKey, e]));
  const kept = new Set<string>();
  const toInsert: PlannedSegment[] = [];
  for (const p of planned) {
    if (blocked.has(groupOf(p))) continue;
    const e = byKey.get(p.sourceKey);
    if (e && e.validTo === p.validTo && sameValue(e.value, p.value) && e.sourceEventId === p.sourceEventId) kept.add(e.id);
    else toInsert.push(p);
  }
  plan.keep = [...kept];
  const superseded = existing.filter((e) => !kept.has(e.id) && !blocked.has(groupOf(e)));
  plan.supersede = superseded.map((e) => ({
    id: e.id,
    reason: planned.some((p) => p.sourceKey === e.sourceKey) ? 'Recarga: cambió la vigencia o el valor en el origen' : 'Recarga: el hecho ya no existe o cambió en el origen',
  }));
  plan.insert = toInsert.map((p) => {
    const sameGroup = superseded.filter((e) => groupOf(e) === groupOf(p));
    const replaced = sameGroup.find((e) => e.sourceKey === p.sourceKey) ?? sameGroup.find((e) => covers(e.validFrom, e.validTo, p.validFrom)) ?? null;
    return { ...p, replacesId: replaced?.id ?? null };
  });
  return plan;
}

// ---------------------------------------------------------------------------
// Consulta histórica: vigente a una fecha Y conocido al instante de corte.
// ---------------------------------------------------------------------------
export interface TemporalRow {
  validFrom: Date;
  validTo: Date | null;
  recordedAt: Date;
  supersededAt: Date | null;
}

export function knownAt<T extends TemporalRow>(rows: T[], asOf: Date): T[] {
  return rows.filter((r) => r.recordedAt.getTime() <= asOf.getTime() && (r.supersededAt === null || r.supersededAt.getTime() > asOf.getTime()));
}

export function validOn<T extends TemporalRow>(rows: T[], day: Day): T[] {
  return rows.filter((r) => covers(dayOf(r.validFrom), r.validTo ? dayOf(r.validTo) : null, day));
}
