/**
 * Ruta del Código del Trabajo (C1). Algoritmos registrados mientras CT-01..CT-10 se
 * implementan en C2:
 *  - CORE-ANTECEDENTES: antecedentes del colaborador desde Clases de Datos (sueldo base
 *    por contrato consolidado, imputaciones aprobadas HAB/DES, previsión y salud).
 *  - CT-TRANSITORIO: calculador vigente SIN cambios de fórmulas (gratificación según D8,
 *    AFP, salud, AFC, impuesto único); declarado transitorio en la traza.
 *  - CORE-TOTALES: totales y líquido en Decimal, incluidos los descuentos variables.
 */
import type { PrismaService } from '../prisma/prisma.service.js';
import type { DataClassReader } from '../payroll-data/data-class-reader.service.js';
import type { PayrollCalculatorService } from '../payroll/chile/payroll-calculator.service.js';
import { Dec, num, ref, text, type OutLine } from '../payroll-run/calculation-types.js';
import type { PayrollAlgorithm } from './algorithm.js';

/** Error de datos de un colaborador (no técnico): queda como INCONSISTENTE en la ejecución. */
export class CalculationDataError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const EARNING_FLAGS = { taxable: true, pensionable: true, healthTaxable: true, unemploymentTaxable: true, incomeTaxable: true };

export function ctRoute(deps: { prisma: PrismaService; reader: DataClassReader; calculator: PayrollCalculatorService }): PayrollAlgorithm[] {
  const antecedentes: PayrollAlgorithm = {
    code: 'CORE-ANTECEDENTES', version: 1, regimes: ['CODIGO_TRABAJO'], dependsOn: [],
    description: 'Antecedentes desde Clases de Datos: contratos consolidados, imputaciones aprobadas, previsión y salud',
    async run({ ctx, state }) {
      const contracts = [...ctx.contracts].sort((a, b) => (a.from === b.from ? (a.contractId < b.contractId ? -1 : 1) : a.from < b.from ? -1 : 1));
      const primary = contracts[0];
      let base = new Dec(0), taxable = new Dec(0), nonTaxable = new Dec(0), other = new Dec(0);
      for (const c of contracts) {
        const salary = num(c.values, 'CTR.SUELDO_BASE');
        if (!salary) throw new CalculationDataError('CONTRACT_DATA', `El contrato ${c.contractId} no tiene sueldo base vigente en las Clases de Datos`);
        base = base.plus(salary);
        state.lines.push({ conceptCode: 'SUELDO_BASE', amount: salary, contractId: c.contractId, origin: 'CONTRACT', ...EARNING_FLAGS });
        state.contracts.push({
          contractId: c.contractId, isPrimary: c === primary, staffCategoryId: ref(c.values, 'CTR.ESTAMENTO'), costCenterId: ref(c.values, 'CTR.CENTRO_COSTO'),
          departmentId: ref(c.values, 'CTR.AREA'), positionId: ref(c.values, 'CTR.POSICION'), contractTypeId: ref(c.values, 'CTR.CALIDAD'),
          baseSalary: salary, weeklyHours: num(c.values, 'CTR.JORNADA_SEMANAL'), from: c.from, to: c.to,
        });
        for (const input of await deps.reader.payrollInputs({ contractId: c.contractId, payrollPeriodId: ctx.period.payrollPeriodId, kind: 'HAB' })) {
          if (input.amount === null) throw new CalculationDataError('INPUT_NOT_VALUED', `La imputación ${input.id} (${input.concept.code}) está aprobada sin monto valorizado`);
          const flags = [input.concept.pensionTaxable, input.concept.healthTaxable, input.concept.afcTaxable, input.concept.incomeTaxable];
          const all = flags.every(Boolean);
          if (!all && flags.some(Boolean)) throw new CalculationDataError('INPUT_MIXED', `El concepto ${input.concept.code} tiene imponibilidad mixta; requiere regla previsional explícita (C2)`);
          const amount = new Dec(input.amount.toString());
          if (all) taxable = taxable.plus(amount); else nonTaxable = nonTaxable.plus(amount);
          state.lines.push({
            conceptCode: input.concept.code, conceptId: input.concept.id, amount, contractId: c.contractId, origin: 'VARIABLE_MOVEMENT', sourceRecordId: input.id,
            taxable: all, pensionable: input.concept.pensionTaxable, healthTaxable: input.concept.healthTaxable, unemploymentTaxable: input.concept.afcTaxable, incomeTaxable: input.concept.incomeTaxable,
          });
        }
        for (const input of await deps.reader.payrollInputs({ contractId: c.contractId, payrollPeriodId: ctx.period.payrollPeriodId, kind: 'DES' })) {
          if (input.amount === null) throw new CalculationDataError('INPUT_NOT_VALUED', `La imputación ${input.id} (${input.concept.code}) está aprobada sin monto valorizado`);
          const amount = new Dec(input.amount.toString());
          other = other.plus(amount);
          state.lines.push({ conceptCode: input.concept.code, conceptId: input.concept.id, amount, contractId: c.contractId, origin: 'VARIABLE_MOVEMENT', sourceRecordId: input.id });
        }
      }
      if (!ref(ctx.employee, 'PRE.AFP')) throw new CalculationDataError('AFP_MISSING', 'Sin afiliación AFP vigente en las Clases de Datos al cierre del período');
      if (!ref(ctx.employee, 'SAL.INSTITUCION')) throw new CalculationDataError('HEALTH_MISSING', 'Sin afiliación de salud vigente en las Clases de Datos al cierre del período');
      state.values.set('BASE_CONTRATOS', base);
      state.values.set('HABERES_IMPONIBLES', taxable);
      state.values.set('HABERES_NO_IMPONIBLES', nonTaxable);
      state.values.set('DESCUENTOS_VARIABLES', other);
    },
  };

  const transitorio: PayrollAlgorithm = {
    code: 'CT-TRANSITORIO', version: 1, regimes: ['CODIGO_TRABAJO'], dependsOn: ['CORE-ANTECEDENTES'], transitional: true,
    description: 'Calculador vigente sin cambios de fórmulas (gratificación D8, AFP, salud, AFC, impuesto único). Reemplazo: CT-01..CT-10 en C2',
    async run({ ctx, state, params }) {
      const primary = state.contracts.find((c) => c.isPrimary)!;
      const primaryValues = ctx.contracts.find((c) => c.contractId === primary.contractId)!.values;
      const contractType = primary.contractTypeId ? await deps.prisma.contractType.findUnique({ where: { id: primary.contractTypeId }, select: { code: true } }) : null;
      const healthId = ref(ctx.employee, 'SAL.INSTITUCION')!;
      const health = await deps.prisma.healthInstitution.findUnique({ where: { id: healthId }, select: { type: true } });
      const { start, end } = ctx.period;
      const [uf, utm, minWage, cap, afpMandatory, commission, table] = await Promise.all([
        params.number('UF', end), params.number('UTM', start), params.number('IMM_GENERAL', end), params.number('TOPE_IMPONIBLE_AFP_SALUD_UF', end),
        params.number('AFP_COTIZACION_OBLIGATORIA_PCT', end), params.number('AFP_COMISION_PCT', end, ref(ctx.employee, 'PRE.AFP')), params.taxTable(start),
      ]);
      const planUf = num(ctx.employee, 'SAL.PLAN_UF');
      const gratification = text(primaryValues, 'CTR.GRATIF_MODALIDAD');
      // Frontera con el calculador vigente (number); fuera de él todo es Decimal.
      const calc = deps.calculator.calculate({
        baseSalary: state.values.get('BASE_CONTRATOS')!.toNumber(),
        otherTaxableEarnings: state.values.get('HABERES_IMPONIBLES')!.toNumber(),
        nonTaxableEarnings: state.values.get('HABERES_NO_IMPONIBLES')!.toNumber(),
        contractType: contractType?.code ?? '',
        afpWorkerRatePct: afpMandatory.plus(commission).toNumber(),
        applyGratification: gratification === 'ART_50',
        isFonasa: health?.type === 'FONASA',
        isapreMonthlyPlanClp: planUf ? planUf.times(uf).toNumber() : null,
        indicators: { ufValue: uf.toNumber(), utmValue: utm.toNumber(), minWage: minWage.toNumber(), afpHealthCapUf: cap.toNumber() },
        taxBrackets: table.brackets.map((b) => ({ fromUtm: Number(b.fromUtm), toUtm: b.toUtm === null ? null : Number(b.toUtm), factor: Number(b.factor), deductionUtm: Number(b.deductionUtm) })),
      });
      const sys = (conceptCode: string, amount: number, earning = false): OutLine => ({ conceptCode, amount: new Dec(amount), contractId: null, origin: 'SYSTEM_CALCULATION', ...(earning ? EARNING_FLAGS : {}) });
      if (calc.gratificacionLegal > 0) state.lines.push(sys('GRATIFICACION', calc.gratificacionLegal, true));
      state.lines.push(sys('AFP', calc.afpDeduction), sys('SALUD', calc.healthDeduction));
      if (contractType?.code === 'INDEFINIDO') state.lines.push(sys('AFC', calc.afcDeduction));
      state.lines.push(sys('IMPUESTO_UNICO', calc.incomeTax));
      for (const [k, v] of Object.entries({
        TOTAL_HABERES: calc.totalEarnings, HABERES_TRIBUTABLES: calc.taxableEarnings, DESCUENTOS_LEGALES: calc.totalDeductions,
        BASE_TRIBUTABLE: calc.taxableIncomeAfterSocialSecurity, BASE_IMPONIBLE_TOPADA: calc.taxableBaseCapped, LIQUIDO_LEGAL: calc.netPay,
      })) state.values.set(k, new Dec(v));
      state.notes.push(gratification === 'ART_50' ? 'Gratificación art. 50 aplicada' : `Gratificación no aplicada: modalidad ${gratification ?? 'no configurada'} (D8)`);
      state.notes.push('Sueldo vigente al último día del contrato en el período; prorrateo en C2');
    },
  };

  const totales: PayrollAlgorithm = {
    code: 'CORE-TOTALES', version: 1, regimes: ['CODIGO_TRABAJO'], dependsOn: ['CT-TRANSITORIO'],
    description: 'Totales y líquido de la liquidación (Decimal), incluidos descuentos variables',
    async run({ state }) {
      const v = (k: string) => state.values.get(k) ?? new Dec(0);
      const other = v('DESCUENTOS_VARIABLES');
      state.totals = {
        totalEarnings: v('TOTAL_HABERES'), taxableEarnings: v('HABERES_TRIBUTABLES'), nonTaxableEarnings: v('HABERES_NO_IMPONIBLES'),
        totalDeductions: v('DESCUENTOS_LEGALES').plus(other), totalLegalDeductions: v('DESCUENTOS_LEGALES'), totalOtherDeductions: other,
        totalTaxable: v('BASE_TRIBUTABLE'), totalPensionable: v('BASE_IMPONIBLE_TOPADA'), totalHealthBase: v('BASE_IMPONIBLE_TOPADA'),
        netAmount: v('LIQUIDO_LEGAL').minus(other),
      };
    },
  };

  return [antecedentes, transitorio, totales];
}
