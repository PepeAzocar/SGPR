import { describe, expect, it } from 'vitest';
import { AlgorithmRegistry } from './algorithm.js';
import { ctRoute } from './ct-route.js';
import { formulaAlgorithm } from './configurable-formulas.js';
import { accumulatorAlgorithm } from './accumulators.js';
import { positionBetween, type SeqStep, validateSequence } from './sequence.js';

// Catálogo real del motor (los algoritmos no se ejecutan: solo se leen código, dependencias y conceptos).
const deps = { prisma: {} as never, reader: {} as never };
const registry = new AlgorithmRegistry([...ctRoute(deps), formulaAlgorithm(deps), formulaAlgorithm(deps, 'POST'), accumulatorAlgorithm(deps)]);
const ref = registry.plan('CODIGO_TRABAJO');
const catalog = { referenceOrder: ref.map((a) => a.code), algorithms: ref.map((a) => ({ code: a.code, dependsOn: a.dependsOn, kind: a.kind, concepts: a.concepts ?? [] })) };

/** Siembra de la migración 20261114090000_payroll_sequence_plan (plan v1). */
const SEED: Array<[string, number]> = [['CORE-ANTECEDENTES', 1000], ['CORE-SPLITTER', 1100], ['CT-01', 1200], ['CORE-FORMULAS', 1300], ['CT-01L', 1400], ['CT-02', 1500], ['CT-03', 1600], ['CT-04', 1700], ['CT-05', 1800],
  ['CT-06', 1900], ['CT-07', 2000], ['CT-07S', 2100], ['CT-08', 2200], ['CT-10', 2300], ['CORE-FORMULAS-POST', 2400], ['CT-09', 2500], ['CORE-ACUMULADORES', 2600]];
const seed = (): SeqStep[] => SEED.map(([code, sequence]) => ({ code, sequence, kind: ref.find((a) => a.code === code)!.kind === 'LEGAL' ? 'LEGAL' : 'CORE' }));
const cfg = (code: string, sequence: number, zone: 'PRE' | 'POST', extra: Partial<SeqStep> = {}): SeqStep => ({ code, sequence, zone, kind: 'CONFIGURABLE', name: `Paso ${code}`, functionalStage: zone === 'PRE' ? 'HABERES' : 'DESCUENTOS_TERCEROS', ...extra });
const run = (steps: SeqStep[], formulas?: Parameters<typeof validateSequence>[0]['formulas']) => validateSequence({ steps, ...catalog, formulas });

describe('SEQ-001 secuenciador', () => {
  it('la siembra del plan v1 reproduce exactamente el orden vigente del motor (17 pasos)', () => {
    expect(SEED.map(([c]) => c)).toEqual(catalog.referenceOrder);
    const v = run(seed());
    expect(v.ok).toBe(true);
    expect(v.order.map((o) => o.code)).toEqual(catalog.referenceOrder);
  });

  it('inserta un paso configurable entre CT-01L y CT-02 (caso de aceptación)', () => {
    const v = run([...seed(), cfg('CFG-BONO-ESPECIAL', positionBetween(1400, 1500)!, 'PRE')]);
    expect(v.ok).toBe(true);
    const codes = v.order.map((o) => o.code);
    expect(codes.slice(codes.indexOf('CT-01L'), codes.indexOf('CT-01L') + 3)).toEqual(['CT-01L', 'CFG-BONO-ESPECIAL', 'CT-02']);
    expect(v.order.find((o) => o.code === 'CFG-BONO-ESPECIAL')).toMatchObject({ sequence: 1450, dependsOn: ['CT-01'] });
  });

  it('la secuencia no puede contradecir una dependencia declarada', () => {
    const v = run([...seed(), cfg('CFG-X', 1250, 'PRE', { dependsOn: ['CT-01L'] })]);
    expect(v.ok).toBe(false);
    expect(v.errors.join()).toMatch(/CFG-X \(posición 1250\) depende de CT-01L \(posición 1400\)/);
  });

  it('rechaza dependencias inexistentes, autodependencias y ciclos', () => {
    expect(run([...seed(), cfg('CFG-X', 1450, 'PRE', { dependsOn: ['CFG-NO-EXISTE'] })]).errors.join()).toMatch(/depende de CFG-NO-EXISTE, que no existe/);
    expect(run([...seed(), cfg('CFG-X', 1450, 'PRE', { dependsOn: ['CFG-X'] })]).errors.join()).toMatch(/depende de sí mismo/);
    const c = run([...seed(), cfg('CFG-A', 1420, 'PRE', { dependsOn: ['CFG-B'] }), cfg('CFG-B', 1440, 'PRE', { dependsOn: ['CFG-A'] })]);
    expect(c.errors.join()).toMatch(/Dependencia circular: CFG-A → CFG-B → CFG-A|Dependencia circular: CFG-B → CFG-A → CFG-B/);
  });

  it('rechaza posiciones que el motor no sabe interpretar (fuera de las zonas PRE y POST)', () => {
    const between = run([...seed(), cfg('CFG-X', 1650, 'PRE')]);
    expect(between.errors.join()).toMatch(/posición incompatible con la zona PRE/);
    const postEarly = run([...seed(), cfg('CFG-Y', 2150, 'POST')]);
    expect(postEarly.errors.join()).toMatch(/posición incompatible con la zona POST/);
    const ok = run([...seed(), cfg('CFG-TERCEROS', 2450, 'POST')]);
    expect(ok.ok).toBe(true);
    expect(run([...seed(), cfg('CFG-Z', 2450, 'POST', { functionalStage: 'HABERES' })]).errors.join()).toMatch(/etapa funcional HABERES no corresponde a la zona POST/);
  });

  it('protege los algoritmos legales: no se quitan, no se inventan y conservan su orden relativo (solo se renumeran)', () => {
    expect(run(seed().filter((s) => s.code !== 'CT-07S')).errors.join()).toMatch(/Falta el algoritmo CT-07S/);
    expect(run([...seed(), { code: 'CT-11', kind: 'LEGAL', sequence: 2450 }]).errors.join()).toMatch(/CT-11: no es un algoritmo implementado/);
    // CT-04 y CT-05 no dependen entre sí, pero su orden relativo validado no se altera desde la interfaz.
    const swapped = seed().map((s) => (s.code === 'CT-04' ? { ...s, sequence: 1850 } : s));
    expect(run(swapped).errors.join()).toMatch(/conservan su orden relativo validado/);
    const renumbered = seed().map((s) => ({ ...s, sequence: s.sequence * 10 }));
    expect(run(renumbered).ok).toBe(true);
    expect(run([...seed(), { ...cfg('CFG-X', 1450, 'PRE'), code: 'CT-02' }]).ok).toBe(false);
  });

  it('rechaza posiciones duplicadas e identificadores mal formados', () => {
    expect(run([...seed(), cfg('CFG-X', 1400, 'PRE')]).errors.join()).toMatch(/La posición 1400 está asignada a más de un paso/);
    expect(run([...seed(), cfg('BONO', 1450, 'PRE')]).errors.join()).toMatch(/CFG-<CÓDIGO>/);
  });

  it('detecta referencias a resultados aún no disponibles y fórmulas ligadas a pasos inexistentes', () => {
    const steps = [...seed(), cfg('CFG-AA', 1450, 'PRE'), cfg('CFG-TT', 2450, 'POST')];
    const late = run(steps, [{ conceptCode: 'BONO_A', stepCode: 'CFG-AA', stage: 'PRE', references: ['DESC_T'] }, { conceptCode: 'DESC_T', stepCode: 'CFG-TT', stage: 'POST', references: [] }]);
    expect(late.errors.join()).toMatch(/Fórmula BONO_A \(CFG-AA, posición 1450\) lee DESC_T, que se calcula después en CFG-TT \(posición 2450\)/);
    const legalLate = run(steps, [{ conceptCode: 'BONO_A', stepCode: 'CFG-AA', stage: 'PRE', references: ['GRATIFICACION'] }]);
    expect(legalLate.errors.join()).toMatch(/lee GRATIFICACION, que se calcula después en CT-02/);
    const legalOk = run(steps, [{ conceptCode: 'BONO_A', stepCode: 'CFG-AA', stage: 'PRE', references: ['LICENCIA_MEDICA_DIAS', 'SUELDO_BASE'] }]);
    expect(legalOk.ok).toBe(true);
    const orphan = run(seed(), [{ conceptCode: 'BONO_A', stepCode: 'CFG-AA', stage: 'PRE', references: [] }]);
    // SEQ-002: una versión no activa ligada a un paso de otro plan (p. ej. descartado) solo se advierte.
    const pendingOrphan = run(seed(), [{ conceptCode: 'BONO_A', stepCode: 'CFG-AA', stage: 'PRE', references: [], pending: true }]);
    expect(pendingOrphan.ok).toBe(true);
    expect(pendingOrphan.warnings.join()).toMatch(/BONO_A \(no activa\): ligada a CFG-AA, que no está en este plan/);
    expect(orphan.errors.join()).toMatch(/se evalúa en CFG-AA, que no existe en el plan/);
    const stage = run(steps, [{ conceptCode: 'DESC', stepCode: 'CFG-AA', stage: 'POST', references: [] }]);
    expect(stage.errors.join()).toMatch(/etapa POST no corresponde a la zona PRE/);
  });

  it('SEQ-002: pasos desactivados — legales no; dependencias y lecturas de un paso inactivo se rechazan; fórmulas ligadas quedan advertidas', () => {
    expect(run(seed().map((s) => (s.code === 'CT-05' ? { ...s, active: false } : s))).errors.join()).toMatch(/CT-05: los algoritmos legales y de núcleo no se desactivan/);
    const steps = [...seed(), cfg('CFG-PREVIO', 1425, 'PRE', { active: false }), cfg('CFG-BONO', 1450, 'PRE', { dependsOn: ['CFG-PREVIO'] })];
    expect(run(steps).errors.join()).toMatch(/CFG-BONO depende de CFG-PREVIO, que está desactivado/);
    const reads = run([...seed(), cfg('CFG-PREVIO', 1425, 'PRE', { active: false }), cfg('CFG-BONO', 1450, 'PRE')],
      [{ conceptCode: 'AJUSTE_P', stepCode: 'CFG-PREVIO', stage: 'PRE', references: [] }, { conceptCode: 'BONO_B', stepCode: 'CFG-BONO', stage: 'PRE', references: ['AJUSTE_P'] }]);
    expect(reads.errors.join()).toMatch(/BONO_B \(CFG-BONO\) lee AJUSTE_P, que solo se calcula en CFG-PREVIO \(desactivado\)/);
    expect(reads.warnings.join()).toMatch(/AJUSTE_P: ligada a CFG-PREVIO, desactivado/);
    expect(reads.order.find((o) => o.code === 'CFG-PREVIO')?.active).toBe(false);
    const ok = run([...seed(), cfg('CFG-PREVIO', 1425, 'PRE'), cfg('CFG-BONO', 1450, 'PRE', { dependsOn: ['CFG-PREVIO'] })],
      [{ conceptCode: 'AJUSTE_P', stepCode: 'CFG-PREVIO', stage: 'PRE', references: [] }, { conceptCode: 'BONO_B', stepCode: 'CFG-BONO', stage: 'PRE', references: ['AJUSTE_P'] }]);
    expect(ok.ok).toBe(true);
    const reversed = run([...seed(), cfg('CFG-PREVIO', 1425, 'PRE', { dependsOn: ['CFG-BONO'] }), cfg('CFG-BONO', 1450, 'PRE')]);
    expect(reversed.errors.join()).toMatch(/CFG-PREVIO \(posición 1425\) depende de CFG-BONO \(posición 1450\)/);
  });

  it('posición entre dos pasos: punto medio entero o sin espacio', () => {
    expect(positionBetween(1400, 1500)).toBe(1450);
    expect(positionBetween(1400, 1401)).toBeNull();
  });
});
