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
import { evaluateFormulaDecimal, extractVariables, FormulaError, NotVerifiableError, type FormulaValue, type TableRow } from '../payroll-formulas/formula-engine.js';
import type { DataReading } from '../payroll-data/data-class-reader.service.js';
import { criteriaItems, evaluateGroup, type CriterionNode } from '../target-groups/criteria.js';
import { loadAttributeCatalog, resolveAttributes, type AttributeCatalog, type AttributeReader, type MasterCache } from '../target-groups/group-attributes.js';
import { ACCUMULATOR_PREFIX, computeAccumulators, loadAccumulators, memberMatches, type AccumulatorDef } from './accumulators.js';
import type { PayrollAlgorithm } from './algorithm.js';
import { COMMERCIAL_MONTH_DAYS, commercialDays, peso } from './ct-rules.js';
import type { EngineState } from './algorithm.js';
import type { CalcContext } from '../payroll-run/calculation-types.js';
import { bindDataFunctions, temporalValues, type DataSnapshot, type FunctionCallTrace } from './data-functions.js';
import { loadDataSnapshot } from './data-functions.service.js';
import { conditionChecks, coverageChecks, verdictOf, type EligibilityCheck } from './eligibility.js';
import { CT_CONCEPT_PRODUCER } from './ct-route.js';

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
  /** Motor parametrizable: comportamiento frente al Splitter, etapa y grupo objetivo aplicado. */
  segmentation?: string; stage?: string;
  /** SEQ-001: paso del plan que evaluó el concepto (CORE-FORMULAS, CORE-FORMULAS-POST o CFG-*). */
  step?: string;
  targetGroup?: { code: string; version: number; versionId: string };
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

/** Comportamiento de una versión frente al Splitter (NULL: según «proporcional», como antes). */
export type Segmentation = 'PROPORCIONAL_SEGMENTO' | 'CONDICIONAL_VIGENCIA' | 'UNA_VEZ' | 'OCURRENCIA' | 'NO_AFECTADO';
export const SEGMENTATIONS: Record<Segmentation, string> = {
  PROPORCIONAL_SEGMENTO: 'Proporcional por segmento (variables y elegibilidad de cada segmento; días / 30)',
  CONDICIONAL_VIGENCIA: 'Condicional por vigencia (monto al cierre × días de los segmentos elegibles / 30)',
  UNA_VEZ: 'Una vez por período (monto completo si es elegible en algún segmento)',
  OCURRENCIA: 'Por ocurrencia (una vez por cada novedad aprobada del concepto)',
  NO_AFECTADO: 'No afectado por el Splitter (antecedentes al cierre del período)',
};
export const segmentationOf = (f: { segmentation?: string | null; proportional: boolean }): Segmentation => (f.segmentation as Segmentation | null) ?? (f.proportional ? 'PROPORCIONAL_SEGMENTO' : 'NO_AFECTADO');
export const isProrated = (m: Segmentation) => m === 'PROPORCIONAL_SEGMENTO' || m === 'CONDICIONAL_VIGENCIA';
/** Variables de una novedad (concepto por ocurrencia). */
export const OCCURRENCE_VARIABLES: Record<string, string> = { CANTIDAD: 'Cantidad informada en la novedad', VALOR_UNITARIO: 'Valor unitario informado en la novedad', MONTO_IMPUTADO: 'Monto informado en la novedad' };
/** Prefijos de variables: parámetro legal vigente, resultado de un concepto ya calculado y acumulador (etapa POST). */
export const LEGAL_PARAM_PREFIX = 'PL_';
export const CONCEPT_PREFIX = 'CONCEPTO_';
export { ACCUMULATOR_PREFIX };
export const POST_FORMULA_ALGORITHM = 'CORE-FORMULAS-POST';

type FormulaRow = Awaited<ReturnType<PrismaService['payrollFormula']['findMany']>>[number] & { concept: { id: string; code: string; name: string; type: string; isSystem: boolean; incomeTaxable: boolean; pensionTaxable: boolean; healthTaxable: boolean; afcTaxable: boolean; isEmployerContribution: boolean; dataClassCode: string | null; fundingSource: string | null } };

/**
 * SEQ-001: paso configurable del plan de secuencia (CFG-*). Evalúa solo las fórmulas ligadas a su
 * código, con la semántica de su zona (PRE o POST); los pasos base CORE-FORMULAS y
 * CORE-FORMULAS-POST evalúan las fórmulas sin paso asignado.
 */
export interface ConfigurableStep { code: string; name: string; description?: string | null; dependsOn: string[] }

export function formulaAlgorithm(deps: { prisma: PrismaService; reader?: DataClassReader }, stage: 'PRE' | 'POST' = 'PRE', step?: ConfigurableStep): PayrollAlgorithm {
  const post = stage === 'POST';
  const selfCode = step?.code ?? (post ? POST_FORMULA_ALGORITHM : FORMULA_ALGORITHM);
  const stepCode = step?.code ?? null;
  // Pasos posteriores a otra etapa de fórmulas: leen los resultados de las etapas anteriores.
  const prior = post || !!step;
  return {
    code: selfCode, version: step ? 1 : post ? 1 : 4, regimes: ['CODIGO_TRABAJO'], dependsOn: [...new Set([...(post ? ['CT-08', 'CT-10'] : ['CT-01']), ...(step?.dependsOn ?? [])])], kind: 'CONFIGURABLE',
    description: step
      ? `Paso configurable ${step.name} (zona ${stage}): evalúa las fórmulas ligadas a ${step.code}${step.description ? ` — ${step.description}` : ''}`
      : post
        ? 'Conceptos configurables de la etapa POST (después de bases, cotizaciones e impuesto): descuentos, aportes y haberes no imponibles ni tributables, con acumuladores'
        : 'Conceptos configurables activos: grupo objetivo y cobertura sobre Clases de Datos, condiciones, comportamiento frente al Splitter y cálculo (monto base, fórmula, dependencias y redondeo)',
    async run({ ctx, state, params }) {
      const end = dayStart(ctx.period.end);
      const sim = ctx.simulation?.formulaId;
      const simIds = [...new Set([...(sim ? [sim] : []), ...(ctx.simulation?.formulaIds ?? [])])];
      const isSim = (id: string) => simIds.includes(id);
      const all = (await deps.prisma.payrollFormula.findMany({
        where: {
          OR: [
            {
              // Recálculo histórico: la versión vigente en el período, aunque después se haya reemplazado
              // (INACTIVE solo se alcanza desde ACTIVE: reemplazo o desactivación con fecha de término).
              status: { in: ['ACTIVE', 'INACTIVE'] }, stage, effectiveFrom: { lte: end }, AND: [{ OR: [{ effectiveTo: null }, { effectiveTo: { gte: end } }] }, { OR: [{ laborRegimeId: null }, { laborRegimeId: ctx.process.laborRegimeId }] }, { OR: [{ legalEntityId: null }, { legalEntityId: ctx.process.legalEntityId }] }],
              concept: { isActive: true, calculationMode: 'FORMULA' },
            },
            ...(simIds.length ? [{ id: { in: simIds } }] : []),
          ],
        },
        include: { concept: true },
        orderBy: [{ priority: 'asc' }, { version: 'desc' }],
      })) as FormulaRow[];
      const formulas = all.filter((f) => (f.stage ?? 'PRE') === stage && (f.sequenceStepCode ?? null) === stepCode);
      for (const f of formulas.filter((x) => isLegalConcept(x.concept))) {
        state.notes.push(`Fórmula ${f.concept.code} v${f.version} no aplicada: ${f.concept.code} es un concepto legal calculado por los algoritmos del régimen`);
      }
      // Una versión por concepto: la simulada, o la de alcance más específico (empleador > régimen > general).
      const spec = (f: FormulaRow) => (isSim(f.id) ? 10 : 0) + (f.legalEntityId ? 2 : 0) + (f.laborRegimeId ? 1 : 0);
      const byConcept = new Map<string, FormulaRow>();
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

      // Grupos objetivo: versiones (activas o ya reemplazadas) vigentes en algún día del período.
      // El Splitter corta en sus cambios de vigencia: cada segmento usa la versión vigente en él.
      type GroupVersion = { id: string; version: number; code: string; isActive: boolean; from: string; to: string | null; include: CriterionNode; exclude: CriterionNode | null };
      const groupIds = [...new Set([...byConcept.values()].map((f) => f.targetGroupId).filter((x): x is string => !!x))];
      const groupVersionsAll = new Map<string, GroupVersion[]>();
      if (groupIds.length) {
        const rows = await deps.prisma.payrollTargetGroupVersion.findMany({
          where: { groupId: { in: groupIds }, status: { in: ['ACTIVE', 'INACTIVE'] }, effectiveFrom: { lte: end }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: dayStart(ctx.period.start) } }] },
          include: { group: { select: { code: true, isActive: true } } }, orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }],
        });
        for (const r of rows) {
          const list = groupVersionsAll.get(r.groupId) ?? [];
          list.push({ id: r.id, version: r.version, code: r.group.code, isActive: r.group.isActive, from: r.effectiveFrom.toISOString().slice(0, 10), to: r.effectiveTo ? r.effectiveTo.toISOString().slice(0, 10) : null, include: r.include as unknown as CriterionNode, exclude: r.exclude as unknown as CriterionNode | null });
          groupVersionsAll.set(r.groupId, list);
        }
      }
      /** Versión vigente del grupo a la fecha (la de inicio más reciente si hubiera dos). */
      const groupAt = (gid: string, day: string) => groupVersionsAll.get(gid)?.find((v) => v.from <= day && (v.to === null || v.to >= day)) ?? null;
      let catalog: AttributeCatalog | null = null;
      const cache: MasterCache = {};
      const evalGroup = async (g: GroupVersion, contractId: string, values: Record<string, DataReading>, from: string, to: string) => {
        catalog ??= await loadAttributeCatalog(deps.prisma);
        const items = [...new Set([...criteriaItems(g.include), ...criteriaItems(g.exclude)])];
        const attrs = await resolveAttributes({ prisma: deps.prisma, reader: deps.reader as unknown as AttributeReader, catalog, cache }, { items, contractId, employeeId: ctx.employeeId, values: { ...ctx.employee, ...values }, on: to, from, to, asOf: ctx.asOf, payrollPeriodId: ctx.period.payrollPeriodId });
        return evaluateGroup(g.include, g.exclude, (i) => attrs.get(i), catalog.types);
      };

      // ACUM-01: acumuladores vigentes visibles desde la empresa y el régimen del proceso (comunes + locales).
      const scoped = await loadAccumulators(deps.prisma, ctx.period.end, { legalEntityId: ctx.process?.legalEntityId ?? null, laborRegimeId: ctx.process?.laborRegimeId ?? null });
      // Etapa POST: acumuladores disponibles (bases legales, legales, configurables y locales; no los de etapa FINAL).
      const accumulators = post
        ? computeAccumulators(scoped, { lines: state.lines, earningCodes: new Set(state.info.get('EARNING_CODES')!.split(',')), values: state.values, totals: null, stage: 'POST' })
        : null;
      const accDefs = post ? new Map(scoped.map((a) => [a.code, a])) : new Map<string, AccumulatorDef>();
      // ACUM-01: etapa PRE — acumuladores LOCALES de etapa PRE (conceptos explícitos calculados antes o en esta
      // etapa). Se resuelven por contrato al leerlos y ordenan las fórmulas: quien lee ACUM_X se calcula después
      // de los conceptos de X (un concepto incluido en el acumulador que lee es un ciclo y se bloquea).
      const preDefs = new Map(scoped.filter((a) => a.kind === 'LOCAL' && a.stage === 'PRE').map((a) => [a.code, a]));
      const preMembers = (code: string, seen = new Set<string>()): string[] => {
        const d = preDefs.get(code);
        if (!d || seen.has(code)) return [];
        seen.add(code);
        return d.members.filter((m) => m.include).flatMap((m) => (m.selector === 'CONCEPTO' ? [m.value] : m.selector === 'ACUMULADOR' ? preMembers(m.value, seen) : []));
      };
      const occurrences = JSON.parse(state.info.get('OCCURRENCES') ?? '[]') as Array<{ id: string; conceptCode: string; contractId: string; quantity: string | null; unitAmount: string | null; amount: string | null; date: string | null }>;

      // Etapa POST: resultado de la etapa PRE de un concepto en el contrato (cero legítimo si no fue
      // elegible; no disponible si quedó bloqueado o no verificable).
      const UNAVAILABLE = new Set(['BLOQUEADO', 'NO VERIFICABLE']);
      const priorEval = (code: string, contractId: string | null) => (prior ? evaluations.find((e) => (e.step ?? (e.stage === 'POST' ? POST_FORMULA_ALGORITHM : FORMULA_ALGORITHM)) !== selfCode && (post || e.stage === 'PRE') && e.conceptCode === code && e.contractId === contractId) : undefined);
      // Conceptos PRE no disponibles que alimentarían un acumulador (no se lee un acumulador incompleto).
      let flags: Map<string, { type: string; flags: Set<string> }> | null = null;
      const conceptFacts = async (codes: string[]) => {
        flags ??= new Map((await deps.prisma.payrollConcept.findMany({ where: { code: { in: codes } }, select: { code: true, type: true, isEmployerContribution: true, pensionTaxable: true, healthTaxable: true, afcTaxable: true, incomeTaxable: true } })).map((c) => {
          const earning = c.type === 'EARNING' && !c.isEmployerContribution;
          return [c.code, { type: c.isEmployerContribution ? 'APORTE' : earning ? 'HABER' : 'DESCUENTO', flags: new Set<string>([...(earning && c.pensionTaxable ? ['IMPONIBLE'] : []), ...(earning && c.healthTaxable ? ['SALUD'] : []), ...(earning && c.afcTaxable ? ['AFC'] : []), ...(earning && c.incomeTaxable ? ['TRIBUTABLE'] : [])]) }];
        }));
        return flags;
      };
      const accumulatorGap = async (accCode: string, contractId: string | null): Promise<string | null> => {
        const missingPre = evaluations.filter((e) => e.stage === 'PRE' && e.contractId === contractId && UNAVAILABLE.has(e.outcome)).map((e) => e.conceptCode);
        if (!missingPre.length) return null;
        const facts = await conceptFacts(missingPre);
        const feeds = (code: string, c: string, seen = new Set<string>()): boolean => {
          if (seen.has(code)) return false;
          seen.add(code);
          const d = accDefs.get(code);
          const fc = facts.get(c);
          if (!d || !fc) return false;
          if (d.kind === 'SISTEMA') return fc.type === 'HABER';
          const fx = { code: c, ...fc };
          if (d.members.some((m) => m.include && m.selector !== 'ACUMULADOR' && memberMatches(m, fx)) && !d.members.some((m) => !m.include && memberMatches(m, fx))) return true;
          return d.members.some((m) => m.include && m.selector === 'ACUMULADOR' && feeds(m.value, c, seen));
        };
        const hit = missingPre.find((c) => feeds(accCode, c));
        return hit ? `incluye ${hit}, que no pudo calcularse en la etapa PRE` : null;
      };
      // Conceptos con fórmula vigente en un paso posterior del plan (no legibles desde este paso). Sin plan
      // de secuencia en curso (evaluación aislada): la etapa POST es posterior a la PRE.
      // SEQ-001: el paso de cada concepto (CFG-* o el paso base de su etapa) se compara con el orden del plan.
      const planOrder = state.info.get('PLAN_ORDER')?.split(',') ?? null;
      // SEQ-002: los conceptos de un paso desactivado no se calculan: tampoco se leen (nunca un cero supuesto).
      const inactiveSteps = new Set((state.info.get('INACTIVE_STEPS') ?? '').split(',').filter(Boolean));
      const selfIndex = planOrder ? planOrder.indexOf(selfCode) : -1;
      let later: Map<string, string> | null = null;
      const laterSteps = async () => (later ??= new Map((await deps.prisma.payrollFormula.findMany({
        // Las versiones simuladas (no activas) también cuentan: su resultado tampoco existe antes de su paso.
        where: { OR: [{ status: { in: ['ACTIVE', 'INACTIVE'] }, effectiveFrom: { lte: end }, AND: [{ OR: [{ effectiveTo: null }, { effectiveTo: { gte: end } }] }] }, ...(simIds.length ? [{ id: { in: simIds } }] : [])], concept: { isActive: true } },
        select: { stage: true, sequenceStepCode: true, concept: { select: { code: true } } },
      })).map((x) => [x.concept.code, x.sequenceStepCode ?? (x.stage === 'POST' ? POST_FORMULA_ALGORITHM : FORMULA_ALGORITHM)] as const)
        .filter(([, s]) => inactiveSteps.has(s) || (planOrder && selfIndex >= 0 ? planOrder.indexOf(s) > selfIndex : !post && s === POST_FORMULA_ALGORITHM))));
      const laterStageCodes = async () => new Set((await laterSteps()).keys());
      const laterMessage = async (c: string) => { const s = (await laterSteps()).get(c); return inactiveSteps.has(s!) ? `${c} se calcula en el paso ${s}, que está desactivado en el plan` : s === POST_FORMULA_ALGORITHM ? `${c} se calcula en la etapa POST, después de esta fórmula` : `${c} se calcula en el paso ${s}, posterior a ${selfCode}`; };
      // Conceptos legales ya producidos por los algoritmos ejecutados antes de este paso.
      const executed = state.info.has('EXECUTED') ? new Set(state.info.get('EXECUTED')!.split(',')) : null;
      const legalAvailable = (c: string) => c === 'SUELDO_BASE' || (!!executed && !!CT_CONCEPT_PRODUCER[c] && executed.has(CT_CONCEPT_PRODUCER[c]));
      const wrapped = [...byConcept.values()].map((f) => {
        const reads = post ? [] : [...new Set([f.formulaExpression, f.condition ?? '', JSON.stringify(f.conditions ?? [])].join(' ').match(/\bACUM_[A-Z0-9_]+/g) ?? [])].map((t) => t.slice(ACCUMULATOR_PREFIX.length)).filter((c) => preDefs.has(c));
        return { concept: f.concept, dependsOn: [...new Set([...f.dependsOn, ...reads.flatMap((c) => preMembers(c))])], f };
      });
      const order = dependencyOrder(wrapped);
      const ordered = order.ordered.map((w) => w.f), cyclic = order.cyclic.map((w) => w.f);
      for (const f of cyclic) params.block(`Concepto ${f.concept.code} v${f.version}: dependencia circular entre conceptos (o con un acumulador que lo incluye); no se calcula`);
      const proportionalCodes = new Set([...byConcept.values()].filter((x) => isProrated(segmentationOf(x))).map((x) => x.concept.code));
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
        /** ACUM-01: valor de un acumulador local PRE en este contrato, o el motivo por el que aún no existe. */
        const preAccumulator = async (code: string, seen = new Set<string>()): Promise<{ value: Decimal | null; reason?: string; used: string[] }> => {
          const d = preDefs.get(code)!;
          if (seen.has(code)) return { value: null, reason: `dependencia circular entre acumuladores (${code})`, used: [] };
          seen.add(code);
          let total = new Dec(0);
          const used: string[] = [];
          for (const m of d.members.filter((x) => x.include)) {
            let part: Decimal;
            if (m.selector === 'ACUMULADOR') {
              if (!preDefs.has(m.value)) return { value: null, reason: `${m.value} no es un acumulador local de etapa PRE`, used };
              const r = await preAccumulator(m.value, seen);
              if (r.value === null) return r;
              part = r.value; used.push(`${m.value}=${r.value.toString()}`);
            } else if (m.selector === 'CONCEPTO') {
              const c = m.value;
              const configurable = [...byConcept.values()].some((x) => x.concept.code === c);
              if (configurable && !computed.has(c)) return { value: null, reason: `${c} todavía no se ha calculado en esta etapa`, used };
              if (configurable && computed.get(c) === null) return { value: null, reason: `${c} no pudo calcularse (bloqueado o no verificable)`, used };
              if (!configurable && (await laterStageCodes()).has(c)) return { value: null, reason: await laterMessage(c), used };
              if (!configurable && SYSTEM_CONCEPT_CODES.includes(c as (typeof SYSTEM_CONCEPT_CODES)[number]) && !legalAvailable(c)) return { value: null, reason: `${c} lo calcula el régimen después de la etapa PRE`, used };
              const pe = priorEval(c, contract.contractId);
              if (pe && UNAVAILABLE.has(pe.outcome)) return { value: null, reason: `${c} no pudo calcularse (${pe.reason ?? 'bloqueado o no verificable'})`, used };
              part = state.lines.filter((l) => l.conceptCode === c && !l.informative && (l.contractId === contract.contractId || l.contractId === null)).reduce((s, l) => s.plus(l.amount), new Dec(0));
              used.push(`${c}=${part.toString()}`);
            } else return { value: null, reason: `${m.selector}: un acumulador PRE se compone de conceptos explícitos`, used };
            total = total.plus(part.times(m.sign).times(new Dec(m.factor)));
          }
          return { value: d.rounding === 'PESO' ? peso(total) : total.toDecimalPlaces(2, Dec.ROUND_HALF_UP), used };
        };
        const window = { from: contract.from, to: contract.to };

        for (const f of ordered) {
          const c = f.concept;
          const mode = segmentationOf(f);
          const prorated = isProrated(mode);
          const label = `Concepto ${c.code} v${f.version}${multi ? ` [contrato ${contract.contractId}]` : ''}`;
          const ev: ConceptEvaluation = {
            conceptCode: c.code, conceptName: c.name, formulaId: f.id, version: f.version, simulated: isSim(f.id), outcome: 'ELEGIBLE', checks: [], formula: f.formulaExpression,
            variables: {}, calls: [], montoBase: null, raw: null, rounding: f.rounding, amount: null, reason: null, contractId: contract.contractId,
            costCenterId: ref(values, 'CTR.CENTRO_COSTO'), fundingSource: c.fundingSource, staffCategoryId: contract.staffCategoryId, segmentation: mode, stage, step: selfCode,
          };
          evaluations.push(ev);
          const finish = (outcome: ConceptEvaluation['outcome'], reason: string | null) => {
            ev.outcome = outcome; ev.reason = reason;
            if (outcome !== 'ELEGIBLE') { const v = outcome === 'NO ELEGIBLE' ? new Dec(0) : null; computed.set(c.code, v); theoretical.set(c.code, v); }
          };

          if (mode !== 'OCURRENCIA' && state.lines.some((l) => l.conceptCode === c.code && l.origin === 'VARIABLE_MOVEMENT' && l.contractId === contract.contractId)) {
            finish('NO ELEGIBLE', 'Existe una imputación aprobada del concepto en el período: prevalece la imputación');
            continue;
          }
          const mine = occurrences.filter((o) => o.conceptCode === c.code && o.contractId === contract.contractId);
          if (mode === 'OCURRENCIA' && !mine.length) { finish('NO ELEGIBLE', 'Concepto por ocurrencia sin novedades aprobadas en el período'); continue; }
          if (post && c.type === 'EARNING' && !c.isEmployerContribution && (c.pensionTaxable || c.incomeTaxable)) {
            finish('BLOQUEADO', 'Etapa POST: un haber imponible o tributable debe calcularse en la etapa PRE (antes de las bases legales)');
            params.block(`${label}: ${ev.reason}`);
            continue;
          }
          const versions = f.targetGroupId ? groupVersionsAll.get(f.targetGroupId) ?? [] : [];
          if (f.targetGroupId && (!versions.length || !versions[0].isActive)) {
            finish('BLOQUEADO', 'El grupo objetivo no tiene una versión vigente en el período o está desactivado');
            params.block(`${label}: ${ev.reason}`);
            continue;
          }
          // Versión informada: la vigente al cierre del contrato en el período (o la última vigente en él).
          const group = f.targetGroupId ? groupAt(f.targetGroupId, window.to) ?? versions[0] : null;
          if (group) ev.targetGroup = { code: group.code, version: group.version, versionId: group.id };
          const groupTrace: GroupVersion[] = [];
          const groupCheck = async (day: string, merged: Record<string, DataReading>, from: string, to: string): Promise<EligibilityCheck> => {
            const gv = groupAt(f.targetGroupId!, day);
            if (!gv) return { kind: 'COBERTURA', code: 'GRUPO', label: `Grupo objetivo ${group!.code}`, result: 'NO CUMPLE', detail: `Sin versión vigente del grupo al ${day}` };
            const g = await evalGroup(gv, contract.contractId, merged, from, to);
            if (gv.id !== group!.id && !groupTrace.includes(gv)) groupTrace.push(gv);
            return { kind: 'COBERTURA', code: 'GRUPO', label: `Grupo objetivo ${gv.code} v${gv.version}`, result: g.verdict, detail: g.explanation.join('; ') || g.verdict };
          };

          // Etapa 1a: cobertura y grupo objetivo sobre Clases de Datos. Splitter: los conceptos
          // proporcionales, condicionales y «una vez» con varios segmentos se evalúan en cada
          // segmento; los demás, con los antecedentes al cierre del período.
          const coverage = (f.coverage ?? {}) as Record<string, unknown>;
          const segs = (state.segments ?? []).filter((s) => s.contractId === contract.contractId && s.computableDays > 0 && s.values['CTR.SUELDO_BASE']);
          const bySegment = (prorated || mode === 'UNA_VEZ') && segs.length > 1;
          const segCoverage: Array<{ segment: (typeof segs)[number]; checks: EligibilityCheck[]; verdict: 'CUMPLE' | 'NO CUMPLE' | 'NO VERIFICABLE' }> = [];
          if (bySegment) {
            for (const s of segs) {
              const merged = { ...values, ...s.values };
              const checks = coverageChecks(merged, coverage, ctx.employeeId);
              if (group) checks.push(await groupCheck(s.from, merged, s.from, s.to));
              segCoverage.push({ segment: s, checks, verdict: verdictOf(checks).verdict });
            }
            const unverifiable = segCoverage.filter((x) => x.verdict === 'NO VERIFICABLE');
            const covered = segCoverage.filter((x) => x.verdict === 'CUMPLE');
            const tag = (x: (typeof segCoverage)[number], k: EligibilityCheck) => ({ ...k, detail: `[${x.segment.from} a ${x.segment.to}] ${k.detail}` });
            if (covered.length) ev.checks.push({ kind: 'COBERTURA', code: 'SEGMENTOS', label: 'Cobertura por segmento', result: 'CUMPLE', detail: `Aplica en ${covered.length} de ${segCoverage.length} segmentos: ${covered.map((x) => `${x.segment.from} a ${x.segment.to}`).join(', ')}` });
            if (unverifiable.length && (prorated || !covered.length)) ev.checks.push(...unverifiable.flatMap((x) => x.checks.filter((k) => k.result === 'NO VERIFICABLE').map((k) => tag(x, k))));
            else if (!covered.length) ev.checks.push(...segCoverage[0].checks.map((k) => ({ ...k, detail: `[todos los segmentos] ${k.detail}` })));
          } else {
            ev.checks.push(...coverageChecks(values, coverage, ctx.employeeId));
            if (group) ev.checks.push(await groupCheck(window.to, values, window.from, window.to));
          }

          // Variables y funciones disponibles para condiciones y fórmula.
          const variables: Record<string, FormulaValue | Decimal> = { ...temporal };
          const used: string[] = [];
          const trace: Array<{ code: string; id: string; version: number; scope?: string | null }> = [{ code: `FORMULA:${c.code}`, id: f.id, version: f.version, scope: 'PAYROLL_FORMULA' }];
          if (group) trace.push({ code: `GRUPO:${group.code}`, id: group.id, version: group.version, scope: 'TARGET_GROUP' });
          for (const gv of groupTrace) trace.push({ code: `GRUPO:${gv.code}`, id: gv.id, version: gv.version, scope: 'TARGET_GROUP' });
          const records: string[] = [];
          const conditions = [...(f.condition ? [{ code: 'CONDICION', label: 'Condición de la fórmula', expression: f.condition }] : []), ...(((f.conditions ?? []) as Array<{ code: string; label: string; expression: string }>))];
          const allExpr = [f.formulaExpression, ...conditions.map((x) => x.expression)];
          const names = [...new Set(allExpr.flatMap((e) => extractVariables(e)))];
          const missing: string[] = [];
          let unavailable: string | null = null;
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
            if (base === null) unavailable = 'Falta un parámetro legal requerido (ver bloqueos)';
            else { variables.MONTO_BASE = base; ev.montoBase = base.toString(); used.push(`MONTO_BASE=${base.toString()}`); }
          }
          for (const n of names) {
            if (n in temporal || n === 'MONTO_BASE' || (mode === 'OCURRENCIA' && n in OCCURRENCE_VARIABLES)) continue;
            const meta = ENGINE_FORMULA_VARIABLES[n];
            let v: Decimal | null | undefined;
            if (meta?.legalParameter) {
              v = await params.required(meta.legalParameter, ctx.period.end, `Concepto ${c.code} (variable ${n})`);
              if (!v) { unavailable = 'Falta un parámetro legal requerido (ver bloqueos)'; continue; }
            } else if (engine[n]) { v = engine[n].value; records.push(...engine[n].records); }
            else if (n.startsWith(LEGAL_PARAM_PREFIX)) {
              const code = n.slice(LEGAL_PARAM_PREFIX.length);
              v = await params.required(code, code === 'UTM' ? ctx.period.start : ctx.period.end, `Concepto ${c.code} (variable ${n})`);
              if (!v) { unavailable = 'Falta un parámetro legal requerido (ver bloqueos)'; continue; }
            } else if (n.startsWith(CONCEPT_PREFIX)) {
              // Resultado de un concepto ya calculado (líneas del contrato y del total del colaborador).
              // Nunca se lee un concepto que aún no se calcula (se bloquea, no se supone 0): uno de la misma
              // etapa sin dependencia declarada, uno de la etapa POST desde PRE o uno legal posterior a PRE.
              const code = n.slice(CONCEPT_PREFIX.length);
              const pending = [...byConcept.values()].some((x) => x.concept.code === code) && (!f.dependsOn.includes(code) || !computed.has(code))
                ? `${code} se calcula en esta misma etapa y todavía no se ha calculado: declárelo en «Depende de»`
                : (await laterStageCodes()).has(code) ? await laterMessage(code)
                : !post && SYSTEM_CONCEPT_CODES.includes(code as (typeof SYSTEM_CONCEPT_CODES)[number]) && !legalAvailable(code) ? `${code} lo calcula el régimen después de ${step ? selfCode : 'la etapa PRE'}`
                : null;
              const pe = priorEval(code, contract.contractId);
              const notComputed = (computed.has(code) && computed.get(code) === null) || (pe && UNAVAILABLE.has(pe.outcome)) ? `${code} no pudo calcularse (${pe?.reason ?? 'bloqueado o no verificable'})` : null;
              if (pending || notComputed) { unavailable = `${n}: ${pending ?? notComputed}`; continue; }
              v = state.lines.filter((l) => l.conceptCode === code && !l.informative && (l.contractId === contract.contractId || l.contractId === null)).reduce((s, l) => s.plus(l.amount), new Dec(0));
            } else if (n.startsWith(ACCUMULATOR_PREFIX)) {
              const code = n.slice(ACCUMULATOR_PREFIX.length);
              const a = accumulators?.values.get(code);
              if (!post) {
                // ACUM-01: en PRE solo los acumuladores locales de etapa PRE (nunca un valor supuesto).
                if (!preDefs.has(code)) { unavailable = `${n}: en la etapa PRE solo se leen acumuladores locales de etapa PRE de la empresa del proceso`; continue; }
                const r = await preAccumulator(code);
                if (r.value === null) { unavailable = `${n} no disponible: ${r.reason}`; continue; }
                v = r.value;
                const d = preDefs.get(code)!;
                trace.push({ code: `ACUM:${code}`, id: d.versionId, version: d.version, scope: 'PAYROLL_ACCUMULATOR' });
                for (const u of r.used) { const [k, val] = u.split('='); used.push(`${n}[${k}]=${val}`); }
                variables[n] = v; used.push(`${n}=${v.toString()}`);
                continue;
              }
              if (!a) { missing.push(n); continue; }
              if (a.value === null) { unavailable = `${n} no disponible en la etapa POST (${String(a.detail.reason ?? 'sin valor')})`; continue; }
              const gap = await accumulatorGap(code, contract.contractId);
              if (gap) { unavailable = `${n}: el acumulador ${gap}`; continue; }
              v = a.value;
              const d = accDefs.get(code);
              if (d) trace.push({ code: `ACUM:${code}`, id: d.versionId, version: d.version, scope: 'PAYROLL_ACCUMULATOR' });
            } else if (paramValue.has(n)) { const p = paramValue.get(n)!; v = new Dec(p.value.toString()); trace.push({ code: `PARAM:${n}`, id: p.id, version: 1, scope: 'PAYROLL_PARAMETER' }); }
            else if (f.dependsOn.includes(n) || (n.endsWith(THEORETICAL_SUFFIX) && f.dependsOn.includes(n.slice(0, -THEORETICAL_SUFFIX.length)))) {
              const dep = f.dependsOn.includes(n) ? n : n.slice(0, -THEORETICAL_SUFFIX.length);
              const source = dep === n ? computed : theoretical;
              if (!source.has(dep) && (await laterStageCodes()).has(dep)) { unavailable = `${n}: ${await laterMessage(dep)}`; continue; }
              if (!source.has(dep)) {
                // Dependencia calculada en la etapa anterior (POST depende de un concepto PRE): cero legítimo
                // si no fue elegible; no disponible si quedó bloqueada; el teórico, el registrado en PRE.
                const pe = priorEval(dep, contract.contractId);
                const prev = state.lines.filter((l) => l.conceptCode === dep && l.contractId === contract.contractId);
                if (pe && UNAVAILABLE.has(pe.outcome)) v = null;
                else if (pe && pe.outcome === 'NO ELEGIBLE') v = new Dec(0);
                else if (pe && dep !== n) v = pe.theoretical != null ? new Dec(pe.theoretical) : prev.reduce((s, l) => s.plus(l.amount), new Dec(0));
                else if (prior && (pe || prev.length)) v = prev.reduce((s, l) => s.plus(l.amount), new Dec(0));
                else { missing.push(n); continue; }
              } else v = source.get(dep);
              if (v === null) { finish('NO VERIFICABLE', `Depende de ${dep}, que no pudo calcularse`); break; }
            }
            if (v === undefined) { missing.push(n); continue; }
            variables[n] = v!;
            used.push(`${n}=${v!.toString()}`);
          }
          if (ev.outcome !== 'ELEGIBLE') { params.block(`${label}: ${ev.reason}`); continue; }
          if (missing.length) { finish('BLOQUEADO', `Variables no disponibles en el motor (${missing.join(', ')}); no se suponen valores`); params.block(`${label}: ${ev.reason}`); continue; }
          if (unavailable) { finish('BLOQUEADO', unavailable); if (!unavailable.startsWith('Falta un parámetro')) params.block(`${label}: ${unavailable}`); continue; }
          if (prorated) {
            const dbl = doubleProportionality(names, proportionalCodes);
            if (dbl.length) { finish('BLOQUEADO', `Doble proporcionalidad: ${dbl.join('; ')}`); params.block(`${label}: ${ev.reason}`); continue; }
          }
          ev.variables = Object.fromEntries(used.map((u) => u.split('=') as [string, string]));

          // Etapa 1b: condiciones de aplicación (consultas especializadas sobre Clases de Datos).
          const functions = bindDataFunctions(await snap(), ev.calls, { contractId: contract.contractId });
          const cond = conditionChecks(conditions, { variables: variables as Record<string, number | string>, tables, snapshot: await snap(), contractId: contract.contractId });
          ev.checks.push(...cond.checks);
          if (cond.definitionError) { finish('BLOQUEADO', cond.definitionError); params.block(`${label}: ${cond.definitionError}`); continue; }
          const v = verdictOf(ev.checks);
          if (v.verdict === 'NO CUMPLE') { finish('NO ELEGIBLE', v.reason); continue; }
          if (v.verdict === 'NO VERIFICABLE') {
            finish('NO VERIFICABLE', v.reason);
            params.block(`${label}: elegibilidad no verificable — ${ev.checks.filter((x) => x.result === 'NO VERIFICABLE').map((x) => x.detail).join('; ')}`);
            continue;
          }

          // Etapa 2: cálculo (precisión decimal).
          let amount: Decimal, theory: Decimal;
          let shares: Array<{ segmentId: string; weight: Decimal }> | undefined;
          const occurrenceLines: Array<{ amount: Decimal; o: (typeof mine)[number]; raw: Decimal }> = [];
          try {
            if (mode === 'OCURRENCIA') {
              // Una evaluación por novedad aprobada (cantidad, valor unitario y monto informados).
              let sum = new Dec(0);
              for (const o of mine) {
                const vars = { ...variables, CANTIDAD: new Dec(o.quantity ?? 0), VALOR_UNITARIO: new Dec(o.unitAmount ?? 0), MONTO_IMPUTADO: new Dec(o.amount ?? 0) };
                const raw = evaluateFormulaDecimal(f.formulaExpression, { variables: vars, tables, functions });
                const a = roundAmount(raw, f.rounding);
                occurrenceLines.push({ amount: a, o, raw });
                sum = sum.plus(a);
              }
              theory = sum;
              amount = sum;
              ev.raw = sum.toString();
              ev.theoretical = sum.toString();
              ev.proportionality = `${mine.length} novedad(es)`;
            } else {
              const raw = evaluateFormulaDecimal(f.formulaExpression, { variables, tables, functions });
              theory = roundAmount(raw, f.rounding);
              ev.theoretical = theory.toString();
              if (prorated) {
                // Única proporcionalidad: teórico × días trabajados / 30 (mes comercial), luego redondeo.
                const days = engine.DIAS_TRABAJADOS.value;
                let total = raw.times(days).dividedBy(COMMERCIAL_MONTH_DAYS);
                ev.proportionality = `${raw.toString()} × ${days.toString()} / ${COMMERCIAL_MONTH_DAYS}`;
                if (bySegment) {
                  // Splitter: teórico de cada grupo de segmentos elegibles × sus días / 30; un solo redondeo
                  // del total. Proporcional por segmento usa el sueldo, la jornada y el monto base de cada
                  // segmento; condicional por vigencia, los del cierre.
                  const groups: Array<{ vars: Record<string, FormulaValue | Decimal>; key: string; days: number; segments: Array<{ id: string; days: number }> }> = [];
                  for (const { segment: sg } of segCoverage.filter((x) => x.verdict === 'CUMPLE')) {
                    const vars = { ...variables };
                    if (mode === 'PROPORCIONAL_SEGMENTO') {
                      if ('SUELDO_BASE' in vars) vars.SUELDO_BASE = num(sg.values, 'CTR.SUELDO_BASE')!;
                      if ('MONTO_BASE' in vars && adj?.mode === 'PERCENT_SUELDO') vars.MONTO_BASE = num(sg.values, 'CTR.SUELDO_BASE')!.times(adj.amount).dividedBy(100);
                      if ('HORAS_SEMANALES' in vars) vars.HORAS_SEMANALES = num(sg.values, 'CTR.JORNADA_SEMANAL') ?? new Dec(0);
                    }
                    const key = JSON.stringify([String(vars.SUELDO_BASE ?? ''), String(vars.HORAS_SEMANALES ?? ''), String(vars.MONTO_BASE ?? '')]);
                    const last = groups.at(-1);
                    if (last && last.key === key) { last.days += sg.computableDays; last.segments.push({ id: sg.id, days: sg.computableDays }); }
                    else groups.push({ vars, key, days: sg.computableDays, segments: [{ id: sg.id, days: sg.computableDays }] });
                    for (const r of ['CTR.SUELDO_BASE', 'CTR.JORNADA_SEMANAL']) if (sg.values[r]) records.push(sg.values[r].recordId);
                  }
                  total = new Dec(0);
                  const parts: string[] = [];
                  shares = [];
                  for (const g of groups) {
                    const rg = evaluateFormulaDecimal(f.formulaExpression, { variables: g.vars, tables, functions });
                    total = total.plus(rg.times(g.days).dividedBy(COMMERCIAL_MONTH_DAYS));
                    parts.push(`${rg.toString()} × ${g.days} / ${COMMERCIAL_MONTH_DAYS}`);
                    shares.push(...g.segments.map((x) => ({ segmentId: x.id, weight: rg.times(x.days) })));
                  }
                  ev.proportionality = `por segmento: ${parts.join(' + ')}`;
                }
                ev.raw = total.toString();
                records.push(...engine.DIAS_TRABAJADOS.records);
                amount = roundAmount(total, f.rounding);
              } else {
                ev.raw = raw.toString();
                amount = theory;
              }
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
          const used_ = [...trace, ...params.takeUsed()];
          const base = {
            conceptCode: c.code, conceptId: c.id, contractId: contract.contractId, origin: 'SYSTEM_CALCULATION' as const,
            dataItemCode: c.dataClassCode ?? (records.length ? 'CTR.SUELDO_BASE' : null), dataRecordIds: [...new Set([...records, ...callRecords])],
            parameters: used_,
            ...(c.isEmployerContribution ? { employerCost: true } : {}),
            ...(c.type === 'EARNING' && !c.isEmployerContribution ? {
              ...((c as { weeklyRestBase?: boolean }).weeklyRestBase ? { weeklyRestBase: true } : {}),
              ...((c as { lreProposedCode?: number | null }).lreProposedCode === 2102 ? { overtimeLike: true } : {}),
              taxable: c.incomeTaxable, pensionable: c.pensionTaxable, healthTaxable: c.healthTaxable,
              unemploymentTaxable: c.afcTaxable, incomeTaxable: c.incomeTaxable,
            } : {}),
          };
          const text = `Concepto configurable v${f.version}${stage === 'POST' ? ' (POST)' : ''}: ${f.formulaExpression}${used.length ? ` con ${used.join(', ')}` : ''}`;
          if (mode === 'OCURRENCIA') {
            for (const x of occurrenceLines) {
              if (x.amount.isZero()) continue;
              state.lines.push({ ...base, amount: x.amount, origin: 'VARIABLE_MOVEMENT', sourceRecordId: x.o.id, dataRecordIds: [...base.dataRecordIds, x.o.id], quantity: x.o.quantity ? new Dec(x.o.quantity) : null, rate: x.o.unitAmount ? new Dec(x.o.unitAmount) : null, formula: `${text} · novedad ${x.o.id}`.slice(0, 300) });
              if (x.o.date) state.info.set(`INPUT_DATE:${x.o.id}`, x.o.date);
            }
            continue;
          }
          state.lines.push({
            ...base, amount,
            formula: `${text}${prorated ? (shares?.length ? ` · ${ev.proportionality}` : ` · teórico ${theory.toString()} × días trabajados / 30`) : mode === 'UNA_VEZ' ? ' · una vez por período' : ''}`.slice(0, 300),
            ...(shares?.length ? { segmentShares: shares } : {}),
          });
        }
      }
      // Novedades por ocurrencia: al segmento de su fecha (distribución contable).
      for (const l of state.lines.filter((x) => x.origin === 'VARIABLE_MOVEMENT' && x.sourceRecordId && !x.segmentShares && x.contractId)) {
        const d = state.info.get(`INPUT_DATE:${l.sourceRecordId}`);
        const mineSegs = (state.segments ?? []).filter((s) => s.contractId === l.contractId);
        if (!d || !mineSegs.length) continue;
        const seg = mineSegs.find((s) => s.from <= d && s.to >= d) ?? (d < mineSegs[0].from ? mineSegs[0] : mineSegs.at(-1)!);
        l.segmentShares = [{ segmentId: seg.id, weight: new Dec(1) }];
      }
      state.info.set('EARNING_CODES', [...codes].join(','));
      state.info.set('ELIGIBILITY', JSON.stringify(evaluations));
    },
  };
}
