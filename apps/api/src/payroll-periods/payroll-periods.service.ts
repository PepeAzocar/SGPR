import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { PayrollCalculatorService } from '../payroll/chile/payroll-calculator.service.js';
import { isCalculableWithCodigoTrabajo, NOT_CALCULATED_REGIME, resolveEngineRegime } from '../payroll/regime-resolver.js';
import { LegalParameterResolutionError, LegalParameterResolverService } from '../legal-parameters/legal-parameter-resolver.service.js';
import { PayrollGateService } from '../payroll-calendar/payroll-gate.service.js';
import { PayrollDataSourcesService } from '../payroll-data/payroll-data-sources.service.js';
import { rethrowAsHttpError, rethrowDeleteConflict } from '../common/utils/prisma-error.util.js';

/** Prefijo de error para contratos cuyo proceso de nómina no tiene la puerta de cálculo abierta. */
const PROCESS_NOT_ENABLED = 'PROCESO_NO_HABILITADO';
import { CreatePayrollPeriodDto } from './dto/create-payroll-period.dto.js';
import { UpdatePayrollPeriodDto } from './dto/update-payroll-period.dto.js';
import {
  CalculatePayrollDto,
  PayrollRunScopeDto,
  PayrollRunTypeDto,
} from './dto/calculate-payroll.dto.js';
import type { PayrollConcept } from '../generated/prisma/client.js';
import type { PayrollDetailOrigin } from '../generated/prisma/enums.js';

const SYSTEM_CONCEPT_CODES = [
  'SUELDO_BASE',
  'GRATIFICACION',
  'AFP',
  'SALUD',
  'AFC',
  'IMPUESTO_UNICO',
] as const;
const resultInclude = {
  employee: true,
  details: { include: { concept: true } },
  employment: true,
};
const contractInclude = {
  employee: true,
  contractType: true,
  laborRegime: true,
  legalEntity: true,
  position: {
    include: {
      cargo: true,
      costCenter: true,
      department: { include: { costCenter: true } },
    },
  },
} as const;

@Injectable()
export class PayrollPeriodsService {
  constructor(
    private prisma: PrismaService,
    private calculator: PayrollCalculatorService,
    private legalParameters: LegalParameterResolverService,
    private gate: PayrollGateService,
    private payrollDataSources: PayrollDataSourcesService,
  ) {}

  /** Parámetros que consume el cálculo actual, como números para el calculador heredado. */
  private async resolveLegalParameters(periodStart: Date, periodEnd: Date) {
    const [uf, utm, minWage, cap, table] = await Promise.all([
      this.legalParameters.resolveNumber('UF', periodEnd),
      this.legalParameters.resolveNumber('UTM', periodStart),
      this.legalParameters.resolveNumber('IMM_GENERAL', periodEnd),
      this.legalParameters.resolveNumber('TOPE_IMPONIBLE_AFP_SALUD_UF', periodEnd),
      this.legalParameters.resolveTaxTable(periodStart),
    ]);
    return {
      indicator: { ufValue: uf.value, utmValue: utm.value, minWage: minWage.value, afpHealthCapUf: cap.value },
      brackets: table.brackets,
      used: [uf, utm, minWage, cap, table].map((p) => ({ id: p.parameterId, code: p.code, version: p.version })),
    };
  }

  create(dto: CreatePayrollPeriodDto) {
    return this.prisma.payrollPeriod.create({ data: dto });
  }
  findAll() {
    return this.prisma.payrollPeriod.findMany({
      orderBy: [{ year: 'desc' }, { month: 'desc' }],
    });
  }

  async findOne(id: string) {
    const period = await this.prisma.payrollPeriod.findUnique({
      where: { id },
      include: {
        results: {
          where: { isCurrent: true },
          include: resultInclude,
          orderBy: { employee: { lastName: 'asc' } },
        },
      },
    });
    if (!period) throw new NotFoundException('Per铆odo no encontrado');
    return period;
  }

  async findRuns(id: string) {
    const period = await this.prisma.payrollPeriod.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!period) throw new NotFoundException('Per铆odo no encontrado');
    return this.prisma.payrollRun.findMany({
      where: { payrollPeriodId: id },
      include: {
        items: {
          include: { employee: true },
          orderBy: [{ status: 'asc' }, { employee: { lastName: 'asc' } }],
        },
      },
      orderBy: { runNumber: 'desc' },
    });
  }

  async update(id: string, dto: UpdatePayrollPeriodDto) {
    await this.findOne(id);
    try {
      return await this.prisma.payrollPeriod.update({ where: { id }, data: dto });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }
  async remove(id: string) {
    await this.findOne(id);
    try {
      return await this.prisma.payrollPeriod.delete({ where: { id } });
    } catch (err) {
      rethrowDeleteConflict(err, 'No se puede eliminar: el período tiene calendario, procesos, ejecuciones o liquidaciones asociadas');
    }
  }

  async calculate(
    id: string,
    dto: CalculatePayrollDto = { scope: PayrollRunScopeDto.GLOBAL, runType: PayrollRunTypeDto.REGULAR },
    user = 'sistema',
  ) {
    // D12: una corrección nunca sustituye la nómina regular. Las correcciones se
    // calcularán como procesos de corrección propios (etapa posterior).
    if ((dto.runType ?? 'REGULAR') !== 'REGULAR') {
      throw new BadRequestException(
        'Este cálculo corresponde solo a la nómina regular; las correcciones se calculan como procesos de corrección independientes (etapa posterior)',
      );
    }
    const period = await this.prisma.payrollPeriod.findUnique({
      where: { id },
    });
    if (!period) throw new NotFoundException('Per铆odo no encontrado');
    if (period.status === 'CLOSED' || period.status === 'PAID')
      throw new BadRequestException(
        'El per铆odo est谩 cerrado o pagado y no admite nuevos procesos de c谩lculo',
      );

    const periodStart = new Date(Date.UTC(period.year, period.month - 1, 1));
    const periodEnd = new Date(Date.UTC(period.year, period.month, 0));
    // B2: los parámetros legales provienen de LegalParameter (solo versiones aprobadas,
    // no de ejemplo y vigentes). EconomicIndicator queda como registro histórico.
    // Criterio transitorio de fechas (a confirmar en la Fase C): UF del último día del
    // período, UTM y tabla del Impuesto Único del mes, IMM y tope vigentes al cierre.
    let legal: Awaited<ReturnType<PayrollPeriodsService['resolveLegalParameters']>>;
    try {
      legal = await this.resolveLegalParameters(periodStart, periodEnd);
    } catch (err) {
      if (err instanceof LegalParameterResolutionError) throw new BadRequestException(`No se puede calcular: ${err.message}`);
      throw err;
    }
    const indicator = legal.indicator;
    const brackets = legal.brackets;
    const concepts = await this.ensureSystemConcepts();

    const scope = dto.scope ?? PayrollRunScopeDto.GLOBAL;
    const scopeInfo = await this.resolveScope(scope, dto.scopeReferenceId);
    const contracts = await this.prisma.contract.findMany({
      where: {
        isActive: true,
        startDate: { lte: periodEnd },
        OR: [{ endDate: null }, { endDate: { gte: periodStart } }],
        employee: { status: 'ACTIVE' },
        ...scopeInfo.where,
      },
      include: contractInclude,
      orderBy: [
        { employee: { lastName: 'asc' } },
        { employee: { firstName: 'asc' } },
      ],
    });
    if (contracts.length === 0)
      throw new BadRequestException(
        'No existen colaboradores elegibles para el alcance seleccionado',
      );

    const lastRun = await this.prisma.payrollRun.findFirst({
      where: { payrollPeriodId: id },
      orderBy: { runNumber: 'desc' },
    });
    const runNumber = (lastRun?.runNumber ?? 0) + 1;
    const runType = dto.runType ?? 'REGULAR';
    const run = await this.prisma.payrollRun.create({
      data: {
        payrollPeriodId: id,
        runNumber,
        runType,
        correctionNumber:
          runType === 'CORRECTION'
            ? await this.nextCorrectionNumber(id)
            : null,
        parentRunId:
          runType === 'CORRECTION'
            ? lastRun?.id ?? null
            : null,
        description: dto.description?.trim() || null,
        calculationDate: new Date(),
        status: 'RUNNING',
        scope,
        scopeReferenceId: scopeInfo.referenceId,
        scopeLabel: scopeInfo.label,
        selectedCount: contracts.length,
        items: {
          create: contracts.map((c) => ({
            employeeId: c.employeeId,
            contractId: c.id,
          })),
        },
      },
    });

    // B3: cada contrato pertenece al proceso regular de su empleador + período + régimen.
    // Solo se calculan los procesos con la puerta de cálculo regular abierta, y cada
    // proceso queda tomado por esta ejecución (activeRunId) para impedir ejecuciones simultáneas.
    const processGates = new Map<string, { processId: string | null; allowed: boolean; reasons: string[]; status?: string }>();
    for (const c of contracts) {
      const key = `${c.legalEntityId}|${c.laborRegimeId}`;
      if (processGates.has(key)) continue;
      const process = await this.gate.findRegular(c.legalEntityId, id, c.laborRegimeId);
      if (!process) {
        processGates.set(key, { processId: null, allowed: false, reasons: ['no existe proceso de nómina regular para el empleador, período y régimen'] });
        continue;
      }
      const { gates } = await this.gate.gatesOf(process);
      let allowed = gates.regularCalculation.allowed;
      const reasons = [...gates.regularCalculation.reasons];
      if (allowed) {
        const taken = await this.prisma.payrollProcess.updateMany({ where: { id: process.id, activeRunId: null }, data: { activeRunId: run.id } });
        if (taken.count === 0) { allowed = false; reasons.push('hay otra ejecución de cálculo en curso para el proceso'); }
      }
      processGates.set(key, { processId: process.id, allowed, reasons, status: process.status });
    }

    const results: Array<{ processId: string | null }> = [];
    let inconsistentCount = 0;
    // B4: sueldo base y jornada vigentes al cierre del período (contrato + anexos +
    // eventos con fecha); el contrato ya no se sobrescribe con los cambios.
    const terms = await this.payrollDataSources.contractTerms(contracts, periodEnd.toISOString().slice(0, 10));
    try {
    for (const contract of contracts) {
      const contractTerms = terms.get(contract.id);
      const effectiveBaseSalary = Number(contractTerms?.baseSalary ?? contract.baseSalary);
      const effectiveWeeklyHours = contractTerms?.weeklyHours ?? contract.weeklyHours;
      const processGate = processGates.get(`${contract.legalEntityId}|${contract.laborRegimeId}`)!;
      try {
        if (!processGate.allowed) {
          throw new Error(`${PROCESS_NOT_ENABLED}: ${processGate.reasons.join('; ')}`);
        }
        // D1/D2: el cálculo actual aplica reglas del Código del Trabajo; cualquier otro
        // régimen (incluido Honorarios) queda sin liquidación y se informa como no calculado.
        if (!isCalculableWithCodigoTrabajo(contract)) {
          const regime = resolveEngineRegime(contract) ?? contract.laborRegime.code;
          throw new Error(`${NOT_CALCULATED_REGIME}: el régimen ${regime} no tiene cálculo implementado`);
        }
        const employee = contract.employee;
        const afpAffiliation = await this.prisma.employeeAfp.findFirst({
          where: {
            employeeId: employee.id,
            effectiveFrom: { lte: periodEnd },
            OR: [{ effectiveTo: null }, { effectiveTo: { gte: periodStart } }],
          },
          include: { afp: true },
          orderBy: { effectiveFrom: 'desc' },
        });
        if (!afpAffiliation)
          throw new Error(
            `El empleado ${employee.documentNumber} no tiene afiliaci贸n AFP vigente para este per铆odo`,
          );
        const health = await this.prisma.healthAffiliation.findFirst({
          where: {
            employeeId: employee.id,
            effectiveFrom: { lte: periodEnd },
            OR: [{ effectiveTo: null }, { effectiveTo: { gte: periodStart } }],
          },
          include: { healthInstitution: true },
          orderBy: { effectiveFrom: 'desc' },
        });
        if (!health)
          throw new Error(
            `El empleado ${employee.documentNumber} no tiene afiliaci贸n de salud vigente para este per铆odo`,
          );

        const afpTotalRatePct =
          Number(afpAffiliation.mandatoryContributionPct) +
          Number(afpAffiliation.afpCommissionPct ?? 0) +
          Number(afpAffiliation.additionalContributionPct ?? 0);
        // Consume únicamente antecedentes aprobados del período/colaborador/contrato.
        // DRAFT y CANCELLED nunca impactan el cálculo. Al recalcular se vuelven a leer
        // los mismos inputs: no se crean movimientos nuevos ni se duplican importes.
        const approvedInputs = await this.prisma.payrollInput.findMany({
          where: {
            payrollPeriodId: id,
            employeeId: employee.id,
            contractId: contract.id,
            status: 'APPROVED',
            effectiveFrom: { lte: periodEnd },
            OR: [{ effectiveTo: null }, { effectiveTo: { gte: periodStart } }],
          },
          include: { concept: true },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });

        const payrollInputRows = approvedInputs.map((input) => {
          const amount = input.amount === null ? NaN : Number(input.amount);
          if (!Number.isFinite(amount))
            throw new Error(
              `La imputación ${input.id} (${input.concept.code}) está aprobada pero no tiene un monto valorizado`,
            );
          if (input.concept.type !== 'EARNING')
            throw new Error(
              `La imputación ${input.id} usa un concepto que no es haber`,
            );
          const flags = [
            input.concept.pensionTaxable,
            input.concept.healthTaxable,
            input.concept.afcTaxable,
            input.concept.incomeTaxable,
          ];
          const allTaxable = flags.every(Boolean);
          const allNonTaxable = flags.every((flag) => !flag);
          if (!allTaxable && !allNonTaxable)
            throw new Error(
              `El concepto ${input.concept.code} tiene imponibilidad mixta; el motor actual requiere una regla previsional explícita antes de consumirlo`,
            );
          return { input, amount, taxable: allTaxable };
        });
        const approvedTaxableEarnings = payrollInputRows
          .filter((row) => row.taxable)
          .reduce((sum, row) => sum + row.amount, 0);
        const approvedNonTaxableEarnings = payrollInputRows
          .filter((row) => !row.taxable)
          .reduce((sum, row) => sum + row.amount, 0);

        const calc = this.calculator.calculate({
          baseSalary: effectiveBaseSalary,
          otherTaxableEarnings: approvedTaxableEarnings,
          nonTaxableEarnings: approvedNonTaxableEarnings,
          contractType: contract.contractType.code,
          afpWorkerRatePct: afpTotalRatePct,
          isFonasa: health.healthInstitution.type === 'FONASA',
          isapreMonthlyPlanClp: health.planUfValue
            ? Number(health.planUfValue) * Number(indicator.ufValue)
            : null,
          indicators: {
            ufValue: Number(indicator.ufValue),
            utmValue: Number(indicator.utmValue),
            minWage: Number(indicator.minWage),
            afpHealthCapUf: Number(indicator.afpHealthCapUf),
          },
          taxBrackets: brackets.map((b) => ({
            fromUtm: Number(b.fromUtm),
            toUtm: b.toUtm === null ? null : Number(b.toUtm),
            factor: Number(b.factor),
            deductionUtm: Number(b.deductionUtm),
          })),
        });
        const costCenter =
          contract.position.costCenter ??
          contract.position.department?.costCenter ??
          null;
        const detailRows: Array<{
          concept: PayrollConcept;
          amount: number;
          taxable?: boolean;
          pensionable?: boolean;
          healthTaxable?: boolean;
          unemploymentTaxable?: boolean;
          incomeTaxable?: boolean;
          origin: PayrollDetailOrigin;
          sourceRecordId?: string;
        }> = [
          {
            concept: concepts.SUELDO_BASE,
            amount: effectiveBaseSalary,
            taxable: true,
            pensionable: true,
            healthTaxable: true,
            unemploymentTaxable: true,
            incomeTaxable: true,
            origin: 'CONTRACT',
          },
          ...payrollInputRows.map((row) => ({
            concept: row.input.concept,
            amount: row.amount,
            taxable: row.taxable,
            pensionable: row.input.concept.pensionTaxable,
            healthTaxable: row.input.concept.healthTaxable,
            unemploymentTaxable: row.input.concept.afcTaxable,
            incomeTaxable: row.input.concept.incomeTaxable,
            origin: 'VARIABLE_MOVEMENT' as PayrollDetailOrigin,
            sourceRecordId: row.input.id,
          })),
          {
            concept: concepts.GRATIFICACION,
            amount: calc.gratificacionLegal,
            taxable: true,
            pensionable: true,
            healthTaxable: true,
            unemploymentTaxable: true,
            incomeTaxable: true,
            origin: 'SYSTEM_CALCULATION',
          },
          {
            concept: concepts.AFP,
            amount: calc.afpDeduction,
            origin: 'SYSTEM_CALCULATION',
          },
          {
            concept: concepts.SALUD,
            amount: calc.healthDeduction,
            origin: 'SYSTEM_CALCULATION',
          },
          ...(contract.contractType.code === 'INDEFINIDO'
            ? [
                {
                  concept: concepts.AFC,
                  amount: calc.afcDeduction,
                  origin: 'SYSTEM_CALCULATION' as PayrollDetailOrigin,
                },
              ]
            : []),
          {
            concept: concepts.IMPUESTO_UNICO,
            amount: calc.incomeTax,
            origin: 'SYSTEM_CALCULATION',
          },
        ];
        const previous = await this.prisma.payrollResult.findFirst({
          where: {
            employeeId: employee.id,
            payrollPeriodId: id,
            isCurrent: true,
          },
        });
        const resultSequence = (previous?.resultSequence ?? 0) + 1;
        const result = await this.prisma.$transaction(async (tx) => {
          if (previous)
            await tx.payrollResult.update({
              where: { id: previous.id },
              data: { isCurrent: false, status: 'SUPERSEDED' },
            });
          const created = await tx.payrollResult.create({
            data: {
              payrollRunId: run.id,
              payrollPeriodId: id,
              processId: processGate.processId,
              employeeId: employee.id,
              contractId: contract.id,
              resultSequence,
              resultType: runType,
              parentResultId: previous?.id,
              calculationDate: new Date(),
              calculationMode:
                runType === 'CORRECTION' ? 'DIFFERENCE' : 'FULL',
              totalEarnings: calc.totalEarnings,
              taxableEarnings: calc.taxableEarnings,
              nonTaxableEarnings: approvedNonTaxableEarnings,
              totalDeductions: calc.totalDeductions,
              totalLegalDeductions: calc.totalDeductions,
              totalOtherDeductions: 0,
              totalTaxable: calc.taxableIncomeAfterSocialSecurity,
              totalPensionable: calc.taxableBaseCapped,
              totalHealthBase: calc.taxableBaseCapped,
              netAmount: calc.netPay,
              previousNetAmount: previous?.netAmount,
              differenceAmount: previous
                ? calc.netPay - Number(previous.netAmount)
                : null,
              status: 'CALCULATED',
              isCurrent: true,
              details: {
                create: detailRows.map((row, index) => ({
                  conceptId: row.concept.id,
                  conceptCode: row.concept.code,
                  conceptName: row.concept.name,
                  conceptType: row.concept.type,
                  sequence: (index + 1) * 10,
                  amount: row.amount,
                  taxable: row.taxable ?? false,
                  pensionable: row.pensionable ?? false,
                  healthTaxable: row.healthTaxable ?? false,
                  unemploymentTaxable: row.unemploymentTaxable ?? false,
                  incomeTaxable: row.incomeTaxable ?? false,
                  origin: row.origin,
                  sourceRecordId: row.sourceRecordId ?? null,
                })),
              },
              employment: {
                create: {
                  legalEntityId: contract.legalEntityId,
                  legalEntityName: contract.legalEntity.name,
                  costCenterId: costCenter?.id,
                  costCenterName: costCenter?.name,
                  departmentId: contract.position.departmentId,
                  departmentName: contract.position.department?.name,
                  positionId: contract.positionId,
                  positionTitle: contract.position.title,
                  contractTypeId: contract.contractTypeId,
                  contractTypeName: contract.contractType.name,
                  weeklyHours: effectiveWeeklyHours,
                  baseSalary: effectiveBaseSalary,
                  validFrom: periodStart,
                  validTo: periodEnd,
                },
              },
            },
            include: resultInclude,
          });
          await tx.payrollRunItem.update({
            where: {
              payrollRunId_contractId: {
                payrollRunId: run.id,
                contractId: contract.id,
              },
            },
            data: {
              status: 'CALCULATED',
              payrollResultId: created.id,
              processedAt: new Date(),
            },
          });
          return created;
        });
        results.push(result);
      } catch (err) {
        inconsistentCount += 1;
        const message =
          err instanceof Error
            ? err.message
            : 'Error no identificado durante el c谩lculo';
        await this.prisma.payrollRunItem.update({
          where: {
            payrollRunId_contractId: {
              payrollRunId: run.id,
              contractId: contract.id,
            },
          },
          data: {
            status: 'INCONSISTENT',
            errorCode: this.classifyError(message),
            errorMessage: message.slice(0, 1000),
            processedAt: new Date(),
          },
        });
      }
    }

    } finally {
      // Libera los procesos tomados por esta ejecución, aunque haya fallado.
      await this.prisma.payrollProcess.updateMany({ where: { activeRunId: run.id }, data: { activeRunId: null } });
    }
    // Procesos con al menos una liquidación pasan de "Cálculo abierto" a "Calculado".
    for (const gateInfo of processGates.values()) {
      if (!gateInfo.processId || gateInfo.status !== 'CALCULATION_OPEN') continue;
      if (!results.some((r) => r.processId === gateInfo.processId)) continue;
      await this.prisma.$transaction(async (tx) => {
        await tx.payrollProcess.update({ where: { id: gateInfo.processId! }, data: { status: 'CALCULATED' } });
        await tx.payrollProcessEvent.create({
          data: { processId: gateInfo.processId!, fromStatus: 'CALCULATION_OPEN', toStatus: 'CALCULATED', createdBy: user, reason: `Ejecución de cálculo N° ${runNumber}` },
        });
      });
    }

    const finalStatus =
      results.length === 0
        ? 'FAILED'
        : inconsistentCount > 0
          ? 'COMPLETED_WITH_ERRORS'
          : 'COMPLETED';
    await this.prisma.payrollRun.update({
      where: { id: run.id },
      data: {
        status: finalStatus,
        finishedAt: new Date(),
        calculatedCount: results.length,
        inconsistentCount,
      },
    });
    if (results.length > 0)
      await this.prisma.payrollPeriod.update({
        where: { id: period.id },
        data: { status: 'CALCULATED' },
      });
    return {
      runId: run.id,
      runNumber,
      runType,
      status: finalStatus,
      scope,
      scopeLabel: scopeInfo.label,
      selected: contracts.length,
      calculated: results.length,
      inconsistent: inconsistentCount,
      results,
    };
  }

  private async nextCorrectionNumber(payrollPeriodId: string) {
    const lastCorrection = await this.prisma.payrollRun.findFirst({
      where: {
        payrollPeriodId,
        runType: 'CORRECTION',
      },
      orderBy: {
        correctionNumber: 'desc',
      },
      select: {
        correctionNumber: true,
      },
    });

    return (lastCorrection?.correctionNumber ?? 0) + 1;
  }
  private async resolveScope(scope: PayrollRunScopeDto, referenceId?: string) {
    if (scope === PayrollRunScopeDto.GLOBAL)
      return { referenceId: null, label: 'Proceso global', where: {} };
    if (!referenceId)
      throw new BadRequestException(
        'Debe seleccionar el registro correspondiente al alcance del proceso',
      );
    if (scope === PayrollRunScopeDto.AREA) {
      const row = await this.prisma.department.findUnique({
        where: { id: referenceId },
      });
      if (!row)
        throw new BadRequestException('脕rea/departamento no encontrado');
      return {
        referenceId,
        label: row.name,
        where: { position: { departmentId: referenceId } },
      };
    }
    if (scope === PayrollRunScopeDto.COST_CENTER) {
      const row = await this.prisma.costCenter.findUnique({
        where: { id: referenceId },
      });
      if (!row) throw new BadRequestException('Centro de costo no encontrado');
      return {
        referenceId,
        label: `${row.code} - ${row.name}`,
        where: {
          position: {
            OR: [
              { costCenterId: referenceId },
              { department: { costCenterId: referenceId } },
            ],
          },
        },
      };
    }
    const row = await this.prisma.employee.findUnique({
      where: { id: referenceId },
    });
    if (!row) throw new BadRequestException('Colaborador no encontrado');
    return {
      referenceId,
      label: `${row.firstName} ${row.lastName}`,
      where: { employeeId: referenceId },
    };
  }

  private classifyError(message: string) {
    if (message.startsWith(NOT_CALCULATED_REGIME)) return NOT_CALCULATED_REGIME;
    if (message.startsWith(PROCESS_NOT_ENABLED)) return PROCESS_NOT_ENABLED;
    if (message.includes('AFP')) return 'AFP_MISSING';
    if (message.includes('salud')) return 'HEALTH_MISSING';
    return 'CALCULATION_ERROR';
  }

  private async ensureSystemConcepts() {
    const existing = await this.prisma.payrollConcept.findMany({
      where: { code: { in: [...SYSTEM_CONCEPT_CODES] } },
    });
    const byCode = new Map(existing.map((c) => [c.code, c]));
    const defaults: Record<
      (typeof SYSTEM_CONCEPT_CODES)[number],
      {
        name: string;
        type: 'EARNING' | 'DEDUCTION';
        category: 'TAXABLE' | 'LEGAL_DEDUCTION';
      }
    > = {
      SUELDO_BASE: {
        name: 'Sueldo base',
        type: 'EARNING',
        category: 'TAXABLE',
      },
      GRATIFICACION: {
        name: 'Gratificaci贸n legal',
        type: 'EARNING',
        category: 'TAXABLE',
      },
      AFP: {
        name: 'Cotizaci贸n AFP',
        type: 'DEDUCTION',
        category: 'LEGAL_DEDUCTION',
      },
      SALUD: {
        name: 'Cotizaci贸n salud',
        type: 'DEDUCTION',
        category: 'LEGAL_DEDUCTION',
      },
      AFC: {
        name: 'Seguro de cesant铆a',
        type: 'DEDUCTION',
        category: 'LEGAL_DEDUCTION',
      },
      IMPUESTO_UNICO: {
        name: 'Impuesto 煤nico',
        type: 'DEDUCTION',
        category: 'LEGAL_DEDUCTION',
      },
    };
    for (const code of SYSTEM_CONCEPT_CODES)
      if (!byCode.has(code))
        byCode.set(
          code,
          await this.prisma.payrollConcept.create({
            data: { code, ...defaults[code], isSystem: true },
          }),
        );
    return Object.fromEntries(byCode) as Record<
      (typeof SYSTEM_CONCEPT_CODES)[number],
      (typeof existing)[number]
    >;
  }
}




