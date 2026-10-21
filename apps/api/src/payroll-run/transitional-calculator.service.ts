import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { PayrollCalculatorService } from '../payroll/chile/payroll-calculator.service.js';
import { LegalParameterResolutionError, LegalParameterResolverService } from '../legal-parameters/legal-parameter-resolver.service.js';
import { DataClassReader } from '../payroll-data/data-class-reader.service.js';
import { isCalculableWithCodigoTrabajo, NOT_CALCULATED_REGIME } from '../payroll/regime-resolver.js';
import type { PayrollEngineRegime } from '../generated/prisma/enums.js';
import { Dec, num, ref, text, type CalcContext, type ContractSnapshot, type Decimal, type EmployeeCalculator, type OutLine, type Outcome } from './calculation-types.js';

const dateOf = (day: string) => new Date(`${day}T00:00:00.000Z`);

/** Error de datos de un colaborador (no técnico): queda como INCONSISTENTE en la ejecución. */
export class CalculationDataError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

/**
 * Cálculo transitorio del Código del Trabajo: ejecuta el calculador vigente SIN
 * cambiar sus fórmulas (las reemplazan CT-01..CT-10 en C2), pero con antecedentes
 * leídos EXCLUSIVAMENTE desde Clases de Datos (DataClassReader) y parámetros desde
 * LegalParameter. Catálogos (tipos de contrato, instituciones) se consultan por su
 * referencia. D8: la gratificación solo se aplica con modalidad art. 50 pactada.
 */
@Injectable()
export class TransitionalCalculatorService implements EmployeeCalculator {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: DataClassReader,
    private readonly legal: LegalParameterResolverService,
    private readonly calculator: PayrollCalculatorService,
  ) {}

  /** Indicadores del período (criterio transitorio de B2: UF y tope al cierre, UTM e IUSC del mes). */
  async indicators(start: string, end: string) {
    const [uf, utm, minWage, cap, table, afpMandatory] = await Promise.all([
      this.legal.resolveNumber('UF', dateOf(end)),
      this.legal.resolveNumber('UTM', dateOf(start)),
      this.legal.resolveNumber('IMM_GENERAL', dateOf(end)),
      this.legal.resolveNumber('TOPE_IMPONIBLE_AFP_SALUD_UF', dateOf(end)),
      this.legal.resolveTaxTable(dateOf(start)),
      this.legal.resolveNumber('AFP_COTIZACION_OBLIGATORIA_PCT', dateOf(end)),
    ]);
    return { uf, utm, minWage, cap, table, afpMandatory };
  }

  async calculate(ctx: CalcContext): Promise<Outcome> {
    try {
      return await this.run(ctx);
    } catch (err) {
      if (err instanceof CalculationDataError) return { kind: 'ERROR', code: err.code, message: err.message };
      if (err instanceof LegalParameterResolutionError) return { kind: 'ERROR', code: 'LEGAL_PARAMETER', message: err.message };
      throw err;
    }
  }

  private async run(ctx: CalcContext): Promise<Outcome> {
    const contracts = [...ctx.contracts].sort((a, b) => (a.from === b.from ? (a.contractId < b.contractId ? -1 : 1) : a.from < b.from ? -1 : 1));
    const primary = contracts[0];
    const contractTypeId = ref(primary.values, 'CTR.CALIDAD');
    const contractType = contractTypeId ? await this.prisma.contractType.findUnique({ where: { id: contractTypeId }, select: { code: true } }) : null;
    // D1/D2: solo el Código del Trabajo tiene cálculo; los demás regímenes no generan liquidación.
    const regimeSource = { laborRegime: { code: ctx.laborRegime.code, engineRegime: ctx.laborRegime.engineRegime as PayrollEngineRegime | null }, contractType: { code: contractType?.code ?? '' } };
    if (!isCalculableWithCodigoTrabajo(regimeSource)) {
      return { kind: 'NOT_CALCULATED', code: NOT_CALCULATED_REGIME, message: `El régimen ${ctx.laborRegime.code} no tiene cálculo implementado` };
    }

    const ind = await this.indicators(ctx.period.start, ctx.period.end);
    const afpId = ref(ctx.employee, 'PRE.AFP');
    if (!afpId) throw new CalculationDataError('AFP_MISSING', 'Sin afiliación AFP vigente en las Clases de Datos al cierre del período');
    const healthId = ref(ctx.employee, 'SAL.INSTITUCION');
    if (!healthId) throw new CalculationDataError('HEALTH_MISSING', 'Sin afiliación de salud vigente en las Clases de Datos al cierre del período');
    const [commission, health] = await Promise.all([
      this.legal.resolveNumber('AFP_COMISION_PCT', dateOf(ctx.period.end), afpId),
      this.prisma.healthInstitution.findUnique({ where: { id: healthId }, select: { type: true } }),
    ]);
    const planUf = num(ctx.employee, 'SAL.PLAN_UF');

    // Antecedentes por contrato (consolidación de estamentos distintos del mismo proceso).
    const lines: OutLine[] = [];
    const snapshots: ContractSnapshot[] = [];
    let base = new Dec(0);
    let taxableInputs = new Dec(0);
    let nonTaxableInputs = new Dec(0);
    let otherDeductions = new Dec(0);
    for (const c of contracts) {
      const salary = num(c.values, 'CTR.SUELDO_BASE');
      if (!salary) throw new CalculationDataError('CONTRACT_DATA', `El contrato ${c.contractId} no tiene sueldo base vigente en las Clases de Datos`);
      base = base.plus(salary);
      lines.push({ conceptCode: 'SUELDO_BASE', amount: salary, contractId: c.contractId, origin: 'CONTRACT', taxable: true, pensionable: true, healthTaxable: true, unemploymentTaxable: true, incomeTaxable: true });
      snapshots.push({
        contractId: c.contractId, isPrimary: c === primary, staffCategoryId: ref(c.values, 'CTR.ESTAMENTO'), costCenterId: ref(c.values, 'CTR.CENTRO_COSTO'),
        departmentId: ref(c.values, 'CTR.AREA'), positionId: ref(c.values, 'CTR.POSICION'), contractTypeId: ref(c.values, 'CTR.CALIDAD'),
        baseSalary: salary, weeklyHours: num(c.values, 'CTR.JORNADA_SEMANAL'), from: c.from, to: c.to,
      });
      for (const input of await this.reader.payrollInputs({ contractId: c.contractId, payrollPeriodId: ctx.period.payrollPeriodId, kind: 'HAB' })) {
        if (input.amount === null) throw new CalculationDataError('INPUT_NOT_VALUED', `La imputación ${input.id} (${input.concept.code}) está aprobada sin monto valorizado`);
        const flags = [input.concept.pensionTaxable, input.concept.healthTaxable, input.concept.afcTaxable, input.concept.incomeTaxable];
        const all = flags.every(Boolean);
        if (!all && flags.some(Boolean)) throw new CalculationDataError('INPUT_MIXED', `El concepto ${input.concept.code} tiene imponibilidad mixta; requiere regla previsional explícita (C2)`);
        const amount = new Dec(input.amount.toString());
        if (all) taxableInputs = taxableInputs.plus(amount); else nonTaxableInputs = nonTaxableInputs.plus(amount);
        lines.push({
          conceptCode: input.concept.code, conceptId: input.concept.id, amount, contractId: c.contractId, origin: 'VARIABLE_MOVEMENT', sourceRecordId: input.id,
          taxable: all, pensionable: input.concept.pensionTaxable, healthTaxable: input.concept.healthTaxable, unemploymentTaxable: input.concept.afcTaxable, incomeTaxable: input.concept.incomeTaxable,
        });
      }
      for (const input of await this.reader.payrollInputs({ contractId: c.contractId, payrollPeriodId: ctx.period.payrollPeriodId, kind: 'DES' })) {
        if (input.amount === null) throw new CalculationDataError('INPUT_NOT_VALUED', `La imputación ${input.id} (${input.concept.code}) está aprobada sin monto valorizado`);
        const amount = new Dec(input.amount.toString());
        otherDeductions = otherDeductions.plus(amount);
        lines.push({ conceptCode: input.concept.code, conceptId: input.concept.id, amount, contractId: c.contractId, origin: 'VARIABLE_MOVEMENT', sourceRecordId: input.id });
      }
    }

    const gratificationMode = text(primary.values, 'CTR.GRATIF_MODALIDAD');
    const calc = this.calculator.calculate({
      baseSalary: base.toNumber(),
      otherTaxableEarnings: taxableInputs.toNumber(),
      nonTaxableEarnings: nonTaxableInputs.toNumber(),
      contractType: contractType?.code ?? '',
      afpWorkerRatePct: ind.afpMandatory.value.plus(commission.value).toNumber(),
      applyGratification: gratificationMode === 'ART_50',
      isFonasa: health?.type === 'FONASA',
      isapreMonthlyPlanClp: planUf ? planUf.times(ind.uf.value).toNumber() : null,
      indicators: { ufValue: ind.uf.value.toNumber(), utmValue: ind.utm.value.toNumber(), minWage: ind.minWage.value.toNumber(), afpHealthCapUf: ind.cap.value.toNumber() },
      taxBrackets: ind.table.brackets.map((b) => ({ fromUtm: Number(b.fromUtm), toUtm: b.toUtm === null ? null : Number(b.toUtm), factor: Number(b.factor), deductionUtm: Number(b.deductionUtm) })),
    });
    const d = (n: number): Decimal => new Dec(n);
    const sys = (conceptCode: string, amount: number, earning = false): OutLine => ({
      conceptCode, amount: d(amount), contractId: null, origin: 'SYSTEM_CALCULATION',
      ...(earning ? { taxable: true, pensionable: true, healthTaxable: true, unemploymentTaxable: true, incomeTaxable: true } : {}),
    });
    if (calc.gratificacionLegal > 0) lines.push(sys('GRATIFICACION', calc.gratificacionLegal, true));
    lines.push(sys('AFP', calc.afpDeduction), sys('SALUD', calc.healthDeduction));
    if (contractType?.code === 'INDEFINIDO') lines.push(sys('AFC', calc.afcDeduction));
    lines.push(sys('IMPUESTO_UNICO', calc.incomeTax));

    const legalDeductions = d(calc.totalDeductions);
    const totals = {
      totalEarnings: d(calc.totalEarnings), taxableEarnings: d(calc.taxableEarnings), nonTaxableEarnings: nonTaxableInputs,
      totalDeductions: legalDeductions.plus(otherDeductions), totalLegalDeductions: legalDeductions, totalOtherDeductions: otherDeductions,
      totalTaxable: d(calc.taxableIncomeAfterSocialSecurity), totalPensionable: d(calc.taxableBaseCapped), totalHealthBase: d(calc.taxableBaseCapped),
      netAmount: d(calc.netPay).minus(otherDeductions),
    };
    const used = [ind.uf, ind.utm, ind.minWage, ind.cap, ind.table, ind.afpMandatory, commission].map((p) => ({ code: p.code, id: p.parameterId, version: p.version }));
    const trace = {
      calculator: 'TRANSITORIO_CALCULADOR_VIGENTE',
      note: 'Fórmulas del calculador vigente sin cambios; reemplazo por CT-01..CT-10 en C2',
      dataAsOf: ctx.asOf.toISOString(),
      parameters: used,
      gratification: gratificationMode === 'ART_50' ? 'ART_50' : `NO_APLICADA (modalidad ${gratificationMode ?? 'no configurada'}, D8)`,
      inMonthChanges: 'Se usa el sueldo vigente al último día del contrato en el período; el prorrateo corresponde a C2',
    };
    return { kind: 'CALCULATED', lines, totals, contracts: snapshots, trace };
  }
}
