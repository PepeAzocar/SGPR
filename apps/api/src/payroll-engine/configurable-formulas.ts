/**
 * Fórmulas configurables del operador (Utilidades → Def. Proc. Cálculo) dentro del MISMO
 * motor: el algoritmo CORE-FORMULAS evalúa, tras el sueldo devengado (CT-01) y antes de
 * la gratificación y las cotizaciones (CT-02 en adelante), las fórmulas ACTIVAS de
 * conceptos configurables. Los conceptos legales (del sistema) los calculan solo los
 * algoritmos CT: una fórmula sobre ellos no se aplica ni se puede activar.
 *
 * Variables: solo las que el motor provee en esta etapa (ENGINE_FORMULA_VARIABLES), los
 * parámetros configurables (PayrollParameter) y las tablas (PayrollTable) vigentes al
 * cierre del período. Una variable no disponible bloquea el definitivo con su motivo:
 * nunca se suponen valores.
 */
import type { PrismaService } from '../prisma/prisma.service.js';
import { Dec, num, type Decimal } from '../payroll-run/calculation-types.js';
import { SYSTEM_CONCEPT_CODES } from '../payroll-run/system-concepts.js';
import { evaluateFormula, extractVariables, FormulaError, type TableRow } from '../payroll-formulas/formula-engine.js';
import type { PayrollAlgorithm } from './algorithm.js';
import { COMMERCIAL_MONTH_DAYS, peso } from './ct-rules.js';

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

const dayStart = (d: string) => new Date(`${d}T00:00:00.000Z`);

export function formulaAlgorithm(deps: { prisma: PrismaService }): PayrollAlgorithm {
  return {
    code: FORMULA_ALGORITHM, version: 1, regimes: ['CODIGO_TRABAJO'], dependsOn: ['CT-01'], kind: 'CONFIGURABLE',
    description: 'Fórmulas configurables ACTIVAS de conceptos no legales (Def. Proc. Cálculo), con variables del motor, parámetros y tablas configurables',
    async run({ ctx, state, params }) {
      const end = dayStart(ctx.period.end);
      const formulas = await deps.prisma.payrollFormula.findMany({
        where: {
          status: 'ACTIVE', effectiveFrom: { lte: end }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: end } }],
          AND: [{ OR: [{ laborRegimeId: null }, { laborRegimeId: ctx.process.laborRegimeId }] }, { OR: [{ legalEntityId: null }, { legalEntityId: ctx.process.legalEntityId }] }],
          concept: { isActive: true, calculationMode: 'FORMULA' },
        },
        include: { concept: true },
        orderBy: [{ priority: 'asc' }, { version: 'desc' }],
      });
      const configurable = formulas.filter((f) => !isLegalConcept(f.concept));
      for (const f of formulas.filter((x) => isLegalConcept(x.concept))) {
        state.notes.push(`Fórmula ${f.concept.code} v${f.version} no aplicada: ${f.concept.code} es un concepto legal calculado por los algoritmos del régimen`);
      }
      if (!configurable.length) return;

      // Una fórmula por concepto: la de alcance más específico (empleador > régimen > general).
      const spec = (f: (typeof configurable)[number]) => (f.legalEntityId ? 2 : 0) + (f.laborRegimeId ? 1 : 0);
      const byConcept = new Map<string, (typeof configurable)[number]>();
      for (const f of configurable) {
        const prev = byConcept.get(f.conceptId);
        if (!prev || spec(f) > spec(prev)) byConcept.set(f.conceptId, f);
      }

      const primary = state.contracts.find((c) => c.isPrimary)!;
      const primaryValues = ctx.contracts.find((c) => c.contractId === primary.contractId)!.values;
      const baseLines = state.lines.filter((l) => l.conceptCode === 'SUELDO_BASE');
      const engine: Record<string, { value: Decimal; records: string[] }> = {
        SUELDO_BASE: { value: num(primaryValues, 'CTR.SUELDO_BASE') ?? new Dec(0), records: primaryValues['CTR.SUELDO_BASE'] ? [primaryValues['CTR.SUELDO_BASE']!.recordId] : [] },
        SUELDO_DEVENGADO: { value: baseLines.reduce((s, l) => s.plus(l.amount), new Dec(0)), records: baseLines.flatMap((l) => l.dataRecordIds ?? []) },
        DIAS_MES: { value: new Dec(COMMERCIAL_MONTH_DAYS), records: [] },
        DIAS_TRABAJADOS: { value: state.values.get('DIAS_TRABAJADOS') ?? new Dec(0), records: baseLines.flatMap((l) => l.dataRecordIds ?? []) },
        HORAS_SEMANALES: { value: num(primaryValues, 'CTR.JORNADA_SEMANAL') ?? new Dec(0), records: primaryValues['CTR.JORNADA_SEMANAL'] ? [primaryValues['CTR.JORNADA_SEMANAL']!.recordId] : [] },
      };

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

      const codes = new Set(state.info.get('EARNING_CODES')!.split(','));
      for (const f of byConcept.values()) {
        const c = f.concept;
        if (state.lines.some((l) => l.conceptCode === c.code && l.origin === 'VARIABLE_MOVEMENT')) {
          state.notes.push(`Fórmula ${c.code} v${f.version} no aplicada: existe una imputación aprobada del concepto en el período (prevalece la imputación)`);
          continue;
        }
        const names = [...new Set([...extractVariables(f.formulaExpression), ...(f.condition ? extractVariables(f.condition) : [])])];
        const variables: Record<string, number> = {};
        const used: string[] = [];
        const records: string[] = [];
        const trace: Array<{ code: string; id: string; version: number; scope?: string | null }> = [{ code: `FORMULA:${c.code}`, id: f.id, version: f.version, scope: 'PAYROLL_FORMULA' }];
        const missing: string[] = [];
        for (const n of names) {
          let v: Decimal | null = null;
          const meta = ENGINE_FORMULA_VARIABLES[n];
          if (meta?.legalParameter) {
            v = await params.required(meta.legalParameter, ctx.period.end, `Fórmula ${c.code} v${f.version} (variable ${n})`);
            if (!v) continue; // bloqueado con su motivo por params.required
          } else if (engine[n]) {
            v = engine[n].value;
            records.push(...engine[n].records);
          } else if (paramValue.has(n)) {
            const p = paramValue.get(n)!;
            v = new Dec(p.value.toString());
            trace.push({ code: `PARAM:${n}`, id: p.id, version: 1, scope: 'PAYROLL_PARAMETER' });
          }
          if (v === null) { missing.push(n); continue; }
          variables[n] = v.toNumber();
          used.push(`${n}=${v.toString()}`);
        }
        if (missing.length) {
          params.block(`Fórmula ${c.code} v${f.version}: variables no disponibles en el motor (${missing.join(', ')}); no se suponen valores`);
          continue;
        }
        if (names.some((n) => ENGINE_FORMULA_VARIABLES[n]?.legalParameter && variables[n] === undefined)) continue;
        let amount: Decimal;
        try {
          if (f.condition && evaluateFormula(f.condition, { variables, tables }) === 0) {
            state.notes.push(`Fórmula ${c.code} v${f.version}: condición no cumplida (${f.condition})`);
            continue;
          }
          amount = peso(new Dec(evaluateFormula(f.formulaExpression, { variables, tables })));
        } catch (err) {
          if (err instanceof FormulaError) { params.block(`Fórmula ${c.code} v${f.version}: ${err.message}`); continue; }
          throw err;
        }
        if (amount.isNegative()) { params.block(`Fórmula ${c.code} v${f.version}: resultado negativo (${amount.toFixed(0)})`); continue; }
        if (amount.isZero()) continue;
        for (const t of names.filter((n) => tables[n])) trace.push({ code: `TABLE:${t}`, id: t, version: 1, scope: 'PAYROLL_TABLE' });
        if (c.type === 'EARNING') codes.add(c.code);
        state.lines.push({
          conceptCode: c.code, conceptId: c.id, amount, contractId: primary.contractId, origin: 'SYSTEM_CALCULATION',
          dataItemCode: records.length ? 'CTR.SUELDO_BASE' : null, dataRecordIds: [...new Set(records)],
          formula: `Fórmula configurable v${f.version}: ${f.formulaExpression}${used.length ? ` con ${used.join(', ')}` : ''}`.slice(0, 300),
          parameters: [...trace, ...params.takeUsed()],
          ...(c.type === 'EARNING' ? {
            taxable: c.incomeTaxable, pensionable: c.pensionTaxable, healthTaxable: c.healthTaxable,
            unemploymentTaxable: c.afcTaxable, incomeTaxable: c.incomeTaxable,
          } : {}),
        });
      }
      state.info.set('EARNING_CODES', [...codes].join(','));
    },
  };
}
