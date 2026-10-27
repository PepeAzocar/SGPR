/**
 * Conceptos configurables del operador (Maestro de conceptos / Def. Proc. Cálculo) dentro
 * del MISMO motor: el algoritmo CORE-FORMULAS, tras el sueldo devengado (CT-01) y antes de
 * la gratificación y las cotizaciones (CT-02 en adelante), ejecuta cada concepto activo en
 * dos etapas:
 *
 *  1. Elegibilidad: cobertura (empleador, régimen, estamento, área, cargo, centro de costo,
 *     colaboradores y exclusiones) leída de Clases de Datos, y condiciones de aplicación
 *     (expresiones con las consultas especializadas). Cada una CUMPLE, NO CUMPLE o es NO
 *     VERIFICABLE. Con alguna NO CUMPLE el concepto no aplica; con alguna NO VERIFICABLE el
 *     concepto no se calcula y la liquidación queda bloqueada para cierre y pago (nunca una
 *     liquidación definitiva incompleta).
 *  2. Cálculo: monto base (reajustabilidad), variables del motor, parámetros, tablas,
 *     consultas especializadas y conceptos de los que depende; redondeo configurado.
 *     Bases compuestas (BIE-003): un concepto usa el resultado de otros conceptos de los
 *     que depende, en orden de dependencias y sin ciclos. Cada concepto tiene un monto
 *     TEÓRICO (la fórmula, mes completo) y un monto CALCULADO: si la versión es
 *     proporcional, teórico × DIAS_TRABAJADOS / 30, aplicado una sola vez por el motor.
 *     Una dependencia se usa por su código (calculado) o por CODIGO_TEORICO (teórico):
 *     una fórmula proporcional debe usar los teóricos para no proporcionar dos veces.
 *
 * Cada concepto se evalúa POR CONTRATO (BIE-004): con contratos simultáneos en estamentos
 * distintos, cobertura, condiciones, sueldo base y días son los de cada contrato.
 *
 * Sin motor legal del régimen (p. ej. Ley 19.464), solo en simulación, el paso se ejecuta
 * aislado (prepareStandalone): evalúa los conceptos sin generar liquidación pagable.
 *
 * Los conceptos legales (del sistema) los calculan solo los algoritmos CT: una fórmula
 * sobre ellos no se aplica ni se puede activar. La evaluación completa (condiciones,
 * antecedentes consultados, variables y operación) queda en la traza del motor.
 */
import type { PrismaService } from '../prisma/prisma.service.js';
import type { DataClassReader } from '../payroll-data/data-class-reader.service.js';
import { Dec, num, ref, type Decimal } from '../payroll-run/calculation-types.js';
import { SYSTEM_CONCEPT_CODES } from '../payroll-run/system-concepts.js';
import { evaluateFormula, extractVariables, FormulaError, NotVerifiableError, type TableRow } from '../payroll-formulas/formula-engine.js';
import type { PayrollAlgorithm } from './algorithm.js';
import { COMMERCIAL_MONTH_DAYS, commercialDays, peso } from './ct-rules.js';
import type { EngineState } from './algorithm.js';
import type { CalcContext } from '../payroll-run/calculation-types.js';
import { bindDataFunctions, temporalValues, type DataSnapshot, type FunctionCallTrace } from './data-functions.js';
import { loadDataSnapshot } from './data-functions.service.js';
import { conditionChecks, coverageChecks, verdictOf, type EligibilityCheck } from './eligibility.js';

export const FORMULA_ALGORITHM = 'CORE-FORMULAS';

/** Variables que el motor entrega a las fórmulas configurables (fuente única para el mantenedor). */
export const ENGINE_FORMULA_VARIABLES: Record<string, { description: string; source: string; legalParameter?: string }> = {
  SUELDO_BASE: { description: 'Sueldo base mensual pactado del contrato principal (CTR.SUELDO_BASE al cierre del período)', source: 'Clase de Datos CTR.SUELDO_BASE' },
  SUELDO_DEVENGADO: { description: 'Sueldo base devengado del período (resultado de CT-01)', source: 'CT-01' },
  DIAS_MES: { description: 'Días del mes comercial (30)', source: 'Motor' },
  DIAS_TRABAJADOS: { description: 'Días trabajados del período, mes comercial (resultado de CT-01)', source: 'CT-01' },
  HORAS_SEMANALES: { description: 'Jornada semanal pactada del contrato principal (CTR.JORNADA_SEMANAL)', source: 'Clase de Datos CTR.JORNADA_SEMANAL' },
  UF: { description: 'UF al último día del período', source: 'Parámetro legal UF', legalParameter: 'UF' },
  UTM: { description: 'UTM del período', source: 'Parámetro legal UTM', legalParameter: 'UTM' },
  IMM: { description: 'Ingreso mínimo mensual vigente', source: 'Parámetro legal IMM_GENERAL', legalParameter: 'IMM_GENERAL' },
};

const SYSTEM = new Set<string>(SYSTEM_CONCEPT_CODES);

/** Concepto legal: lo calcula un algoritmo CT; una fórmula configurable no lo reemplaza. */
export const isLegalConcept = (c: { code: string; isSystem: boolean }) => c.isSystem || SYSTEM.has(c.code);

export type { EligibilityCheck, Verdict } from './eligibility.js';
export interface ConceptEvaluation {
  conceptCode: string; conceptName: string; formulaId: string; version: number; simulated: boolean;
  outcome: 'ELEGIBLE' | 'NO ELEGIBLE' | 'NO VERIFICABLE' | 'BLOQUEADO';
  checks: EligibilityCheck[];
  formula: string; variables: Record<string, string>; calls: FunctionCallTrace[]; montoBase: string | null;
  raw: string | null; rounding: string; amount: string | null; reason: string | null;
  /** BIE-003: monto teórico (fórmula) y proporcionalidad aplicada por el motor. */
  theoretical?: string | null; proportionality?: string | null;
  contractId: string | null; costCenterId: string | null; fundingSource: string | null;
  /** BIE-004: estamento del contrato evaluado. */
  staffCategoryId?: string | null;
}

const dayStart = (d: string) => new Date(`${d}T00:00:00.000Z`);

/** Sufijo de la variable con el monto teórico de un concepto del que se depende. */
export const THEORETICAL_SUFFIX = '_TEORICO';
/** Variables ya proporcionadas a los días trabajados (no admisibles en una fórmula proporcional). */
export const PRORATED_VARIABLES = ['SUELDO_DEVENGADO', 'DIAS_TRABAJADOS'];

/**
 * Doble proporcionalidad de una versión proporcional: no usa variables ya proporcionadas
 * ni el monto calculado de un concepto proporcional (debe usar su teórico).
 */
export function doubleProportionality(names: string[], proportionalDeps: Set<string>): string[] {
  const errors: string[] = [];
  for (const n of names) {
    if (PRORATED_VARIABLES.includes(n)) errors.push(`${n} ya está proporcionado a los días trabajados: una fórmula proporcional usa montos teóricos (p. ej. SUELDO_BASE)`);
    if (proportionalDeps.has(n)) errors.push(`${n} es proporcional: use ${n}${THEORETICAL_SUFFIX} para no proporcionar dos veces`);
  }
  return errors;
}

/** Redondeo configurado del concepto (mitad hacia arriba). */
export function roundAmount(v: Decimal, mode: string): Decimal {
  if (mode === 'NINGUNO') return v.toDecimalPlaces(2, Dec.ROUND_HALF_UP);
  if (mode === 'DECENA') return v.dividedBy(10).toDecimalPlaces(0, Dec.ROUND_HALF_UP).times(10);
  if (mode === 'CENTENA') return v.dividedBy(100).toDecimalPlaces(0, Dec.ROUND_HALF_UP).times(100);
  return peso(v);
}

/** Orden por dependencias; los conceptos en un ciclo se informan aparte. */
function dependencyOrder<T extends { concept: { code: string }; dependsOn: string[] }>(list: T[]): { ordered: T[]; cyclic: T[] } {
  const byCode = new Map(list.map((f) => [f.concept.code, f]));
  const state = new Map<string, 'visiting' | 'done'>();
  const ordered: T[] = [], cyclic = new Set<T>();
  const visit = (f: T, path: string[]): boolean => {
    const s = state.get(f.concept.code);
    if (s === 'done') return true;
    if (s === 'visiting') { path.slice(path.indexOf(f.concept.code)).forEach((c) => cyclic.add(byCode.get(c)!)); return false; }
    state.set(f.concept.code, 'visiting');
    let ok = true;
    for (const d of f.dependsOn) { const g = byCode.get(d); if (g && !visit(g, [...path, f.concept.code])) ok = false; }
    state.set(f.concept.code, 'done');
    if (ok && !cyclic.has(f)) ordered.push(f);
    return ok;
  };
  for (const f of [...list].sort((a, b) => a.concept.code.localeCompare(b.concept.code))) visit(f, []);
  return { ordered: ordered.filter((f) => !cyclic.has(f)), cyclic: [...cyclic] };
}

/**
 * Simulación sin motor legal del régimen: antecedentes mínimos de los contratos (desde Clases
 * de Datos) y días según la vigencia del contrato en el período (mes comercial). No considera
 * ausencias ni licencias, que corresponden al motor legal del régimen (pendiente).
 */
export function prepareStandalone(ctx: CalcContext, state: EngineState) {
  const contracts = [...ctx.contracts].sort((a, b) => (a.from === b.from ? (a.contractId < b.contractId ? -1 : 1) : a.from < b.from ? -1 : 1));
  let max = 0;
  for (const c of contracts) {
    state.contracts.push({
      contractId: c.contractId, isPrimary: c === contracts[0], staffCategoryId: ref(c.values, 'CTR.ESTAMENTO'), costCenterId: ref(c.values, 'CTR.CENTRO_COSTO'),
      departmentId: ref(c.values, 'CTR.AREA'), positionId: ref(c.values, 'CTR.POSICION'), contractTypeId: ref(c.values, 'CTR.CALIDAD'),
      baseSalary: num(c.values, 'CTR.SUELDO_BASE') ?? new Dec(0), weeklyHours: num(c.values, 'CTR.JORNADA_SEMANAL'), from: c.from, to: c.to,
    });
    const days = Math.min(COMMERCIAL_MONTH_DAYS, commercialDays(c.from > ctx.period.start ? c.from : ctx.period.start, c.to < ctx.period.end ? c.to : ctx.period.end));
    state.values.set(`DIAS:${c.contractId}`, new Dec(days));
    max = Math.max(max, days);
  }
  state.values.set('DIAS_TRABAJADOS', new Dec(max));
  state.info.set('EARNING_CODES', 'SUELDO_BASE');
  state.notes.push('Simulación de concepto sin motor legal del régimen: no genera liquidación; días según la vigencia del contrato (sin ausencias ni licencias)');
}

export function formulaAlgorithm(deps: { prisma: PrismaService; reader?: DataClassReader }): PayrollAlgorithm {
  return {
    code: FORMULA_ALGORITHM, version: 3, regimes: ['CODIGO_TRABAJO'], dependsOn: ['CT-01'], kind: 'CONFIGURABLE',
    description: 'Conceptos configurables activos: elegibilidad (cobertura y condiciones sobre Clases de Datos: cumple, no cumple o no verificable) y cálculo (monto base, fórmula, dependencias y redondeo)',
    async run({ ctx, state, params }) {
      const end = dayStart(ctx.period.end);
      const sim = ctx.simulation?.formulaId;
      const formulas = await deps.prisma.payrollFormula.findMany({
        where: {
          OR: [
            {
              // Recálculo histórico: la versión vigente en el período, aunque después se haya reemplazado
              // (INACTIVE solo se alcanza desde ACTIVE: reemplazo o desactivación con fecha de término).
              status: { in: ['ACTIVE', 'INACTIVE'] }, effectiveFrom: { lte: end }, AND: [{ OR: [{ effectiveTo: null }, { effectiveTo: { gte: end } }] }, { OR: [{ laborRegimeId: null }, { laborRegimeId: ctx.process.laborRegimeId }] }, { OR: [{ legalEntityId: null }, { legalEntityId: ctx.process.legalEntityId }] }],
              concept: { isActive: true, calculationMode: 'FORMULA' },
            },
            ...(sim ? [{ id: sim }] : []),
          ],
        },
        include: { concept: true },
        orderBy: [{ priority: 'asc' }, { version: 'desc' }],
      });
      for (const f of formulas.filter((x) => isLegalConcept(x.concept))) {
        state.notes.push(`Fórmula ${f.concept.code} v${f.version} no aplicada: ${f.concept.code} es un concepto legal calculado por los algoritmos del régimen`);
      }
      // Una versión por concepto: la simulada, o la de alcance más específico (empleador > régimen > general).
      const spec = (f: (typeof formulas)[number]) => (f.id === sim ? 10 : 0) + (f.legalEntityId ? 2 : 0) + (f.laborRegimeId ? 1 : 0);
      const byConcept = new Map<string, (typeof formulas)[number]>();
      for (const f of formulas.filter((x) => !isLegalConcept(x.concept))) {
        const prev = byConcept.get(f.conceptId);
        if (!prev || spec(f) > spec(prev)) byConcept.set(f.conceptId, f);
      }
      if (!byConcept.size) return;

      const period = `${ctx.period.year}-${String(ctx.period.month).padStart(2, '0')}`;
      const temporal = temporalValues(period);

      // Parámetros y tablas configurables vigentes al cierre del período.
      const parameters = await deps.prisma.payrollParameterValue.findMany({
        where: { effectiveFrom: { lte: end }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: end } }], parameter: { isActive: true } },
        include: { parameter: true }, orderBy: { effectiveFrom: 'desc' },
      });
      const paramValue = new Map<string, (typeof parameters)[number]>();
      for (const p of parameters) if (!paramValue.has(p.parameter.code)) paramValue.set(p.parameter.code, p);
      const tableRows = await deps.prisma.payrollTableRow.findMany({
        where: { effectiveFrom: { lte: end }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: end } }], table: { isActive: true } },
        include: { table: true }, orderBy: { fromValue: 'asc' },
      });
      const tables: Record<string, TableRow[]> = {};
      for (const r of tableRows) (tables[r.table.code] ??= []).push({ from: r.fromValue.toNumber(), to: r.toValue?.toNumber() ?? null, value: r.resultValue.toNumber() });

      // Instantánea de Clases de Datos para las consultas especializadas (solo si hay lector).
      let snapshot: DataSnapshot | null = null;
      const snap = async () => (snapshot ??= deps.reader ? await loadDataSnapshot(deps.prisma, deps.reader, ctx.employeeId, period, ctx.asOf) : { records: [], laborRegimeCodes: {}, costCenterCodes: {} });

      const { ordered, cyclic } = dependencyOrder([...byConcept.values()]);
      for (const f of cyclic) params.block(`Concepto ${f.concept.code} v${f.version}: dependencia circular entre conceptos; no se calcula`);
      const proportionalCodes = new Set([...byConcept.values()].filter((x) => x.proportional).map((x) => x.concept.code));
      const codes = new Set(state.info.get('EARNING_CODES')!.split(','));
      const evaluations: ConceptEvaluation[] = (state.info.has('ELIGIBILITY') ? JSON.parse(state.info.get('ELIGIBILITY')!) : []) as ConceptEvaluation[];

      // Por contrato: el principal primero; cobertura, sueldo y días del contrato evaluado.
      const multi = state.contracts.length > 1;
      for (const contract of [...state.contracts].sort((x, y) => Number(y.isPrimary) - Number(x.isPrimary))) {
        const values = ctx.contracts.find((x) => x.contractId === contract.contractId)!.values;
        const baseLines = state.lines.filter((l) => l.conceptCode === 'SUELDO_BASE' && l.contractId === contract.contractId);
        const engine: Record<string, { value: Decimal; records: string[] }> = {
          SUELDO_BASE: { value: num(values, 'CTR.SUELDO_BASE') ?? new Dec(0), records: values['CTR.SUELDO_BASE'] ? [values['CTR.SUELDO_BASE']!.recordId] : [] },
          SUELDO_DEVENGADO: { value: baseLines.reduce((s, l) => s.plus(l.amount), new Dec(0)), records: baseLines.flatMap((l) => l.dataRecordIds ?? []) },
          DIAS_MES: { value: new Dec(COMMERCIAL_MONTH_DAYS), records: [] },
          DIAS_TRABAJADOS: { value: Dec.min(state.values.get(`DIAS:${contract.contractId}`) ?? state.values.get('DIAS_TRABAJADOS') ?? new Dec(0), COMMERCIAL_MONTH_DAYS), records: baseLines.flatMap((l) => l.dataRecordIds ?? []) },
          HORAS_SEMANALES: { value: num(values, 'CTR.JORNADA_SEMANAL') ?? new Dec(0), records: values['CTR.JORNADA_SEMANAL'] ? [values['CTR.JORNADA_SEMANAL']!.recordId] : [] },
        };
        const computed = new Map<string, Decimal | null>(); // calculado; null: no verificable o bloqueado
        const theoretical = new Map<string, Decimal | null>(); // teórico (antes de la proporcionalidad)

        for (const f of ordered) {
          const c = f.concept;
          const label = `Concepto ${c.code} v${f.version}${multi ? ` [contrato ${contract.contractId}]` : ''}`;
          const ev: ConceptEvaluation = {
            conceptCode: c.code, conceptName: c.name, formulaId: f.id, version: f.version, simulated: f.id === sim, outcome: 'ELEGIBLE', checks: [], formula: f.formulaExpression,
            variables: {}, calls: [], montoBase: null, raw: null, rounding: f.rounding, amount: null, reason: null, contractId: contract.contractId,
            costCenterId: ref(values, 'CTR.CENTRO_COSTO'), fundingSource: c.fundingSource, staffCategoryId: contract.staffCategoryId,
          };
          evaluations.push(ev);
          const finish = (outcome: ConceptEvaluation['outcome'], reason: string | null) => {
            ev.outcome = outcome; ev.reason = reason;
            if (outcome !== 'ELEGIBLE') { const v = outcome === 'NO ELEGIBLE' ? new Dec(0) : null; computed.set(c.code, v); theoretical.set(c.code, v); }
          };

          if (state.lines.some((l) => l.conceptCode === c.code && l.origin === 'VARIABLE_MOVEMENT' && l.contractId === contract.contractId)) {
            finish('NO ELEGIBLE', 'Existe una imputación aprobada del concepto en el período: prevalece la imputación');
            continue;
          }

          // Etapa 1a: cobertura desde Clases de Datos. Splitter: un concepto proporcional con varios
          // segmentos evalúa la cobertura en cada segmento (aplica solo en los que cumple); los demás,
          // con los antecedentes al cierre del período (una vez por período).
          const coverage = (f.coverage ?? {}) as Record<string, unknown>;
          const segs = (state.segments ?? []).filter((s) => s.contractId === contract.contractId && s.computableDays > 0 && s.values['CTR.SUELDO_BASE']);
          const bySegment = f.proportional && segs.length > 1;
          const segCoverage = bySegment ? segs.map((s) => ({ segment: s, checks: coverageChecks({ ...values, ...s.values }, coverage, ctx.employeeId) })).map((x) => ({ ...x, verdict: verdictOf(x.checks).verdict })) : [];
          if (!bySegment) ev.checks.push(...coverageChecks(values, coverage, ctx.employeeId));
          else {
            const unverifiable = segCoverage.filter((x) => x.verdict === 'NO VERIFICABLE');
            const covered = segCoverage.filter((x) => x.verdict === 'CUMPLE');
            if (unverifiable.length) ev.checks.push(...unverifiable.flatMap((x) => x.checks.map((k) => ({ ...k, detail: `[${x.segment.from} a ${x.segment.to}] ${k.detail}` }))));
            else if (!covered.length) ev.checks.push(...segCoverage[0].checks.map((k) => ({ ...k, detail: `[todos los segmentos] ${k.detail}` })));
            else ev.checks.push({ kind: 'COBERTURA', code: 'SEGMENTOS', label: 'Cobertura por segmento', result: 'CUMPLE', detail: `Aplica en ${covered.length} de ${segCoverage.length} segmentos: ${covered.map((x) => `${x.segment.from} a ${x.segment.to}`).join(', ')}` });
          }

          // Variables y funciones disponibles para condiciones y fórmula.
          const variables: Record<string, number | string> = { ...temporal };
          const used: string[] = [];
          const trace: Array<{ code: string; id: string; version: number; scope?: string | null }> = [{ code: `FORMULA:${c.code}`, id: f.id, version: f.version, scope: 'PAYROLL_FORMULA' }];
          const records: string[] = [];
          const conditions = [...(f.condition ? [{ code: 'CONDICION', label: 'Condición de la fórmula', expression: f.condition }] : []), ...(((f.conditions ?? []) as Array<{ code: string; label: string; expression: string }>))];
          const allExpr = [f.formulaExpression, ...conditions.map((x) => x.expression)];
          const names = [...new Set(allExpr.flatMap((e) => extractVariables(e)))];
          const missing: string[] = [];
          let unavailable = false;
          // Monto base según la reajustabilidad.
          const adj = f.adjustment as { mode: string; amount: number } | null;
          if (adj) {
            let base: Decimal | null = new Dec(adj.amount);
            if (adj.mode === 'PERCENT_SUELDO') base = engine.SUELDO_BASE.value.times(adj.amount).dividedBy(100);
            if (adj.mode === 'UF' || adj.mode === 'UTM' || adj.mode === 'IMM') {
              const code = adj.mode === 'IMM' ? 'IMM_GENERAL' : adj.mode;
              const v = await params.required(code, adj.mode === 'UTM' ? ctx.period.start : ctx.period.end, `Concepto ${c.code} (monto base en ${adj.mode})`);
              base = v ? v.times(adj.amount) : null;
            }
            if (base === null) unavailable = true;
            else { variables.MONTO_BASE = base.toNumber(); ev.montoBase = base.toString(); used.push(`MONTO_BASE=${base.toString()}`); }
          }
          for (const n of names) {
            if (n in temporal || n === 'MONTO_BASE') continue;
            const meta = ENGINE_FORMULA_VARIABLES[n];
            let v: Decimal | null | undefined;
            if (meta?.legalParameter) {
              v = await params.required(meta.legalParameter, ctx.period.end, `Concepto ${c.code} (variable ${n})`);
              if (!v) { unavailable = true; continue; }
            } else if (engine[n]) { v = engine[n].value; records.push(...engine[n].records); }
            else if (paramValue.has(n)) { const p = paramValue.get(n)!; v = new Dec(p.value.toString()); trace.push({ code: `PARAM:${n}`, id: p.id, version: 1, scope: 'PAYROLL_PARAMETER' }); }
            else if (f.dependsOn.includes(n) || (n.endsWith(THEORETICAL_SUFFIX) && f.dependsOn.includes(n.slice(0, -THEORETICAL_SUFFIX.length)))) {
              const dep = f.dependsOn.includes(n) ? n : n.slice(0, -THEORETICAL_SUFFIX.length);
              const source = dep === n ? computed : theoretical;
              if (!source.has(dep)) { missing.push(n); continue; }
              v = source.get(dep);
              if (v === null) { finish('NO VERIFICABLE', `Depende de ${dep}, que no pudo calcularse`); break; }
            }
            if (v === undefined) { missing.push(n); continue; }
            variables[n] = v!.toNumber();
            used.push(`${n}=${v!.toString()}`);
          }
          if (ev.outcome !== 'ELEGIBLE') { params.block(`${label}: ${ev.reason}`); continue; }
          if (missing.length) { finish('BLOQUEADO', `Variables no disponibles en el motor (${missing.join(', ')}); no se suponen valores`); params.block(`${label}: ${ev.reason}`); continue; }
          if (unavailable) { finish('BLOQUEADO', 'Falta un parámetro legal requerido (ver bloqueos)'); continue; }
          if (f.proportional) {
            const dbl = doubleProportionality(names, proportionalCodes);
            if (dbl.length) { finish('BLOQUEADO', `Doble proporcionalidad: ${dbl.join('; ')}`); params.block(`${label}: ${ev.reason}`); continue; }
          }
          ev.variables = Object.fromEntries(used.map((u) => u.split('=') as [string, string]));

          // Etapa 1b: condiciones de aplicación (consultas especializadas sobre Clases de Datos).
          const functions = bindDataFunctions(await snap(), ev.calls, { contractId: contract.contractId });
          const cond = conditionChecks(conditions, { variables, tables, snapshot: await snap(), contractId: contract.contractId });
          ev.checks.push(...cond.checks);
          if (cond.definitionError) { finish('BLOQUEADO', cond.definitionError); params.block(`${label}: ${cond.definitionError}`); continue; }
          const v = verdictOf(ev.checks);
          if (v.verdict === 'NO CUMPLE') { finish('NO ELEGIBLE', v.reason); continue; }
          if (v.verdict === 'NO VERIFICABLE') {
            finish('NO VERIFICABLE', v.reason);
            params.block(`${label}: elegibilidad no verificable — ${ev.checks.filter((x) => x.result === 'NO VERIFICABLE').map((x) => x.detail).join('; ')}`);
            continue;
          }

          // Etapa 2: cálculo.
          let amount: Decimal, theory: Decimal;
          let shares: Array<{ segmentId: string; weight: Decimal }> | undefined;
          try {
            const raw = new Dec(evaluateFormula(f.formulaExpression, { variables, tables, functions }));
            theory = roundAmount(raw, f.rounding);
            ev.theoretical = theory.toString();
            if (f.proportional) {
              // Única proporcionalidad: teórico × días trabajados / 30 (mes comercial), luego redondeo.
              const days = engine.DIAS_TRABAJADOS.value;
              let prorated = raw.times(days).dividedBy(COMMERCIAL_MONTH_DAYS);
              ev.proportionality = `${raw.toString()} × ${days.toString()} / ${COMMERCIAL_MONTH_DAYS}`;
              if (bySegment) {
                // Splitter: teórico de cada grupo de segmentos con su sueldo y jornada vigentes × sus días / 30;
                // un solo redondeo del total (sin duplicar haberes ni redondeos por segmento).
                const groups: Array<{ vars: Record<string, number | string>; key: string; days: number; segments: Array<{ id: string; days: number }> }> = [];
                for (const { segment: sg } of segCoverage.filter((x) => x.verdict === 'CUMPLE')) {
                  const vars = { ...variables };
                  if ('SUELDO_BASE' in vars) vars.SUELDO_BASE = num(sg.values, 'CTR.SUELDO_BASE')!.toNumber();
                  if ('MONTO_BASE' in vars && adj?.mode === 'PERCENT_SUELDO') vars.MONTO_BASE = num(sg.values, 'CTR.SUELDO_BASE')!.times(adj.amount).dividedBy(100).toNumber();
                  if ('HORAS_SEMANALES' in vars) vars.HORAS_SEMANALES = (num(sg.values, 'CTR.JORNADA_SEMANAL') ?? new Dec(0)).toNumber();
                  const key = JSON.stringify([vars.SUELDO_BASE, vars.HORAS_SEMANALES, vars.MONTO_BASE]);
                  const last = groups.at(-1);
                  if (last && last.key === key) { last.days += sg.computableDays; last.segments.push({ id: sg.id, days: sg.computableDays }); }
                  else groups.push({ vars, key, days: sg.computableDays, segments: [{ id: sg.id, days: sg.computableDays }] });
                  for (const r of ['CTR.SUELDO_BASE', 'CTR.JORNADA_SEMANAL']) if (sg.values[r]) records.push(sg.values[r].recordId);
                }
                prorated = new Dec(0);
                const parts: string[] = [];
                shares = [];
                for (const g of groups) {
                  const rg = new Dec(evaluateFormula(f.formulaExpression, { variables: g.vars, tables, functions }));
                  prorated = prorated.plus(rg.times(g.days).dividedBy(COMMERCIAL_MONTH_DAYS));
                  parts.push(`${rg.toString()} × ${g.days} / ${COMMERCIAL_MONTH_DAYS}`);
                  shares.push(...g.segments.map((x) => ({ segmentId: x.id, weight: rg.times(x.days) })));
                }
                ev.proportionality = `por segmento: ${parts.join(' + ')}`;
              }
              ev.raw = prorated.toString();
              records.push(...engine.DIAS_TRABAJADOS.records);
              amount = roundAmount(prorated, f.rounding);
            } else {
              ev.raw = raw.toString();
              amount = theory;
            }
          } catch (err) {
            if (err instanceof NotVerifiableError) { finish('NO VERIFICABLE', err.message); params.block(`${label}: ${err.message}`); continue; }
            if (err instanceof FormulaError) { finish('BLOQUEADO', err.message); params.block(`${label}: ${err.message}`); continue; }
            throw err;
          }
          if (amount.isNegative()) { finish('BLOQUEADO', `Resultado negativo (${amount.toFixed(0)})`); params.block(`${label}: resultado negativo (${amount.toFixed(0)})`); continue; }
          ev.amount = amount.toString();
          computed.set(c.code, amount);
          theoretical.set(c.code, theory);
          if (amount.isZero()) continue;
          for (const t of names.filter((n) => tables[n])) trace.push({ code: `TABLE:${t}`, id: t, version: 1, scope: 'PAYROLL_TABLE' });
          for (const t of [...ev.calls, ...ev.checks.flatMap((x) => x.calls ?? [])].flatMap((x) => x.tables ?? [])) {
            if (!trace.some((x) => x.id === t.id)) trace.push({ code: t.table, id: t.id, version: t.version, scope: 'BIENNIUM_FACTOR_TABLE' });
          }
          if (c.type === 'EARNING') codes.add(c.code);
          const callRecords = [...ev.calls, ...ev.checks.flatMap((x) => x.calls ?? [])].flatMap((x) => x.records.map((r) => r.recordId));
          state.lines.push({
            conceptCode: c.code, conceptId: c.id, amount, contractId: contract.contractId, origin: 'SYSTEM_CALCULATION',
            dataItemCode: c.dataClassCode ?? (records.length ? 'CTR.SUELDO_BASE' : null), dataRecordIds: [...new Set([...records, ...callRecords])],
            formula: `Concepto configurable v${f.version}: ${f.formulaExpression}${used.length ? ` con ${used.join(', ')}` : ''}${f.proportional ? (shares?.length ? ` · ${ev.proportionality}` : ` · teórico ${theory.toString()} × días trabajados / 30`) : ''}`.slice(0, 300),
            parameters: [...trace, ...params.takeUsed()],
            ...(shares?.length ? { segmentShares: shares } : {}),
            ...(c.isEmployerContribution ? { employerCost: true } : {}),
            ...(c.type === 'EARNING' && !c.isEmployerContribution ? {
              taxable: c.incomeTaxable, pensionable: c.pensionTaxable, healthTaxable: c.healthTaxable,
              unemploymentTaxable: c.afcTaxable, incomeTaxable: c.incomeTaxable,
            } : {}),
          });
        }
      }
      state.info.set('EARNING_CODES', [...codes].join(','));
      state.info.set('ELIGIBILITY', JSON.stringify(evaluations));
    },
  };
}
