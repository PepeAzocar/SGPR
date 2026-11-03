/**
 * SEQ-001 — Secuenciador configurable de Nómina (reglas puras, sin base de datos).
 *
 * La posición de ejecución (sequence) es un número independiente del identificador, de las
 * dependencias, de la aplicabilidad y de la versión. Las dependencias siguen siendo restricciones
 * obligatorias: un paso solo puede ubicarse después de todo aquello de lo que depende.
 *
 * Tipos de paso:
 * - LEGAL y CORE: algoritmos implementados en TypeScript (registro del motor). No se crean ni
 *   eliminan desde la interfaz y conservan su orden relativo validado (se pueden renumerar).
 * - CONFIGURABLE (CFG-*): pasos que el motor interpreta con el evaluador de fórmulas existente.
 *   Solo pueden ubicarse en las zonas que ese evaluador sabe ejecutar:
 *   PRE  — después de CT-01 y antes de CT-02 (antes de gratificación y bases legales: haberes).
 *   POST — después de CT-08 y CT-10 y antes de CT-09 (descuentos de terceros, voluntarios, aportes).
 */

export type StepKind = 'LEGAL' | 'CORE' | 'CONFIGURABLE';
export type Zone = 'PRE' | 'POST';
export interface SeqStep { code: string; kind: StepKind; sequence: number; zone?: Zone | null; dependsOn?: string[]; name?: string | null; functionalStage?: string | null; /** SEQ-002: paso configurable desactivado (se conserva, no se ejecuta). */ active?: boolean }
export interface AlgoInfo { code: string; dependsOn: string[]; kind?: string; concepts?: string[] }
/** Fórmula vigente: concepto, paso que la evalúa (CFG-* o el paso base de su etapa) y conceptos que lee. */
export interface FormulaRef { conceptCode: string; stepCode: string; stage: string; references: string[]; formulaId?: string; version?: number; /** SEQ-002: versión aún no activa (borrador, pruebas, aprobada). */ pending?: boolean }

export const DEFAULT_FORMULA_STEP: Record<Zone, string> = { PRE: 'CORE-FORMULAS', POST: 'CORE-FORMULAS-POST' };
export const ZONE_ANCHORS: Record<Zone, { after: string[]; before: string[]; label: string }> = {
  PRE: { after: ['CT-01'], before: ['CT-02'], label: 'después de CT-01 y antes de CT-02 (antes de gratificación y bases legales)' },
  POST: { after: ['CT-08', 'CT-10'], before: ['CT-09'], label: 'después de CT-08 y CT-10 y antes de CT-09 (después de impuesto y aportes, antes de totales)' },
};
export const FUNCTIONAL_STAGES: Record<Zone, string[]> = {
  PRE: ['HABERES', 'HABERES_NO_IMPONIBLES', 'AJUSTES_PREVIOS'],
  POST: ['DESCUENTOS_TERCEROS', 'DESCUENTOS_VOLUNTARIOS', 'APORTES_EMPLEADOR', 'HABERES_NO_IMPONIBLES', 'OTROS'],
};
export const STEP_CODE_RE = /^CFG-[A-Z0-9-]{2,36}$/;

/** Dependencias efectivas de un paso: las del algoritmo registrado o, si es configurable, el ancla de su zona más las declaradas. */
export function effectiveDeps(s: SeqStep, algos: Map<string, AlgoInfo>) {
  if (s.kind === 'CONFIGURABLE') return [...new Set([...(s.zone ? ZONE_ANCHORS[s.zone].after : []), ...(s.dependsOn ?? [])])];
  return algos.get(s.code)?.dependsOn ?? [];
}

export interface SequenceValidation {
  ok: boolean; errors: string[]; warnings: string[];
  order: Array<{ position: number; code: string; kind: StepKind; sequence: number; zone: Zone | null; functionalStage: string | null; name: string | null; dependsOn: string[]; formulas: string[]; active: boolean }>;
}

/**
 * Valida un plan: estructura, protecciones de los algoritmos TypeScript, zonas de los pasos
 * configurables, dependencias inexistentes, ciclos, contradicciones entre posición y dependencias, y
 * (si se entregan las fórmulas vigentes) referencias a resultados aún no disponibles.
 */
export function validateSequence(input: { steps: SeqStep[]; algorithms: AlgoInfo[]; referenceOrder: string[]; formulas?: FormulaRef[] }): SequenceValidation {
  const errors: string[] = [], warnings: string[] = [];
  const algos = new Map(input.algorithms.map((a) => [a.code, a]));
  const steps = [...input.steps].sort((a, b) => a.sequence - b.sequence);
  const byCode = new Map<string, SeqStep>();
  for (const s of steps) {
    if (!Number.isInteger(s.sequence) || s.sequence <= 0) errors.push(`${s.code}: la posición debe ser un entero positivo`);
    if (byCode.has(s.code)) errors.push(`${s.code} figura más de una vez en el plan`);
    byCode.set(s.code, s);
  }
  const seqs = steps.map((s) => s.sequence);
  for (const n of new Set(seqs.filter((x, i) => seqs.indexOf(x) !== i))) errors.push(`La posición ${n} está asignada a más de un paso`);

  // Algoritmos TypeScript: todos presentes, ninguno inventado, orden relativo validado intacto.
  for (const a of input.referenceOrder) if (!byCode.has(a)) errors.push(`Falta el algoritmo ${a}: los algoritmos legales y de núcleo no se pueden quitar del plan`);
  for (const s of steps) {
    if (s.kind === 'CONFIGURABLE') {
      if (!STEP_CODE_RE.test(s.code)) errors.push(`${s.code}: un paso configurable se identifica como CFG-<CÓDIGO> (mayúsculas, números o guion)`);
      if (algos.has(s.code)) errors.push(`${s.code}: el identificador corresponde a un algoritmo del motor`);
      if (!s.zone || !ZONE_ANCHORS[s.zone]) errors.push(`${s.code}: indique la zona de ejecución (PRE o POST)`);
      else if (s.functionalStage && !FUNCTIONAL_STAGES[s.zone].includes(s.functionalStage)) errors.push(`${s.code}: la etapa funcional ${s.functionalStage} no corresponde a la zona ${s.zone} (${FUNCTIONAL_STAGES[s.zone].join(', ')})`);
      if (!s.name?.trim()) errors.push(`${s.code}: indique el nombre del paso`);
    } else if (s.active === false) errors.push(`${s.code}: los algoritmos legales y de núcleo no se desactivan`);
    else if (!algos.has(s.code)) errors.push(`${s.code}: no es un algoritmo implementado en el motor; solo se pueden crear pasos configurables (CFG-*)`);
  }
  const fixed = steps.filter((s) => s.kind !== 'CONFIGURABLE' && algos.has(s.code)).map((s) => s.code);
  const ref = input.referenceOrder.filter((c) => byCode.has(c));
  if (fixed.join() !== ref.join()) {
    const i = fixed.findIndex((c, k) => c !== ref[k]);
    errors.push(`Los algoritmos legales y de núcleo conservan su orden relativo validado: en la posición relativa ${i + 1} se esperaba ${ref[i]} y se encontró ${fixed[i]} (solo pueden renumerarse sin alterar ese orden)`);
  }

  // Dependencias: existentes, sin ciclos y siempre en una posición anterior.
  const deps = new Map(steps.map((s) => [s.code, effectiveDeps(s, algos)]));
  for (const s of steps) for (const d of deps.get(s.code)!) {
    if (d === s.code) errors.push(`${s.code} depende de sí mismo`);
    else if (!byCode.has(d)) errors.push(`${s.code} depende de ${d}, que no existe en el plan`);
    else if (s.active !== false && byCode.get(d)!.active === false) errors.push(`${s.code} depende de ${d}, que está desactivado: actívelo o quite la dependencia`);
  }
  const state = new Map<string, 'visiting' | 'done'>(), cycles = new Set<string>();
  const visit = (c: string, path: string[]) => {
    if (state.get(c) === 'done') return;
    if (state.get(c) === 'visiting') { cycles.add([...path.slice(path.indexOf(c)), c].join(' → ')); return; }
    state.set(c, 'visiting');
    for (const d of deps.get(c) ?? []) if (byCode.has(d) && d !== c) visit(d, [...path, c]);
    state.set(c, 'done');
  };
  for (const s of steps) visit(s.code, []);
  for (const c of cycles) errors.push(`Dependencia circular: ${c}`);
  for (const s of steps) for (const d of deps.get(s.code)!) {
    const t = byCode.get(d);
    if (t && d !== s.code && t.sequence >= s.sequence) errors.push(`${s.code} (posición ${s.sequence}) depende de ${d} (posición ${t.sequence}): la secuencia no puede contradecir la dependencia`);
  }

  // Zonas interpretables por el motor para los pasos configurables.
  for (const s of steps.filter((x) => x.kind === 'CONFIGURABLE' && x.zone && ZONE_ANCHORS[x.zone])) {
    const z = ZONE_ANCHORS[s.zone!];
    const after = z.after.map((c) => byCode.get(c)).filter(Boolean) as SeqStep[], before = z.before.map((c) => byCode.get(c)).filter(Boolean) as SeqStep[];
    if (after.some((a) => a.sequence >= s.sequence) || before.some((b) => b.sequence <= s.sequence)) {
      errors.push(`${s.code} (posición ${s.sequence}): posición incompatible con la zona ${s.zone}; el motor interpreta esta zona solo ${z.label}`);
    }
  }

  // Fórmulas: paso existente, etapa coherente y referencias a resultados ya disponibles.
  const formulas = input.formulas ?? [];
  const producers = new Map<string, Set<string>>();
  for (const f of formulas) producers.set(f.conceptCode, (producers.get(f.conceptCode) ?? new Set()).add(f.stepCode));
  const algoProducer = new Map<string, string>();
  for (const a of input.algorithms) for (const c of a.concepts ?? []) algoProducer.set(c, a.code);
  for (const f of formulas) {
    const tag = `Fórmula ${f.conceptCode}${f.version ? ` v${f.version}` : ''}`;
    const step = byCode.get(f.stepCode);
    // Una versión aún no activa ligada a un paso ajeno a este plan no se calcula con él: se advierte (al activarla se exige el paso).
    if (!step && f.pending) { warnings.push(`${tag} (no activa): ligada a ${f.stepCode}, que no está en este plan; no podrá activarse mientras rija este plan`); continue; }
    if (!step) { errors.push(`${tag}: se evalúa en ${f.stepCode}, que no existe en el plan (sus montos no se calcularían)`); continue; }
    if (step.active === false) { warnings.push(`${tag}: ligada a ${f.stepCode}, desactivado; no se calcula mientras el paso esté inactivo`); continue; }
    const zone = step.kind === 'CONFIGURABLE' ? step.zone : f.stepCode === DEFAULT_FORMULA_STEP.POST ? 'POST' : f.stepCode === DEFAULT_FORMULA_STEP.PRE ? 'PRE' : null;
    if (zone && zone !== f.stage) errors.push(`${tag}: su etapa ${f.stage} no corresponde a la zona ${zone} de ${f.stepCode}`);
    for (const r of new Set(f.references)) {
      const from = [...(producers.get(r) ?? [])].map((c) => byCode.get(c)).filter(Boolean) as SeqStep[];
      const alg = algoProducer.get(r) ? byCode.get(algoProducer.get(r)!) : undefined;
      if (alg) from.push(alg);
      const off = from.length > 0 && from.every((p) => p.active === false);
      if (off) { errors.push(`${tag} (${f.stepCode}) lee ${r}, que solo se calcula en ${from.map((p) => p.code).join(', ')} (desactivado): resultado no disponible`); continue; }
      const late = from.filter((p) => p.active !== false && p.sequence > step.sequence);
      if (late.length) errors.push(`${tag} (${f.stepCode}, posición ${step.sequence}) lee ${r}, que se calcula después en ${late.map((p) => `${p.code} (posición ${p.sequence})`).join(', ')}: resultado no disponible`);
    }
  }
  const configurable = steps.filter((s) => s.kind === 'CONFIGURABLE');
  for (const s of configurable) if (input.formulas && s.active !== false && !formulas.some((f) => f.stepCode === s.code)) warnings.push(`${s.code}: no tiene fórmulas vigentes ligadas (se ejecuta sin producir líneas)`);

  return {
    ok: errors.length === 0, errors: [...new Set(errors)], warnings,
    order: steps.map((s, i) => ({ position: i + 1, code: s.code, kind: s.kind, sequence: s.sequence, zone: s.kind === 'CONFIGURABLE' ? s.zone ?? null : null, functionalStage: s.functionalStage ?? null, name: s.name ?? null,
      dependsOn: deps.get(s.code) ?? [], formulas: formulas.filter((f) => f.stepCode === s.code).map((f) => f.conceptCode), active: s.active !== false })),
  };
}

/** Conceptos que una fórmula lee: variables CONCEPTO_X y dependencias declaradas. */
export function formulaReferences(expression: string, condition: string | null | undefined, dependsOn: string[]) {
  const refs = new Set(dependsOn);
  for (const m of `${expression} ${condition ?? ''}`.matchAll(/\bCONCEPTO_([A-Z0-9_]+)/g)) refs.add(m[1].replace(/_TEORICO$/, ''));
  return [...refs];
}

/** Siguiente posición libre entre dos pasos (punto medio), o null si no hay espacio entero. */
export function positionBetween(before: number, after: number) {
  const mid = Math.floor((before + after) / 2);
  return mid > before && mid < after ? mid : null;
}
