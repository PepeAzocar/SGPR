import { readStoredFile, sha256Of } from '../medical-leaves/private-storage.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { Injectable, ConflictException, NotFoundException, Optional } from '@nestjs/common';
import { CompanyLogoService } from '../legal-entities/company-logo.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { displayValue, maskAccount, medicalLeaveSection, paymentConsistency, receiptSections, type ReceiptField } from './payroll-receipt.js';
import { DataClassReader, type DataReading } from '../payroll-data/data-class-reader.service.js';
import { pesosInWords } from './amount-in-words.js';
import { chargesText, type HeaderCharges } from '../family-allowance/rules.js';

type Money = { toFixed: (n: number) => string };
const CLP = (v: Money | string) => '$' + Number(typeof v === 'string' ? v : v.toFixed(0)).toLocaleString('es-CL');
const dmy = (d: string) => d.slice(8, 10) + '/' + d.slice(5, 7) + '/' + d.slice(0, 4);
const val = (v: Record<string, DataReading>, code: string) => v[code]?.value.value ?? null;
const refId = (v: Record<string, DataReading>, code: string) => (v[code]?.value.kind === 'ref' ? (v[code].value.value as string) : null);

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
  // Motor parametrizable: acumuladores persistidos de la liquidación.
  accumulators: { orderBy: { accumulatorCode: 'asc' as const } },
};

@Injectable()
export class PayrollResultsService {
  constructor(
    private prisma: PrismaService,
    private reader: DataClassReader,
    private scope: EmployerScopeService,
    @Optional() private logos?: CompanyLogoService,
  ) {}

  /**
   * Antecedentes de identificación del recibo, leídos de las Clases de Datos tal como se
   * conocían al corte del cálculo (dataAsOf) y al cierre del período: solo los disponibles y
   * aplicables, sin valores supuestos. Lista abierta: los nuevos antecedentes del colaborador
   * se agregan aquí. La cuenta bancaria se muestra enmascarada.
   */
  private async identification(
    r: { employeeId: string; contractId: string; dataAsOf: Date | null; calculationDate: Date; totalPensionable: Money; totalTaxable: Money; employee: { rut: string | null }; contract: { contractNumber: string }; contracts: Array<{ contract: { contractNumber: string } }> },
    periodEnd: string, employerLines: Array<{ name: string; amount: string }>, name: string,
  ): Promise<ReceiptField[]> {
    const asOf = r.dataAsOf ?? r.calculationDate;
    const [cv, ev] = await Promise.all([this.reader.contractValues(r.contractId, periodEnd, asOf), this.reader.employeeValues(r.employeeId, periodEnd, asOf)]);
    const pick = <T>(id: string | null, find: (id: string) => Promise<T>) => (id ? find(id) : Promise.resolve(null));
    const [regime, category, costCenter, position, contractType, afp, health, account] = await Promise.all([
      pick(refId(cv, 'CTR.REGIMEN'), (id) => this.prisma.laborRegime.findUnique({ where: { id }, select: { name: true } })),
      pick(refId(cv, 'CTR.ESTAMENTO'), (id) => this.prisma.staffCategory.findUnique({ where: { id }, select: { name: true } })),
      pick(refId(cv, 'CTR.CENTRO_COSTO'), (id) => this.prisma.costCenter.findUnique({ where: { id }, select: { name: true } })),
      pick(refId(cv, 'CTR.POSICION'), (id) => this.prisma.position.findUnique({ where: { id }, select: { title: true } })),
      pick(refId(cv, 'CTR.CALIDAD'), (id) => this.prisma.contractType.findUnique({ where: { id }, select: { name: true } })),
      pick(refId(ev, 'PRE.AFP'), (id) => this.prisma.afpEntity.findUnique({ where: { id }, select: { name: true } })),
      pick(refId(ev, 'SAL.INSTITUCION'), (id) => this.prisma.healthInstitution.findUnique({ where: { id }, select: { name: true } })),
      pick(refId(ev, 'BAN.CUENTA_PAGO'), (id) => this.prisma.employeeBankAccount.findUnique({ where: { id }, select: { accountNumber: true, bank: { select: { name: true } } } })),
    ]);
    const start = val(cv, 'CTR.FECHA_INICIO'), end = val(cv, 'CTR.FECHA_TERMINO');
    const plan = val(ev, 'SAL.PLAN_UF'), hours = val(cv, 'CTR.JORNADA_SEMANAL'), bienios = val(ev, 'BIE.BIENIOS');
    const numbers = r.contracts.length > 1 ? r.contracts.map((c) => c.contract.contractNumber).join(', ') : r.contract.contractNumber;
    const fields: Array<[string, string, string | null | undefined]> = [
      ['collaborator', 'Colaborador', name],
      ['rut', 'N° RUT', r.employee.rut],
      ['regime', 'Reg. jurídico', regime?.name],
      ['category', 'Estamento', category?.name],
      ['costCenter', 'C. Costo', costCenter?.name],
      ['start', 'Fec. inicio', typeof start === 'string' ? dmy(start) : null],
      // Plazo indefinido: sin término o con la fecha centinela 9999-12-31.
      ['end', 'Hasta', typeof end === 'string' && end < '9999-01-01' ? dmy(end) : start ? 'Indefinido' : null],
      ['position', 'Cargo', position?.title],
      ['contractNumber', r.contracts.length > 1 ? 'N° Contratos' : 'N° Contrato', numbers],
      ['contractType', 'Tipo contrato', contractType?.name],
      ['hours', 'Jornada', hours !== null ? Number(hours).toLocaleString('es-CL') + ' h semanales' : null],
      ['afp', 'Inst. previsional', afp?.name],
      ['health', 'Inst. salud', health?.name],
      ['healthPlan', 'Pactado salud', plan !== null ? Number(plan).toLocaleString('es-CL', { maximumFractionDigits: 4 }) + ' (UF)' : null],
      ['totalPensionable', 'Total imponible', CLP(r.totalPensionable)],
      ['totalTaxable', 'Total tributable', CLP(r.totalTaxable)],
      ...employerLines.map((l, i): [string, string, string] => ['employer' + i, l.name, CLP(l.amount)]),
      ['bank', 'Inst. bancaria', account?.bank.name],
      ['account', 'N° Cta.', account ? maskAccount(account.accountNumber) : null],
      ['bienniums', 'N° Bienios', bienios !== null ? String(Number(bienios)) : null],
    ];
    return fields.filter(([, , v]) => v !== null && v !== undefined && v !== '').map(([key, label, value]) => ({ key, label, value: value! }));
  }

  /**
   * Por defecto sólo trae el resultado vigente (isCurrent=true) por
   * colaborador+período. Con current=false devuelve el historial completo
   * (todas las versiones, nunca se borran), ordenado por secuencia.
   */
  async findAll(filters: { employeeId?: string; payrollPeriodId?: string; current?: boolean }) {
    const current = filters.current ?? true;
    const allowed = await this.scope.current();
    return this.prisma.payrollResult.findMany({
      where: {
        ...(allowed ? { contract: { legalEntityId: { in: allowed } } } : {}),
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
  /**
   * LIQ-OFICIAL: documento oficial emitido al expediente (mismo archivo que descarga el Portal). Solo
   * liquidaciones definitivas; el PDF se entrega verificado contra su SHA-256 registrado.
   */
  async officialPdf(id: string) {
    const doc = await this.prisma.employeeDocument.findFirst({ where: { sourceType: 'LIQUIDACION', sourceId: id, isSimulation: false } });
    if (!doc) throw new NotFoundException('La liquidación aún no está emitida como documento oficial (se emite al quedar definitiva y publicarse)');
    const v = await this.prisma.employeeDocumentVersion.findFirst({ where: { documentId: doc.id, changeReason: { startsWith: 'FORMATO_OFICIAL' } }, orderBy: { versionNumber: 'desc' } });
    if (!v) throw new NotFoundException('El documento emitido aún no tiene versión en el formato oficial');
    const buffer = readStoredFile(v.storageKey);
    if (sha256Of(buffer) !== v.sha256) throw new ConflictException('El archivo no coincide con su huella registrada');
    return { buffer, fileName: v.originalName, number: doc.number, version: v.versionNumber, sha256: v.sha256 };
  }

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
            legalEntity: { select: { id: true, code: true, name: true, legalName: true, rut: true, address: true, city: true } },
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
    const name = [r.employee.firstName, r.employee.lastName, r.employee.secondLastName].filter(Boolean).join(' ');
    const periodEnd = new Date(Date.UTC(r.payrollPeriod.year, r.payrollPeriod.month, 0)).toISOString().slice(0, 10);
    const identification = await this.identification(r, periodEnd, sections.employerContributions, name);
    // ASF-01: cargas por las que se paga asignación familiar en ESTA liquidación (traza inmutable del cálculo).
    const familyCharges = familyChargesOf(r.engineTrace);
    const fc = chargesText(familyCharges);
    identification.push(
      { key: 'familyCharges', label: 'N.º de cargas familiares', value: fc.count },
      { key: 'familyChargeType', label: 'Clasificación y tipo de carga', value: fc.type === '—' ? '—' : fc.classification.startsWith('No informada') ? fc.type : `${fc.type} (${fc.classification})` },
    );
    // LM-5: sección de licencias médicas (si la liquidación las incorpora).
    const leaveIds = [...new Set(r.details.filter((d) => d.conceptCode.startsWith('LICENCIA_MEDICA_') && d.sourceRecordId).map((d) => d.sourceRecordId!))];
    const leaves = leaveIds.length ? await this.prisma.medicalLeave.findMany({ where: { id: { in: leaveIds } }, select: { id: true, leaveNumber: true, startDate: true, endDate: true } }) : [];
    const medicalLeaves = medicalLeaveSection(r.details, new Map(leaves.map((l) => [l.id, l])));
    return {
      id: r.id,
      kind: isCorrection ? 'CORRECTION' : 'REGULAR',
      title: isCorrection ? `Liquidación de remuneraciones — Corrección N° ${r.process?.correctionNumber ?? r.resultSequence}` : 'Liquidación de remuneraciones',
      status: r.status, isCurrent: r.isCurrent, isBlocked: r.isBlocked, closed: r.process?.status === 'CLOSED',
      period: r.payrollPeriod, calculationDate: r.calculationDate, resultSequence: r.resultSequence,
      employer: le ? { code: le.code, name: le.legalName ?? le.name, rut: le.rut, address: [le.address, le.city].filter(Boolean).join(', ') || null, logoUrl: (await this.logos?.dataUri(le.id)) ?? undefined } : null,
      employee: { id: r.employee.id, rut: r.employee.rut, name },
      identification,
      netAmountInWords: pesosInWords(r.netAmount.toNumber()),
      contract: { number: r.contract.contractNumber, position: r.contract.position?.title ?? null, startDate: r.contract.startDate, endDate: r.contract.endDate },
      contracts: r.contracts.map((c) => ({ contractId: c.contractId, number: c.contract.contractNumber, baseSalary: c.baseSalary.toFixed(0) })),
      sections, subtotals, medicalLeaves, familyCharges,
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

/** Cargas del MES pagadas según la traza del cálculo (CORE-ANTECEDENTES → familyAllowance); null si no hubo asignación del mes. */
export function familyChargesOf(trace: unknown): HeaderCharges | null {
  type Fa = { amount: number; chargesCount: number | null; simple: number; double: number; maternal: number; unknown: number; classification?: Record<string, number> | null };
  const algos = (trace as { algorithms?: Array<{ code: string; rules?: Array<{ familyAllowance?: Fa }> }> } | null)?.algorithms ?? [];
  const fa = algos.find((a) => a.code === 'CORE-ANTECEDENTES')?.rules?.find((x) => x.familyAllowance)?.familyAllowance;
  if (!fa || !(fa.amount > 0)) return null;
  return { count: fa.chargesCount, simple: fa.simple, double: fa.double, maternal: fa.maternal, unknown: fa.unknown, paidAmount: fa.amount, classification: fa.classification ?? null };
}
