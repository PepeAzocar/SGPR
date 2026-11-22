import { describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import {
  apsPaymentBlockReason, apsRemunerationLines, blocking, CATEGORIES, determineBaseSalary, durationBand, LEVELS, levelFor, sha256, stableJson,
  suggestCategory, trainingLedger, trainingPoints, validateCareerMatrix, validateSalaryScale,
  type CareerCell, type DeterminationInput, type SalaryCell, type TrainingInput, type TrainingParams,
} from './aps-rules.js';

const D = (v: string | number | Prisma.Decimal) => new Prisma.Decimal(v);
const n = (v: Prisma.Decimal | null) => (v === null ? null : Number(v));

const P: TrainingParams = {
  duration: { lt16: D(25), h17_24: D(45), h25_32: D(65), h33_40: D(80), h41_79: D(90), h80: D(100), h16: null },
  evaluation: { MINIMA: D('0.4'), MEDIA: D('0.7'), MAXIMA: D(1) },
  technical: { BAJO: D(1), MEDIO: D('1.1'), ALTO: D('1.2') },
  gradeMapping: { approvalMin: D(4), mediaMin: D(5), maximaMin: D(6) },
  combination: 'PRODUCTO',
};
const T: TrainingInput = { pedagogicalHours: 40, finalGrade: 6.5, attendancePercentage: 90, minimumAttendance: 75, evaluationRequired: true, technicalLevelCode: 'HIGH', activityValidated: true, includedInMunicipalProgram: true, technicallyValidated: true };

describe('APS — puntaje de capacitación (art. 45, 51, 52 y 53 DS 1.889)', () => {
  it('calcula duración × evaluación × nivel técnico con parámetros aprobados', () => {
    const r = trainingPoints(T, P);
    expect(r.status).toBe('CALCULADO');
    expect(n(r.points)).toBe(96); // 80 × 1,0 × 1,2
  });
  it('tramos del art. 51 y el hueco literal de 16 horas (PVJ-04)', () => {
    expect([15, 16, 17, 24, 25, 32, 33, 40, 41, 79, 80, 200].map(durationBand)).toEqual(['lt16', 'h16', 'h17_24', 'h17_24', 'h25_32', 'h25_32', 'h33_40', 'h33_40', 'h41_79', 'h41_79', 'h80', 'h80']);
    const r = trainingPoints({ ...T, pedagogicalHours: 16 }, P);
    expect(r.status).toBe('PENDIENTE');
    expect(r.reasons.join()).toContain('16 horas exactas');
    expect(r.points).toBeNull();
    expect(durationBand(20.5)).toBe('FRACCION');
  });
  it('sin parámetros aprobados no produce puntaje (nunca 0 silencioso)', () => {
    const r = trainingPoints(T, { ...P, combination: null, gradeMapping: null, duration: { ...P.duration, h33_40: null } });
    expect(r.status).toBe('PENDIENTE');
    expect(r.points).toBeNull();
    expect(r.reasons.join(' | ')).toMatch(/PVJ-06.*|PVJ-05/);
  });
  it('requisitos copulativos del art. 45: fuera del PAC, asistencia baja o reprobado → NO_COMPUTABLE', () => {
    expect(trainingPoints({ ...T, includedInMunicipalProgram: false }, P).status).toBe('NO_COMPUTABLE');
    expect(trainingPoints({ ...T, attendancePercentage: 60 }, P).status).toBe('NO_COMPUTABLE');
    expect(trainingPoints({ ...T, finalGrade: 3.9 }, P).status).toBe('NO_COMPUTABLE');
    expect(trainingPoints({ ...T, finalGrade: null }, P).status).toBe('NO_COMPUTABLE');
  });
  it('sin validación técnica independiente o actividad no validada → PENDIENTE', () => {
    expect(trainingPoints({ ...T, technicallyValidated: false }, P).status).toBe('PENDIENTE');
    expect(trainingPoints({ ...T, activityValidated: false }, P).status).toBe('PENDIENTE');
  });
  it('conversión de nota aprobada: mínima, media y máxima', () => {
    expect(n(trainingPoints({ ...T, finalGrade: 4.5, technicalLevelCode: 'LOW' }, P).points)).toBe(32); // 80 × 0,4
    expect(n(trainingPoints({ ...T, finalGrade: 5.5, technicalLevelCode: 'MEDIUM' }, P).points)).toBe(61.6); // 80 × 0,7 × 1,1
  });
});

describe('APS — libro anual y excedentes (art. 54; Ord. DT 6003/381 y 304/2025)', () => {
  const p = { annualCap: D(150), careerCap: D(4500), successiveCarry: true };
  const lot = (id: string, year: number, points: number, exempt = false) => ({ id, year, points: D(points), exemptAnnualCap: exempt });
  it('T-EXC-01/02: excedente trasladado y consumido primero (FIFO)', () => {
    const [y1, y2] = trainingLedger([lot('a', 2024, 180), lot('b', 2025, 100)], [2024, 2025], p);
    expect([n(y1.computable), n(y1.pendingExcess), n(y1.accumulated)]).toEqual([150, 30, 150]);
    expect([n(y2.carriedIn), n(y2.computable), n(y2.pendingExcess), n(y2.accumulated)]).toEqual([30, 130, 0, 280]);
  });
  it('T-EXC-03: exactamente 150 no genera excedente', () => {
    const [y] = trainingLedger([lot('a', 2024, 150)], [2024], p);
    expect([n(y.computable), n(y.pendingExcess)]).toEqual([150, 0]);
  });
  it('T-EXC-04: arrastre sucesivo habilitado', () => {
    const ys = trainingLedger([lot('a', 2024, 400)], [2024, 2025, 2026], p);
    expect(ys.map((y) => [n(y.computable), n(y.pendingExcess)])).toEqual([[150, 250], [150, 100], [100, 0]]);
  });
  it('T-EXC-05: arrastre sucesivo pendiente (PVJ-07 b) → BLOQUEADO, visible y sin perderse', () => {
    const ys = trainingLedger([lot('a', 2024, 400)], [2024, 2025, 2026], { ...p, successiveCarry: false });
    expect([n(ys[1].computable), n(ys[1].blocked), n(ys[2].computable)]).toEqual([150, 100, 0]);
  });
  it('T-EXC-06: tope de carrera 4.500', () => {
    const ys = trainingLedger([lot('x', 2000, 4400, true), lot('c', 2024, 50 + 120)], [2000, 2024], p);
    expect(n(ys[0].accumulated)).toBe(4400);
    expect([n(ys[1].computable), n(ys[1].accumulated), n(ys[1].careerCapExcess), n(ys[1].pendingExcess)]).toEqual([100, 4500, 70, 0]);
  });
  it('T-EXC-07: ingreso por primera vez exento del tope anual (art. 49; Ord. 89/2024)', () => {
    const [y] = trainingLedger([lot('prev', 2024, 600, true)], [2024], p);
    expect([n(y.computable), n(y.accumulated), n(y.pendingExcess)]).toEqual([600, 600, 0]);
  });
  it('T-EXC-15: conservación de puntos con datos aleatorios', () => {
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let k = 0; k < 200; k++) {
      const lots = Array.from({ length: 1 + Math.floor(rnd() * 8) }, (_, i) => lot(`l${i}`, 2020 + Math.floor(rnd() * 6), Math.round(rnd() * 300)));
      const ys = trainingLedger(lots, [2020, 2021, 2022, 2023, 2024, 2025, 2026, 2027, 2028, 2029, 2030], p);
      const gen = lots.reduce((s, l) => s + Number(l.points), 0);
      const last = ys[ys.length - 1];
      const sum = ys.reduce((s, y) => s + Number(y.computable) + Number(y.careerCapExcess) + Number(y.blocked), 0) + Number(last.pendingExcess);
      expect(sum).toBeCloseTo(gen, 6);
      for (const y of ys) { expect(Number(y.computable)).toBeLessThanOrEqual(150); expect(Number(y.accumulated)).toBeLessThanOrEqual(4500); }
    }
  });
});

// Matrices ficticias coherentes (solo para pruebas): 0..total en 15 tramos iguales; escala ascendente.
const ENT = 'le-1';
function careerCells(total = 6000, entityId = ENT): CareerCell[] {
  const step = total / 15;
  return CATEGORIES.flatMap((c) => LEVELS.map((l) => ({ category: c, level: l, min: D(step * (15 - l)), max: D(step * (16 - l)), entityId })));
}
function salaryCells(base = 600000, inc = 50000): SalaryCell[] {
  return CATEGORIES.flatMap((c, ci) => LEVELS.map((l) => ({ category: c, level: l, amount: D(base + ci * -20000 + (15 - l) * inc), weeklyHours: 44, entityId: ENT })));
}
const H1 = { entityId: ENT, maxExperiencePoints: D(1500), maxTrainingPoints: D(4500), pointsPerBiennium: D(100), maxBienniums: 15 };

describe('APS — Matriz 1 (puntajes y niveles): V-01 a V-05 y V-12', () => {
  it('una matriz completa y coherente no tiene bloqueos', () => {
    expect(blocking(validateCareerMatrix(H1, careerCells()))).toEqual([]);
  });
  it('rechaza matrices incompletas, duplicadas, con vacíos o de otra entidad', () => {
    const cells = careerCells();
    expect(blocking(validateCareerMatrix(H1, cells.slice(1))).map((c) => c.code)).toContain('V-02');
    expect(blocking(validateCareerMatrix(H1, [...cells, cells[0]])).map((c) => c.code)).toContain('V-03');
    const gap = cells.map((c) => (c.category === 'B' && c.level === 10 ? { ...c, min: c.min.add(1) } : c));
    expect(blocking(validateCareerMatrix(H1, gap)).map((c) => c.code)).toContain('V-04');
    expect(blocking(validateCareerMatrix(H1, careerCells(5000))).map((c) => c.code)).toContain('V-05');
    expect(blocking(validateCareerMatrix(H1, cells.map((c, i) => (i === 3 ? { ...c, entityId: 'otra' } : c)))).map((c) => c.code)).toContain('V-12');
    expect(blocking(validateCareerMatrix({ ...H1, pointsPerBiennium: D(200) }, cells)).map((c) => c.code)).toContain('V-05b');
  });
  it('nivel desde el puntaje: 0 → 15; máximo → 1', () => {
    const cells = careerCells();
    expect(levelFor(cells, 'C', D(0))).toBe(15);
    expect(levelFor(cells, 'C', D(399.9999))).toBe(15);
    expect(levelFor(cells, 'C', D(400))).toBe(14);
    expect(levelFor(cells, 'C', D(6000))).toBe(1);
    expect(levelFor(cells, 'C', D(6001))).toBeNull();
  });
});

describe('APS — Matriz 2 (sueldos): V-06 a V-09', () => {
  const sbmn = Object.fromEntries(CATEGORIES.map((c) => [c, D(500000)]));
  const career = { cells: careerCells(), pointsPerBiennium: D(100), maxBienniums: 15, maxExperiencePoints: D(1500), maxTrainingPoints: D(4500) };
  it('escala ascendente sobre el SBMN y con los mínimos de los arts. 41 y 42', () => {
    expect(blocking(validateSalaryScale({ entityId: ENT, jornadaRule: 'PROPORCIONAL_44' }, salaryCells(600000, 150000), sbmn, career))).toEqual([]);
  });
  it('bloquea escala no ascendente, bajo el SBMN o sin SBMN aprobado', () => {
    const flat = salaryCells(600000, 0);
    expect(blocking(validateSalaryScale({ entityId: ENT, jornadaRule: 'PROPORCIONAL_44' }, flat, sbmn, career)).map((c) => c.code)).toContain('V-06');
    expect(blocking(validateSalaryScale({ entityId: ENT, jornadaRule: 'PROPORCIONAL_44' }, salaryCells(400000, 80000), sbmn, career)).map((c) => c.code)).toContain('V-07');
    expect(blocking(validateSalaryScale({ entityId: ENT, jornadaRule: 'PROPORCIONAL_44' }, salaryCells(600000, 80000), {}, career)).map((c) => c.code)).toContain('V-07');
  });
  it('art. 41: el máximo de bienios debe dar ≥ 1,80 × SBMN; art. 42 para la capacitación', () => {
    const codes = blocking(validateSalaryScale({ entityId: ENT, jornadaRule: 'PROPORCIONAL_44' }, salaryCells(600000, 10000), sbmn, career)).map((c) => c.code);
    expect(codes).toContain('V-08');
    expect(codes).toContain('V-09');
  });
});

describe('APS — determinación del Sueldo Base APS (20 pasos) y Asignación de Atención Primaria', () => {
  const base: DeterminationInput = {
    regimeCode: 'LEY_19378', weeklyHours: 44, category: { decisionId: 'cd', code: 'B' }, experience: { bienniums: 3, points: D(300) }, trainingPoints: D(0),
    careerMatrix: { id: 'm1', cells: careerCells() }, level: { decisionId: 'ld', level: 15 },
    salaryScale: { id: 's1', jornadaRule: 'PROPORCIONAL_44', roundingRule: 'PESO_MITAD_ARRIBA', cells: salaryCells(600000, 80000) },
    sbmn: { parameterId: 'p', amount: D(500000) }, primaryCarePct: D(100), previousApplicable: null,
  };
  it('capacitación 0 es válida: usa el nivel APROBADO y la escala activa; asignación = 100%', () => {
    const r = determineBaseSalary(base);
    expect(r.status).toBe('CALCULADO');
    expect(n(r.applicableAmount)).toBe(580000); // B-15
    expect(n(r.primaryCareAmount)).toBe(580000);
    expect(r.calculatedLevel).toBe(15);
  });
  it('el nivel calculado distinto del aprobado no cambia el sueldo', () => {
    const r = determineBaseSalary({ ...base, experience: { bienniums: 10, points: D(1000) } });
    expect(r.calculatedLevel).toBe(13);
    expect(n(r.applicableAmount)).toBe(580000);
  });
  it('jornada parcial: BLOQUEADA mientras la proporcionalidad de la escala no esté validada (PVJ-21)', () => {
    const r = determineBaseSalary({ ...base, weeklyHours: 22 });
    expect(r.status).toBe('BLOQUEADO');
    expect(r.blockReasons.join()).toContain('PVJ-21');
    expect(r.applicableAmount).toBeNull();
  });
  it('jornada parcial proporcional a 44 horas con redondeo declarado (criterio validado)', () => {
    const r = determineBaseSalary({ ...base, weeklyHours: 22, proportionalValidated: true });
    expect(n(r.applicableAmount)).toBe(290000);
    expect(n(r.primaryCareAmount)).toBe(290000);
    expect(n(r.sbmnProportionalAmount)).toBe(250000);
    expect(n(determineBaseSalary({ ...base, weeklyHours: 33, proportionalValidated: true, salaryScale: { ...base.salaryScale!, roundingRule: 'PESO_TRUNCADO' } }).applicableAmount)).toBe(435000);
  });
  it('bloquea sin categoría, sin nivel aprobado, sin matrices activas o sin SBMN', () => {
    expect(determineBaseSalary({ ...base, category: null }).status).toBe('BLOQUEADO');
    expect(determineBaseSalary({ ...base, level: null }).blockReasons.join()).toContain('sin decisión de nivel aprobada');
    expect(determineBaseSalary({ ...base, careerMatrix: null }).status).toBe('BLOQUEADO');
    expect(determineBaseSalary({ ...base, salaryScale: null }).status).toBe('BLOQUEADO');
    expect(determineBaseSalary({ ...base, sbmn: null }).status).toBe('BLOQUEADO');
    expect(determineBaseSalary({ ...base, primaryCarePct: null }).status).toBe('BLOQUEADO');
    expect(determineBaseSalary({ ...base, regimeCode: 'CODIGO_TRABAJO' }).status).toBe('BLOQUEADO');
  });
  it('mínimo legal y garantía de no rebaja (PVJ-11) bloquean; incidencias sin regla quedan pendientes (PVJ-22)', () => {
    expect(determineBaseSalary({ ...base, sbmn: { parameterId: 'p', amount: D(700000) } }).blockReasons.join()).toContain('inferior al SBMN');
    expect(determineBaseSalary({ ...base, previousApplicable: D(600000) }).blockReasons.join()).toContain('PVJ-11');
    expect(determineBaseSalary({ ...base, unvalidatedIncidences: ['Descuento por atraso'] }).status).toBe('BLOQUEADO');
    expect(determineBaseSalary({ ...base, salaryScale: { ...base.salaryScale!, jornadaRule: 'TABLA_POR_JORNADA' }, weeklyHours: 33 }).blockReasons.join()).toContain('PVJ-21');
  });
  it('haber 1 y haber 2 comparten la base y el factor de proporcionalidad (ejemplo ilustrativo §29.3)', () => {
    expect(apsRemunerationLines(D(1000000), D(100), { days: 30, of: 30 })).toEqual({ haber1: D(1000000), haber2: D(1000000), total: D(2000000) });
    expect(n(apsRemunerationLines(D(1150000), D(100), { days: 30, of: 30 }).total)).toBe(2300000);
    const r = apsRemunerationLines(D(1000000), D(100), { days: 20, of: 30 });
    expect([n(r.haber1), n(r.haber2)]).toEqual([666667, 666667]);
    expect(() => apsRemunerationLines(D(1), D(100), { days: 31, of: 30 })).toThrow();
  });
  it('F1-10: ningún pago APS sin determinación controlada ni motor habilitado; otros regímenes no se afectan', () => {
    expect(apsPaymentBlockReason({ regimeCode: 'CODIGO_TRABAJO' }, null, false)).toBeNull();
    expect(apsPaymentBlockReason({ regimeCode: 'LEY_19378' }, null, true)).toContain('sin determinación');
    expect(apsPaymentBlockReason({ regimeCode: 'LEY_19378' }, { status: 'APROBADO' }, true)).toContain('sin determinación');
    expect(apsPaymentBlockReason({ regimeCode: 'LEY_19378' }, { status: 'CONTROLADO' }, false)).toContain('PVJ-13');
  });
});

describe('APS — sugerencia de categoría y huellas', () => {
  it('sugiere desde la profesión, sin aprobar', () => {
    expect(suggestCategory([], null).categoryCode).toBeNull();
    const s = suggestCategory([{ code: 'ENF', name: 'Enfermería', categoryCode: 'B', professionalTitleRequired: true, healthRegistryRequired: true }, { code: 'TENS', name: 'TENS', categoryCode: 'C', professionalTitleRequired: false, healthRegistryRequired: false }], 'Enfermera');
    expect(s.categoryCode).toBe('B');
    expect(s.requiresHealthRegistry).toBe(true);
    expect(s.basis.join()).toContain('categorías distintas');
  });
  it('huella estable independiente del orden de las claves', () => {
    expect(stableJson({ b: 1, a: D('2.5') })).toBe(stableJson({ a: D('2.5'), b: 1 }));
    expect(sha256({ a: 1 })).toHaveLength(64);
  });
});
