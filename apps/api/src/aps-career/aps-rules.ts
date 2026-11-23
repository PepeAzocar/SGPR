/**
 * APS-01 — Reglas puras de la carrera funcionaria APS (Ley 19.378 y DS 1.889/1995).
 * Sin acceso a base de datos: el servicio entrega los insumos VERSIONADOS y APROBADOS y persiste el resultado.
 * Regla transversal: una regla o un dato sin validar NUNCA produce un valor; produce PENDIENTE o BLOQUEADO con su motivo.
 * Especificación: docs/carrera_aps/APS-IND_especificacion_integral_2026-11-20.md (§8, §27, §28, §29).
 */
import { createHash } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';

const D = (v: string | number | Prisma.Decimal) => new Prisma.Decimal(v);
export const APS_ALGORITHM_VERSION = 'APS-01/2026-11-22';
export const CATEGORIES = ['A', 'B', 'C', 'D', 'E', 'F'] as const;
export type CategoryCode = (typeof CATEGORIES)[number];
export const LEVELS = Array.from({ length: 15 }, (_, i) => 15 - i); // 15 → 1
export const FULL_TIME_HOURS = 44;

export function sha256(value: unknown): string {
  return createHash('sha256').update(typeof value === 'string' ? value : stableJson(value)).digest('hex');
}
export function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value instanceof Prisma.Decimal ? value.toString() : value);
  if (value instanceof Prisma.Decimal) return JSON.stringify(value.toString());
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  return `{${Object.keys(value as object).sort().map((k) => `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
}

// ── 1. Puntaje de una actividad de capacitación (§8.1) ─────────────────────────────────────────────────
export interface TrainingParams {
  /** Puntos por tramo del art. 51 (solo valores APROBADOS; null = no aprobado). */
  duration: { lt16: Prisma.Decimal | null; h17_24: Prisma.Decimal | null; h25_32: Prisma.Decimal | null; h33_40: Prisma.Decimal | null; h41_79: Prisma.Decimal | null; h80: Prisma.Decimal | null; h16: Prisma.Decimal | null };
  evaluation: { MINIMA: Prisma.Decimal | null; MEDIA: Prisma.Decimal | null; MAXIMA: Prisma.Decimal | null };
  technical: { BAJO: Prisma.Decimal | null; MEDIO: Prisma.Decimal | null; ALTO: Prisma.Decimal | null };
  /** PVJ-05 / D-05: conversión de la nota al nivel de evaluación aprobada por la entidad (null = no aprobada). */
  gradeMapping: { approvalMin: Prisma.Decimal; mediaMin: Prisma.Decimal; maximaMin: Prisma.Decimal } | null;
  /** PVJ-06: forma de combinar los factores aprobada (null = no aprobada). */
  combination: 'PRODUCTO' | null;
}
export interface TrainingInput {
  pedagogicalHours: number;
  finalGrade: number | null;
  attendancePercentage: number | null;
  minimumAttendance: number | null;
  evaluationRequired: boolean;
  technicalLevelCode: string; // LOW | MEDIUM | HIGH
  activityValidated: boolean;
  includedInMunicipalProgram: boolean;
  technicallyValidated: boolean;
}
export interface TrainingResult {
  status: 'CALCULADO' | 'PENDIENTE' | 'NO_COMPUTABLE';
  reasons: string[];
  durationPoints: Prisma.Decimal | null;
  evaluationFactor: Prisma.Decimal | null;
  technicalFactor: Prisma.Decimal | null;
  points: Prisma.Decimal | null;
}

const TECH: Record<string, keyof TrainingParams['technical']> = { LOW: 'BAJO', MEDIUM: 'MEDIO', HIGH: 'ALTO', BAJO: 'BAJO', MEDIO: 'MEDIO', ALTO: 'ALTO' };

export function durationBand(hours: number): keyof TrainingParams['duration'] | 'FRACCION' {
  if (!Number.isInteger(hours)) return 'FRACCION';
  if (hours < 16) return 'lt16';
  if (hours === 16) return 'h16';
  if (hours <= 24) return 'h17_24';
  if (hours <= 32) return 'h25_32';
  if (hours <= 40) return 'h33_40';
  if (hours <= 79) return 'h41_79';
  return 'h80';
}

export function trainingPoints(i: TrainingInput, p: TrainingParams): TrainingResult {
  const pending: string[] = [], excluded: string[] = [];
  // Requisitos copulativos (art. 45 DS 1.889): sin ellos no hay puntaje (Ord. DT 5562/2017).
  if (!i.activityValidated) pending.push('La actividad (curso/edición) no está validada por el Responsable Técnico APS');
  if (!i.technicallyValidated) pending.push('El antecedente individual no tiene validación técnica independiente');
  if (!i.includedInMunicipalProgram) excluded.push('Art. 45 DS 1.889: la actividad no está incluida en el Programa de Capacitación Municipal');
  if (i.minimumAttendance !== null && (i.attendancePercentage === null || i.attendancePercentage < i.minimumAttendance)) excluded.push('Art. 45 DS 1.889: asistencia inferior a la mínima exigida');
  const band = durationBand(i.pedagogicalHours);
  let durationPoints: Prisma.Decimal | null = null;
  if (band === 'FRACCION') pending.push('Art. 51 DS 1.889: horas pedagógicas no enteras sin tramo validado');
  else if (band === 'h16' && !p.duration.h16) pending.push('Art. 51 DS 1.889: 16 horas exactas sin tramo; requiere pronunciamiento jurídico (PVJ-04)');
  else if (!p.duration[band]) pending.push(`Parámetro de duración del art. 51 (${band}) sin aprobar`);
  else durationPoints = p.duration[band];
  let evaluationFactor: Prisma.Decimal | null = null;
  if (i.evaluationRequired) {
    if (i.finalGrade === null) excluded.push('Art. 45 c) DS 1.889: sin evaluación final');
    else if (!p.gradeMapping) pending.push('Conversión de la nota al nivel de evaluación (mínima/media/máxima) sin aprobar por la entidad (PVJ-05 / D-05)');
    else {
      const g = D(i.finalGrade);
      if (g.lt(p.gradeMapping.approvalMin)) excluded.push('Art. 45 DS 1.889: evaluación no aprobada');
      else {
        const lvl = g.gte(p.gradeMapping.maximaMin) ? 'MAXIMA' : g.gte(p.gradeMapping.mediaMin) ? 'MEDIA' : 'MINIMA';
        if (!p.evaluation[lvl]) pending.push(`Factor de evaluación ${lvl} del art. 52 sin aprobar`);
        else evaluationFactor = p.evaluation[lvl];
      }
    }
  } else pending.push('Actividad sin evaluación: el art. 52 exige el factor de evaluación (Ord. DT 3319/162); tratamiento sin validar');
  const tk = TECH[i.technicalLevelCode];
  let technicalFactor: Prisma.Decimal | null = null;
  if (!tk) pending.push(`Nivel técnico desconocido (${i.technicalLevelCode})`);
  else if (!p.technical[tk]) pending.push(`Factor de nivel técnico ${tk} del art. 53 sin aprobar`);
  else technicalFactor = p.technical[tk];
  if (!p.combination) pending.push('Forma de combinar duración, evaluación y nivel técnico sin validar jurídicamente (PVJ-06)');
  if (excluded.length) return { status: 'NO_COMPUTABLE', reasons: [...excluded, ...pending], durationPoints, evaluationFactor, technicalFactor, points: null };
  if (pending.length || !durationPoints || !evaluationFactor || !technicalFactor) return { status: 'PENDIENTE', reasons: pending, durationPoints, evaluationFactor, technicalFactor, points: null };
  const points = durationPoints.mul(evaluationFactor).mul(technicalFactor).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
  return { status: 'CALCULADO', reasons: [], durationPoints, evaluationFactor, technicalFactor, points };
}

// ── 2. Libro anual de capacitación (art. 54; FIFO con traslado del excedente, §8.3) ───────────────────
export interface LedgerLot { id: string; year: number; points: Prisma.Decimal; exemptAnnualCap?: boolean }
export interface LedgerParams { annualCap: Prisma.Decimal; careerCap: Prisma.Decimal; successiveCarry: boolean }
export interface LedgerYear { year: number; generated: Prisma.Decimal; carriedIn: Prisma.Decimal; computable: Prisma.Decimal; pendingExcess: Prisma.Decimal; careerCapExcess: Prisma.Decimal; blocked: Prisma.Decimal; accumulated: Prisma.Decimal }

export function trainingLedger(lots: LedgerLot[], years: number[], p: LedgerParams): LedgerYear[] {
  const out: LedgerYear[] = [];
  let acc = D(0);
  let carry: Array<{ id: string; points: Prisma.Decimal; carried: number }> = [];
  for (const year of [...new Set(years)].sort((a, b) => a - b)) {
    const own = lots.filter((l) => l.year === year);
    const generated = own.reduce((s, l) => s.add(l.points), D(0));
    const carriedIn = carry.reduce((s, l) => s.add(l.points), D(0));
    let capacity = Prisma.Decimal.min(p.annualCap, p.careerCap.sub(acc));
    let careerRoom = p.careerCap.sub(acc);
    let computable = D(0), careerCapExcess = D(0), blocked = D(0);
    const nextCarry: typeof carry = [];
    // FIFO: primero lo trasladado (del más antiguo), luego lo generado en el año (PVJ-07 a).
    const queue = [...carry.map((c) => ({ ...c, exempt: false })), ...own.map((l) => ({ id: l.id, points: l.points, carried: 0, exempt: !!l.exemptAnnualCap }))];
    for (const lot of queue) {
      let rest = lot.points;
      const take = lot.exempt ? Prisma.Decimal.min(rest, careerRoom) : Prisma.Decimal.min(rest, Prisma.Decimal.max(capacity, 0));
      computable = computable.add(take); careerRoom = careerRoom.sub(take); if (!lot.exempt) capacity = capacity.sub(take); else capacity = Prisma.Decimal.min(capacity, careerRoom);
      rest = rest.sub(take);
      if (rest.lte(0)) continue;
      const fitsCareer = Prisma.Decimal.min(rest, Prisma.Decimal.max(careerRoom.sub(nextCarry.reduce((s, c) => s.add(c.points), D(0))), 0));
      const over = rest.sub(fitsCareer);
      if (over.gt(0)) careerCapExcess = careerCapExcess.add(over);
      if (fitsCareer.gt(0)) {
        if (lot.carried >= 1 && !p.successiveCarry) blocked = blocked.add(fitsCareer); // PVJ-07 b: visible, sin efecto, sin perderse
        else nextCarry.push({ id: lot.id, points: fitsCareer, carried: lot.carried + 1 });
      }
    }
    acc = acc.add(computable);
    const pendingExcess = nextCarry.reduce((s, c) => s.add(c.points), D(0));
    out.push({ year, generated, carriedIn, computable, pendingExcess, careerCapExcess, blocked, accumulated: acc });
    carry = nextCarry;
  }
  return out;
}

// ── 3. Matrices: validaciones V-01 a V-15 (§27.5) ─────────────────────────────────────────────────────
export interface Check { code: string; ok: boolean; blocking: boolean; message: string }
export interface CareerCell { category: string; level: number; min: Prisma.Decimal; max: Prisma.Decimal | null; entityId: string }
/** APS-03: entityId nulo solo en una escala REFERENCIAL (sin empleador en GPR). */
export interface SalaryCell { category: string; level: number; amount: Prisma.Decimal; weeklyHours: number; entityId: string | null }

function structural(cells: Array<{ category: string; level: number; entityId: string | null }>, entityId: string | null): Check[] {
  const cats = new Set(cells.map((c) => c.category));
  const keys = cells.map((c) => `${c.category}-${c.level}`);
  const dup = keys.filter((k, i) => keys.indexOf(k) !== i);
  const missing = CATEGORIES.flatMap((c) => LEVELS.filter((l) => !keys.includes(`${c}-${l}`)).map((l) => `${c}-${l}`));
  return [
    { code: 'V-01', ok: CATEGORIES.every((c) => cats.has(c)) && [...cats].every((c) => (CATEGORIES as readonly string[]).includes(c)), blocking: true, message: 'Existen las 6 categorías A–F (y solo ellas)' },
    { code: 'V-02', ok: cells.length === 90 && !missing.length, blocking: true, message: `Existen los 15 niveles por categoría (90 celdas)${missing.length ? `; faltan ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? '…' : ''}` : ''}` },
    { code: 'V-03', ok: !dup.length, blocking: true, message: `Sin celdas duplicadas${dup.length ? `: ${[...new Set(dup)].join(', ')}` : ''}` },
    { code: 'V-12', ok: cells.every((c) => c.entityId === entityId), blocking: true, message: 'Todas las celdas pertenecen a la entidad de la matriz' },
  ];
}

export function validateCareerMatrix(h: { entityId: string; maxExperiencePoints: Prisma.Decimal; maxTrainingPoints: Prisma.Decimal; pointsPerBiennium: Prisma.Decimal; maxBienniums: number }, cells: CareerCell[]): Check[] {
  const checks = structural(cells, h.entityId);
  const total = h.maxExperiencePoints.add(h.maxTrainingPoints);
  const v4: string[] = [], v5: string[] = [];
  for (const cat of CATEGORIES) {
    const own = LEVELS.map((l) => cells.find((c) => c.category === cat && c.level === l));
    if (own.some((c) => !c)) continue;
    let expected = D(0);
    for (const c of own as CareerCell[]) {
      if (!c.min.eq(expected)) v4.push(`${cat}-${c.level}: inicia en ${c.min} (se esperaba ${expected})`);
      if (c.level !== 1 && (!c.max || c.max.lte(c.min))) v4.push(`${cat}-${c.level}: el máximo debe ser mayor que el mínimo`);
      expected = c.max ?? c.min;
    }
    const top = own[14] as CareerCell;
    if (!top.max || !top.max.eq(total)) v5.push(`${cat}-1: debe llegar a ${total} (experiencia ${h.maxExperiencePoints} + capacitación ${h.maxTrainingPoints})`);
  }
  checks.push({ code: 'V-04', ok: !v4.length, blocking: true, message: `Rangos contiguos desde 0 en el nivel 15, crecientes hacia el nivel 1, sin solapamientos ni vacíos${v4.length ? `: ${v4.slice(0, 4).join('; ')}` : ''}` });
  checks.push({ code: 'V-05', ok: !v5.length, blocking: true, message: `El nivel 1 llega al máximo declarado (art. 26 DS)${v5.length ? `: ${v5.slice(0, 3).join('; ')}` : ''}` });
  const expMax = h.pointsPerBiennium.mul(h.maxBienniums);
  checks.push({ code: 'V-05b', ok: expMax.lte(h.maxExperiencePoints) && h.pointsPerBiennium.gt(0), blocking: true, message: `Puntaje por bienio × máximo de bienios (${expMax}) no supera el máximo de experiencia (${h.maxExperiencePoints})` });
  return checks;
}

export function levelFor(cells: CareerCell[], category: string, points: Prisma.Decimal): number | null {
  const own = cells.filter((c) => c.category === category);
  for (const c of own) {
    const upperOk = c.level === 1 ? (c.max ? points.lte(c.max) : true) : c.max ? points.lt(c.max) : false;
    if (points.gte(c.min) && upperOk) return c.level;
  }
  return null;
}

export function validateSalaryScale(
  h: { entityId: string | null; jornadaRule: string },
  cells: SalaryCell[],
  sbmn: Partial<Record<string, Prisma.Decimal | null>>,
  career: { cells: CareerCell[]; pointsPerBiennium: Prisma.Decimal; maxBienniums: number; maxExperiencePoints: Prisma.Decimal; maxTrainingPoints: Prisma.Decimal } | null,
): Check[] {
  const full = cells.filter((c) => c.weeklyHours === FULL_TIME_HOURS);
  const checks = structural(full, h.entityId);
  checks.push({ code: 'V-02b', ok: h.jornadaRule === 'TABLA_POR_JORNADA' || cells.every((c) => c.weeklyHours === FULL_TIME_HOURS), blocking: true, message: 'Con la regla PROPORCIONAL_44 la escala solo contiene la referencia de 44 horas' });
  const v6: string[] = [], v7: string[] = [], v8: string[] = [], v9: string[] = [];
  const amount = (cat: string, lvl: number) => full.find((c) => c.category === cat && c.level === lvl)?.amount ?? null;
  for (const cat of CATEGORIES) {
    for (let l = 15; l > 1; l--) { const a = amount(cat, l), b = amount(cat, l - 1); if (a && b && !b.gt(a)) v6.push(`${cat}-${l - 1} (${b}) no supera a ${cat}-${l} (${a})`); }
    const min = sbmn[cat] ?? null;
    const l15 = amount(cat, 15);
    if (!min) v7.push(`${cat}: sin Sueldo Base Mínimo Nacional aprobado y vigente`);
    else if (l15 && l15.lt(min)) v7.push(`${cat}-15 (${l15}) es inferior al SBMN (${min})`);
    if (!career) { v8.push('sin Matriz de carrera activa para cruzar'); v9.push('sin Matriz de carrera activa para cruzar'); continue; }
    if (!min) continue;
    const expOnly = Prisma.Decimal.min(career.pointsPerBiennium.mul(career.maxBienniums), career.maxExperiencePoints);
    const lvlExp = levelFor(career.cells, cat, expOnly);
    const salExp = lvlExp ? amount(cat, lvlExp) : null;
    if (!salExp || salExp.lt(min.mul('1.8'))) v8.push(`${cat}: con el máximo de bienios (nivel ${lvlExp ?? '—'}) el sueldo ${salExp ?? '—'} no alcanza 1,80 × SBMN (${min.mul('1.8')})`);
    const lvlTr = levelFor(career.cells, cat, career.maxTrainingPoints);
    const salTr = lvlTr ? amount(cat, lvlTr) : null;
    const f = cat === 'A' || cat === 'B' ? '1.45' : '1.35';
    if (!salTr || salTr.lt(min.mul(f))) v9.push(`${cat}: con el máximo de capacitación (nivel ${lvlTr ?? '—'}) el sueldo ${salTr ?? '—'} no alcanza ${f.replace('.', ',')} × SBMN (${min.mul(f)})`);
  }
  checks.push({ code: 'V-06', ok: !v6.length, blocking: true, message: `Sueldo estrictamente ascendente del nivel 15 al 1 (art. 39 Ley 19.378)${v6.length ? `: ${v6.slice(0, 4).join('; ')}` : ''}` });
  checks.push({ code: 'V-07', ok: !v7.length, blocking: true, message: `Nivel 15 ≥ SBMN de la categoría (arts. 24 y 39)${v7.length ? `: ${v7.slice(0, 6).join('; ')}` : ''}` });
  checks.push({ code: 'V-08', ok: !v8.length, blocking: true, message: `Máximo de bienios → sueldo ≥ 1,80 × SBMN (art. 41; método de prueba PVJ-24: experiencia sola)${v8.length ? `: ${v8.slice(0, 3).join('; ')}` : ''}` });
  checks.push({ code: 'V-09', ok: !v9.length, blocking: true, message: `Máximo de capacitación → sueldo ≥ 1,45 (A, B) / 1,35 (C–F) × SBMN (art. 42; método PVJ-24: capacitación sola)${v9.length ? `: ${v9.slice(0, 3).join('; ')}` : ''}` });
  return checks;
}

export const blocking = (checks: Check[]) => checks.filter((c) => c.blocking && !c.ok);

// ── 4. Determinación del Sueldo Base APS (20 pasos, §28.3) y Asignación de Atención Primaria (§29) ─────
export interface DeterminationInput {
  regimeCode: string;
  weeklyHours: number;
  category: { decisionId: string; code: string } | null;
  experience: { bienniums: number; points: Prisma.Decimal };
  trainingPoints: Prisma.Decimal;
  careerMatrix: { id: string; cells: CareerCell[] } | null;
  level: { decisionId: string; level: number } | null;
  salaryScale: { id: string; jornadaRule: string; roundingRule: string; cells: SalaryCell[] } | null;
  sbmn: { parameterId: string; amount: Prisma.Decimal } | null;
  primaryCarePct: Prisma.Decimal | null;
  previousApplicable: Prisma.Decimal | null;
  /**
   * PVJ-21: la proporcionalidad del sueldo base DE ESCALA por jornada no está validada jurídicamente (el art. 24 solo la
   * establece para el SBMN). Mientras no exista criterio validado (parámetro APS_JORNADA_PROPORCIONAL_44 aprobado), una
   * jornada distinta de 44 horas queda BLOQUEADA (bloqueo seguro de esa sola función).
   */
  proportionalValidated?: boolean;
  /** Incidencias del período sin regla validada (PVJ-22): dejan el resultado pendiente. */
  unvalidatedIncidences?: string[];
}
export interface DeterminationStep { step: string; action: string; result: string; ok: boolean }
export interface DeterminationResult {
  status: 'CALCULADO' | 'BLOQUEADO';
  steps: DeterminationStep[];
  blockReasons: string[];
  totalPoints: Prisma.Decimal;
  calculatedLevel: number | null;
  fullTimeAmount: Prisma.Decimal | null;
  applicableAmount: Prisma.Decimal | null;
  sbmnProportionalAmount: Prisma.Decimal | null;
  primaryCareAmount: Prisma.Decimal | null;
}

export function roundPesos(v: Prisma.Decimal, rule: string) {
  return v.toDecimalPlaces(0, rule === 'PESO_TRUNCADO' ? Prisma.Decimal.ROUND_DOWN : Prisma.Decimal.ROUND_HALF_UP);
}

export function determineBaseSalary(i: DeterminationInput): DeterminationResult {
  const steps: DeterminationStep[] = [], block: string[] = [];
  const add = (step: string, action: string, ok: boolean, result: string) => { steps.push({ step, action, ok, result }); if (!ok) block.push(`Paso ${step}: ${result}`); };
  add('1–2', 'Régimen del contrato', i.regimeCode === 'LEY_19378', i.regimeCode === 'LEY_19378' ? 'Ley 19.378' : `Fuera de alcance (${i.regimeCode})`);
  add('3', 'Categoría funcionaria aprobada', !!i.category, i.category ? `Categoría ${i.category.code}` : 'BLOQUEADO: sin categoría aprobada a la fecha');
  steps.push({ step: '4–5', action: 'Experiencia reconocida (Control de Bienios)', ok: true, result: `${i.experience.bienniums} bienio(s); ${i.experience.points} puntos` });
  steps.push({ step: '6–7', action: 'Capacitación reconocida (libro, sin excedentes)', ok: true, result: `${i.trainingPoints} puntos${i.trainingPoints.eq(0) ? ' (0 es válido)' : ''}` });
  steps.push({ step: '8', action: 'Postgrados', ok: true, result: 'Sin efecto automático en la carrera (§8.7); la asignación de postgrado es un concepto aparte' });
  const total = i.experience.points.add(i.trainingPoints);
  steps.push({ step: '9', action: 'Puntaje total de carrera', ok: true, result: `${total}` });
  let calculated: number | null = null;
  if (!i.careerMatrix) add('10–11', 'Nivel calculado (Matriz 1 activa)', false, 'BLOQUEADO: sin Matriz de carrera ACTIVA a la fecha');
  else if (i.category) { calculated = levelFor(i.careerMatrix.cells, i.category.code, total); add('10–11', 'Nivel calculado (Matriz 1 activa)', calculated !== null, calculated !== null ? `Nivel ${calculated}` : 'BLOQUEADO: el puntaje no cae en ningún tramo de la matriz'); }
  add('12', 'Nivel APROBADO (el único que produce efecto)', !!i.level, i.level ? `Nivel ${i.level.level}${calculated !== null && calculated !== i.level.level ? ` (el calculado es ${calculated}: genera propuesta, no cambia el sueldo)` : ''}` : 'BLOQUEADO: sin decisión de nivel aprobada (el ingreso al nivel 15 también requiere su acto)');
  let full: Prisma.Decimal | null = null;
  if (!i.salaryScale) add('13–14', 'Sueldo base 44 h (Matriz 2 activa)', false, 'BLOQUEADO: sin Escala de sueldos ACTIVA a la fecha');
  else if (i.category && i.level) {
    const exact = i.salaryScale.jornadaRule === 'TABLA_POR_JORNADA' ? i.salaryScale.cells.find((c) => c.category === i.category!.code && c.level === i.level!.level && c.weeklyHours === i.weeklyHours) : null;
    const cell = i.salaryScale.cells.find((c) => c.category === i.category!.code && c.level === i.level!.level && c.weeklyHours === FULL_TIME_HOURS);
    full = cell?.amount ?? null;
    add('13–14', 'Sueldo base 44 h (Matriz 2 activa)', !!full, full ? `${full}` : `BLOQUEADO: la escala no tiene la celda ${i.category.code}-${i.level.level}`);
    if (exact) full = exact.amount;
  }
  let applicable: Prisma.Decimal | null = null;
  if (full && i.salaryScale) {
    let why = `BLOQUEADO: regla TABLA_POR_JORNADA sin monto aprobado para ${i.weeklyHours} h (PVJ-21)`;
    if (i.weeklyHours === FULL_TIME_HOURS) applicable = full;
    else if (i.salaryScale.jornadaRule === 'PROPORCIONAL_44') {
      if (i.proportionalValidated) applicable = roundPesos(full.mul(i.weeklyHours).div(FULL_TIME_HOURS), i.salaryScale.roundingRule);
      else why = `BLOQUEADO: jornada de ${i.weeklyHours} h — la proporcionalidad del sueldo base de escala no está validada jurídicamente (PVJ-21)`;
    } else if (i.salaryScale.cells.some((c) => c.category === i.category?.code && c.level === i.level?.level && c.weeklyHours === i.weeklyHours)) applicable = full;
    add('15', 'Jornada', !!applicable, applicable ? `${i.weeklyHours} h (${i.salaryScale.jornadaRule}${i.weeklyHours !== FULL_TIME_HOURS ? `, redondeo ${i.salaryScale.roundingRule}` : ''}): ${applicable}` : why);
  }
  let sbmnProp: Prisma.Decimal | null = null;
  if (!i.sbmn) add('16', 'Mínimo legal (SBMN proporcional, art. 24)', false, 'BLOQUEADO: sin SBMN aprobado y vigente para la categoría');
  else if (applicable) {
    sbmnProp = i.sbmn.amount.mul(i.weeklyHours).div(FULL_TIME_HOURS).toDecimalPlaces(0, Prisma.Decimal.ROUND_UP);
    add('16', 'Mínimo legal (SBMN proporcional, art. 24)', applicable.gte(sbmnProp), applicable.gte(sbmnProp) ? `${applicable} ≥ ${sbmnProp}` : `BLOQUEADO: ${applicable} es inferior al SBMN proporcional ${sbmnProp}`);
    if (i.previousApplicable && applicable.lt(i.previousApplicable)) add('16b', 'Garantía (no inferior al aplicable anterior)', false, `BLOQUEADO: ${applicable} es inferior al sueldo base anterior ${i.previousApplicable}; requiere revisión formal (PVJ-11)`);
  }
  for (const inc of i.unvalidatedIncidences ?? []) add('16c', 'Incidencias del período', false, `PENDIENTE: ${inc} sin regla validada (PVJ-22)`);
  let primary: Prisma.Decimal | null = null;
  if (!i.primaryCarePct) add('17', 'Asignación de Atención Primaria (art. 25)', false, 'BLOQUEADO: porcentaje APS_ASIG_ATENCION_PRIMARIA_PCT sin aprobar');
  else if (applicable) { primary = applicable.mul(i.primaryCarePct).div(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP); steps.push({ step: '17', action: 'Asignación de Atención Primaria (art. 25)', ok: true, result: `${i.primaryCarePct}% × ${applicable} = ${primary} (haber dependiente, no editable)` }); }
  steps.push({ step: '18', action: 'Versión del algoritmo', ok: true, result: APS_ALGORITHM_VERSION });
  return { status: block.length ? 'BLOQUEADO' : 'CALCULADO', steps, blockReasons: block, totalPoints: total, calculatedLevel: calculated, fullTimeAmount: full, applicableAmount: block.length ? null : applicable, sbmnProportionalAmount: sbmnProp, primaryCareAmount: block.length ? null : primary };
}

/**
 * §29.2 — Haber 1 (Sueldo Base APS) y Haber 2 (Asignación de Atención Primaria = pct × haber 1 DEVENGADO), con el MISMO
 * factor de proporcionalidad del período. El haber 2 nunca se digita ni se copia: se recalcula junto con el haber 1.
 */
export function apsRemunerationLines(base: Prisma.Decimal, pct: Prisma.Decimal, accrued: { days: number; of: number }, rounding = 'PESO_MITAD_ARRIBA') {
  if (accrued.of <= 0 || accrued.days < 0 || accrued.days > accrued.of) throw new Error('Días devengados inválidos');
  const haber1 = roundPesos(base.mul(accrued.days).div(accrued.of), rounding);
  const haber2 = roundPesos(haber1.mul(pct).div(100), rounding);
  return { haber1, haber2, total: haber1.add(haber2) };
}

/** F1-10 — Ningún pago APS sin una determinación APROBADA y CONTROLADA vigente, ni sin motor APS implementado. */
export function apsPaymentBlockReason(contract: { regimeCode: string }, determination: { status: string } | null, engineImplemented: boolean): string | null {
  if (contract.regimeCode !== 'LEY_19378') return null;
  if (!determination || determination.status !== 'CONTROLADO') return 'APS: sin determinación del sueldo base aprobada y controlada; el contrato queda excluido del pago';
  if (!engineImplemented) return 'APS: el cálculo de nómina APS no está habilitado (clasificación previsional y tributaria de los haberes pendiente, PVJ-13)';
  return null;
}

// ── 5. Sugerencia de categoría (§8.5): la sugerencia NO es aprobación ──────────────────────────────────
export function suggestCategory(professions: Array<{ code: string; name: string; categoryCode: string; professionalTitleRequired: boolean; healthRegistryRequired: boolean }>, cargoName: string | null) {
  if (!professions.length) return { categoryCode: null as string | null, basis: ['Sin profesión o título APS registrado: la categoría requiere propuesta fundada del operador'], requiresHealthRegistry: false };
  const cats = [...new Set(professions.map((p) => p.categoryCode))].sort();
  const best = cats[0];
  return {
    categoryCode: best,
    basis: [
      ...professions.map((p) => `Profesión ${p.name} → categoría ${p.categoryCode}${p.professionalTitleRequired ? ' (requiere título profesional)' : ''}`),
      ...(cats.length > 1 ? [`Profesiones de categorías distintas (${cats.join(', ')}): se sugiere ${best}; la función del cargo${cargoName ? ` «${cargoName}»` : ''} y la dotación deciden (validación técnica)`] : []),
    ],
    requiresHealthRegistry: professions.some((p) => p.healthRegistryRequired),
  };
}

// ── 6. APS-03: importación de una matriz de sueldos base (texto «NIVEL;A;B;C;D;E;F», 90 enteros CLP) ─────────
export interface ParsedScale { cells: Array<{ category: string; level: number; amount: number }>; errors: string[]; observations: string[]; checks: Check[] }

/**
 * Analiza la matriz SIN modificar ningún monto. Errores (bloquean): estructura, duplicados, faltantes, valores no enteros,
 * nulos, negativos o cero. Observaciones (no bloquean ni corrigen): progresión no ascendente o pasos anómalos entre niveles.
 */
export function parseScaleMatrix(text: string): ParsedScale {
  const errors: string[] = [], observations: string[] = [];
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
  const header = lines.shift() ?? '';
  if (header.replace(/\s/g, '').toUpperCase() !== 'NIVEL;A;B;C;D;E;F') errors.push(`Encabezado inesperado «${header}» (se espera NIVEL;A;B;C;D;E;F)`);
  const cells: ParsedScale['cells'] = [];
  const seenLevels = new Set<number>();
  lines.forEach((line, i) => {
    const f = line.split(';').map((x) => x.trim());
    if (f.length !== 7) { errors.push(`Línea ${i + 2}: se esperan 7 columnas y hay ${f.length}`); return; }
    if (!/^\d+$/.test(f[0])) { errors.push(`Línea ${i + 2}: nivel «${f[0]}» no es un entero`); return; }
    const level = Number(f[0]);
    if (level < 1 || level > 15) errors.push(`Línea ${i + 2}: nivel ${level} fuera de 1–15`);
    if (seenLevels.has(level)) errors.push(`Nivel ${level} duplicado`);
    seenLevels.add(level);
    CATEGORIES.forEach((cat, j) => {
      const raw = f[j + 1];
      if (raw === '') errors.push(`Nivel ${level}, categoría ${cat}: valor nulo`);
      else if (raw.startsWith('-')) errors.push(`Nivel ${level}, categoría ${cat}: valor negativo (${raw})`);
      else if (!/^\d+$/.test(raw)) errors.push(`Nivel ${level}, categoría ${cat}: «${raw}» no es un entero en CLP sin separadores`);
      else if (Number(raw) === 0) errors.push(`Nivel ${level}, categoría ${cat}: valor cero`);
      else cells.push({ category: cat, level, amount: Number(raw) });
    });
  });
  const keys = new Set(cells.map((c) => `${c.category}-${c.level}`));
  const missing = CATEGORIES.flatMap((c) => LEVELS.filter((l) => !keys.has(`${c}-${l}`)).map((l) => `${c}-${l}`));
  if (missing.length) errors.push(`Combinaciones faltantes: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? '…' : ''}`);
  for (const cat of CATEGORIES) {
    const steps: Array<[number, number]> = [];
    for (let l = 15; l > 1; l--) {
      const a = cells.find((c) => c.category === cat && c.level === l), b = cells.find((c) => c.category === cat && c.level === l - 1);
      if (a && b) steps.push([l, b.amount - a.amount]);
    }
    if (!steps.length) continue;
    const avg = steps.reduce((t, [, d]) => t + d, 0) / steps.length;
    for (const [l, d] of steps) {
      if (d <= 0) observations.push(`Categoría ${cat}: el nivel ${l - 1} no supera al nivel ${l} (diferencia ${d}); progresión no ascendente, se conserva el dato de origen`);
      else if (d < avg * 0.45) observations.push(`Categoría ${cat}: el paso del nivel ${l} al ${l - 1} es de $${d.toLocaleString('es-CL')} frente a un promedio de $${Math.round(avg).toLocaleString('es-CL')}; se conserva tal como está en la fuente`);
    }
  }
  const checks: Check[] = [
    { code: 'IMP-01', ok: CATEGORIES.every((c) => cells.some((x) => x.category === c)), blocking: true, message: 'Exactamente seis categorías (A–F)' },
    { code: 'IMP-02', ok: seenLevels.size === 15 && [...seenLevels].every((l) => l >= 1 && l <= 15), blocking: true, message: 'Exactamente quince niveles (1 superior, 15 inicial)' },
    { code: 'IMP-03', ok: cells.length === 90 && !missing.length, blocking: true, message: `Exactamente noventa valores (${cells.length})` },
    { code: 'IMP-04', ok: !errors.length, blocking: true, message: errors.length ? `Errores: ${errors.slice(0, 5).join('; ')}` : 'Sin nulos, negativos, duplicados ni valores no enteros' },
    { code: 'IMP-05', ok: !observations.some((o) => o.includes('no ascendente')), blocking: false, message: 'Progresión ascendente del nivel 15 al 1 en cada categoría' },
  ];
  return { cells: errors.length ? [] : cells, errors, observations, checks };
}

/** Huella del contenido salarial (independiente del orden de las filas). */
export function scaleContentHash(cells: Array<{ category: string; level: number; amount: number | Prisma.Decimal }>, currency = 'CLP', weeklyHours = FULL_TIME_HOURS) {
  return sha256({ currency, weeklyHours, cells: cells.map((c) => `${c.category}-${String(c.level).padStart(2, '0')}=${Number(c.amount)}`).sort() });
}
