import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { displayValue, paymentConsistency, receiptSections } from './payroll-receipt.js';

const listInclude = {
  employee: true, contract: true, payrollRun: true, employment: true,
  process: { select: { id: true, type: true, correctionNumber: true, status: true } },
};
const detailInclude = {
  employee: true,
  contract: true,
  payrollRun: true,
  payrollPeriod: true,
  employment: true,
  details: { include: { concept: true }, orderBy: { sequence: 'asc' as const } },
  parent: true,
};

@Injectable()
export class PayrollResultsService {
  constructor(private prisma: PrismaService) {}

  /**
   * Por defecto sólo trae el resultado vigente (isCurrent=true) por
   * colaborador+período. Con current=false devuelve el historial completo
   * (todas las versiones, nunca se borran), ordenado por secuencia.
   */
  findAll(filters: { employeeId?: string; payrollPeriodId?: string; current?: boolean }) {
    const current = filters.current ?? true;
    return this.prisma.payrollResult.findMany({
      where: {
        employeeId: filters.employeeId,
        payrollPeriodId: filters.payrollPeriodId,
        ...(current ? { isCurrent: true } : {}),
      },
      include: listInclude,
      orderBy: [{ employeeId: 'asc' }, { resultSequence: 'asc' }],
    });
  }

  async findOne(id: string) {
    const result = await this.prisma.payrollResult.findUnique({ where: { id }, include: detailInclude });
    if (!result) throw new NotFoundException('Resultado de nómina no encontrado');
    return result;
  }

  /**
   * Recibo de liquidación (documento legal): identificación, haberes, descuentos, totales
   * y pago, leído del resultado persistido (una liquidación cerrada se reproduce tal cual).
   * Sin antecedentes bancarios completos.
   */
  async receipt(id: string) {
    const r = await this.prisma.payrollResult.findUnique({
      where: { id },
      include: {
        employee: { select: { id: true, rut: true, firstName: true, lastName: true, secondLastName: true } },
        contract: { select: { id: true, contractNumber: true, startDate: true, endDate: true, position: { select: { title: true } } } },
        payrollPeriod: { select: { code: true, month: true, year: true, paymentDate: true } },
        process: {
          select: {
            id: true, type: true, correctionNumber: true, status: true, closedAt: true,
            legalEntity: { select: { name: true, legalName: true, rut: true, address: true, city: true } },
          },
        },
        contracts: { select: { contractId: true, baseSalary: true, contract: { select: { contractNumber: true } } } },
        details: { include: { concept: { select: { category: true } } }, orderBy: { sequence: 'asc' } },
        paymentInstructions: { orderBy: { createdAt: 'asc' } },
        parent: { select: { id: true, netAmount: true } },
      },
    });
    if (!r) throw new NotFoundException('Resultado de nómina no encontrado');
    const isCorrection = r.process?.type === 'CORRECTION' || r.resultType === 'CORRECTION';
    const { sections, subtotals, issues } = receiptSections(r.details, r);
    const payment = paymentConsistency(r.netAmount, r.paymentInstructions);
    const le = r.process?.legalEntity;
    return {
      id: r.id,
      kind: isCorrection ? 'CORRECTION' : 'REGULAR',
      title: isCorrection ? `Liquidación de remuneraciones — Corrección N° ${r.process?.correctionNumber ?? r.resultSequence}` : 'Liquidación de remuneraciones',
      status: r.status, isCurrent: r.isCurrent, isBlocked: r.isBlocked, closed: r.process?.status === 'CLOSED',
      period: r.payrollPeriod, calculationDate: r.calculationDate, resultSequence: r.resultSequence,
      employer: le ? { name: le.legalName ?? le.name, rut: le.rut, address: [le.address, le.city].filter(Boolean).join(', ') || null } : null,
      employee: { id: r.employee.id, rut: r.employee.rut, name: [r.employee.firstName, r.employee.lastName, r.employee.secondLastName].filter(Boolean).join(' ') },
      contract: { number: r.contract.contractNumber, position: r.contract.position?.title ?? null, startDate: r.contract.startDate, endDate: r.contract.endDate },
      contracts: r.contracts.map((c) => ({ contractId: c.contractId, number: c.contract.contractNumber, baseSalary: c.baseSalary.toFixed(0) })),
      sections, subtotals,
      totals: {
        totalEarnings: r.totalEarnings.toFixed(0), totalPensionable: r.totalPensionable.toFixed(0), totalTaxable: r.totalTaxable.toFixed(0),
        totalLegalDeductions: r.totalLegalDeductions.toFixed(0), totalOtherDeductions: r.totalOtherDeductions.toFixed(0),
        totalDeductions: r.totalDeductions.toFixed(0), netAmount: r.netAmount.toFixed(0), totalEmployerCost: r.totalEmployerCost.toFixed(0),
      },
      correction: isCorrection ? {
        parentResultId: r.parent?.id ?? r.parentResultId,
        previousNetAmount: r.previousNetAmount?.toFixed(0) ?? r.parent?.netAmount.toFixed(0) ?? null,
        differenceAmount: r.differenceAmount?.toFixed(0) ?? null,
      } : null,
      payment,
      consistency: { consistent: issues.length === 0 && payment.consistent, issues: [...issues, ...payment.issues] },
    };
  }

  /**
   * «Detalle del cálculo» (anexo de auditoría): por concepto, algoritmo y versión, elemento
   * de Clase de Datos y registros integrados de origen (con su vigencia), base, tasa,
   * cantidad, fórmula, parámetros legales aplicados e importe.
   */
  async calculationDetail(id: string) {
    const r = await this.prisma.payrollResult.findUnique({
      where: { id },
      include: { payrollPeriod: { select: { code: true } }, details: { orderBy: { sequence: 'asc' } } },
    });
    if (!r) throw new NotFoundException('Resultado de nómina no encontrado');
    const ids = [...new Set(r.details.flatMap((d) => d.dataRecordIds))];
    const records = ids.length
      ? await this.prisma.payrollDataRecord.findMany({ where: { id: { in: ids } }, include: { dataItem: { select: { code: true, name: true } } } })
      : [];
    const byId = new Map(records.map((x) => [x.id, {
      id: x.id, itemCode: x.dataItem.code, itemName: x.dataItem.name, contractId: x.contractId,
      validFrom: x.validFrom.toISOString().slice(0, 10), validTo: x.validTo?.toISOString().slice(0, 10) ?? null,
      value: displayValue(x.dataItem.code, x), origin: x.origin, sourceTable: x.sourceTable, sourceEventType: x.sourceEventType,
      recordedAt: x.recordedAt, supersededAt: x.supersededAt,
    }]));
    return {
      id: r.id, period: r.payrollPeriod.code, engineVersion: r.engineVersion, dataAsOf: r.dataAsOf, calculationDate: r.calculationDate,
      isBlocked: r.isBlocked, calculationBlocks: r.calculationBlocks, engineTrace: r.engineTrace,
      lines: r.details.map((d) => ({
        sequence: d.sequence, conceptCode: d.conceptCode, conceptName: d.conceptName, conceptType: d.conceptType, employerCost: d.employerCost,
        contractId: d.contractId, origin: d.origin, algorithmCode: d.algorithmCode, algorithmVersion: d.algorithmVersion,
        dataItemCode: d.dataItemCode,
        // Imputaciones HAB/DES provienen de PayrollInput (no de un registro de Clase de Datos).
        dataRecords: d.dataRecordIds.map((x) => byId.get(x) ?? { id: x, itemCode: d.dataItemCode, sourceTable: d.origin === 'VARIABLE_MOVEMENT' ? 'PayrollInput' : null }),
        base: d.baseAmount?.toString() ?? null, rate: d.rate?.toString() ?? null, quantity: d.quantity?.toString() ?? null,
        formula: d.formula, parameters: d.calculationParameters, amount: d.amount.toFixed(0),
      })),
    };
  }
}
