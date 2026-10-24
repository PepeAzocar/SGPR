import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type PayrollDataRecord } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { valueOfRecord } from './payroll-data-loader.service.js';
import { dayOf, type DataValue, type Day } from './timeline.js';

export interface DataSubject {
  contractId?: string;
  employeeId?: string;
  legalEntityId?: string;
}

export interface DataReading {
  itemCode: string;
  value: DataValue;
  validFrom: Day;
  validTo: Day | null;
  recordId: string;
  recordedAt: Date;
  origin: string;
  sourceTable: string | null;
  sourceId: string | null;
  sourceEventId: string | null;
}

const dateOf = (day: Day) => new Date(`${day}T00:00:00.000Z`);

/**
 * Interfaz centralizada de lectura de las Clases de Datos (D6). El motor de nómina
 * lee sus antecedentes SOLO por aquí, nunca desde las tablas operativas de Gestión
 * de Personas.
 *
 * Consulta histórica: `on` es la fecha de vigencia del antecedente y `asOf` el
 * instante de corte del cálculo; se devuelve lo vigente a esa fecha según lo que
 * se sabía en ese instante (registrado ≤ corte y no superado antes del corte).
 * Sin `asOf` se usa el conocimiento actual.
 */
@Injectable()
export class DataClassReader {
  constructor(private readonly prisma: PrismaService) {}

  private knownAt(asOf?: Date): Prisma.PayrollDataRecordWhereInput {
    if (!asOf) return { supersededAt: null };
    return { recordedAt: { lte: asOf }, OR: [{ supersededAt: null }, { supersededAt: { gt: asOf } }] };
  }

  private subjectWhere(scope: string, s: DataSubject): Prisma.PayrollDataRecordWhereInput {
    if (scope === 'CONTRACT') {
      if (!s.contractId) throw new BadRequestException('El elemento es contractual: indique el contrato');
      return { contractId: s.contractId };
    }
    if (scope === 'EMPLOYEE') {
      if (!s.employeeId) throw new BadRequestException('El elemento es del colaborador: indique el colaborador');
      return { employeeId: s.employeeId, contractId: null };
    }
    if (!s.legalEntityId) throw new BadRequestException('El elemento es del empleador: indique el empleador');
    return { legalEntityId: s.legalEntityId };
  }

  private async item(itemCode: string) {
    const item = await this.prisma.payrollDataItem.findUnique({ where: { code: itemCode } });
    if (!item) throw new NotFoundException(`Elemento de datos ${itemCode} no existe`);
    if (item.storage !== 'COMMON') {
      throw new BadRequestException(`${itemCode} se almacena en ${item.referenceEntity}: use su lector especializado`);
    }
    if (item.multiInstance) {
      throw new BadRequestException(`${itemCode} tiene varias instancias por sujeto: use el lector de su clase (p. ej. pensionSavings)`);
    }
    return item;
  }

  private reading(itemCode: string, r: PayrollDataRecord): DataReading {
    return {
      itemCode, value: valueOfRecord(r), validFrom: dayOf(r.validFrom), validTo: r.validTo ? dayOf(r.validTo) : null,
      recordId: r.id, recordedAt: r.recordedAt, origin: r.origin, sourceTable: r.sourceTable, sourceId: r.sourceId, sourceEventId: r.sourceEventId,
    };
  }

  /** Valor de un elemento vigente a una fecha (o null si no hay antecedente). */
  async value(itemCode: string, subject: DataSubject, on: Day, asOf?: Date): Promise<DataReading | null> {
    const item = await this.item(itemCode);
    const day = dateOf(on);
    const r = await this.prisma.payrollDataRecord.findFirst({
      where: {
        AND: [
          { dataItemId: item.id, ...this.subjectWhere(item.scope, subject), validFrom: { lte: day } },
          { OR: [{ validTo: null }, { validTo: { gte: day } }] },
          this.knownAt(asOf),
        ],
      },
      orderBy: { validFrom: 'desc' },
    });
    return r ? this.reading(itemCode, r) : null;
  }

  /** Tramos de un elemento que intersectan [from, to] (p. ej. cambios dentro del mes). */
  async segments(itemCode: string, subject: DataSubject, from: Day, to: Day, asOf?: Date): Promise<DataReading[]> {
    const item = await this.item(itemCode);
    const rows = await this.prisma.payrollDataRecord.findMany({
      where: {
        AND: [
          { dataItemId: item.id, ...this.subjectWhere(item.scope, subject), validFrom: { lte: dateOf(to) } },
          { OR: [{ validTo: null }, { validTo: { gte: dateOf(from) } }] },
          this.knownAt(asOf),
        ],
      },
      orderBy: { validFrom: 'asc' },
    });
    return rows.map((r) => this.reading(itemCode, r));
  }

  /**
   * LM-5: tramos de un elemento multi-instancia (p. ej. una licencia médica por instancia) que
   * se superponen con [from, to], con su instancia; mismas reglas de sujeto y corte de lectura.
   */
  async instances(itemCode: string, subject: DataSubject, from: Day, to: Day, asOf?: Date): Promise<Array<DataReading & { instanceKey: string | null }>> {
    const item = await this.prisma.payrollDataItem.findUnique({ where: { code: itemCode } });
    if (!item) throw new NotFoundException(`Elemento de datos ${itemCode} no existe`);
    if (item.storage !== 'COMMON' || !item.multiInstance) throw new BadRequestException(`${itemCode} no es un elemento multi-instancia común`);
    const rows = await this.prisma.payrollDataRecord.findMany({
      where: { AND: [{ dataItemId: item.id, ...this.subjectWhere(item.scope, subject), validFrom: { lte: dateOf(to) } }, { OR: [{ validTo: null }, { validTo: { gte: dateOf(from) } }] }, this.knownAt(asOf)] },
      orderBy: [{ validFrom: 'asc' }, { instanceKey: 'asc' }],
    });
    return rows.map((r) => ({ ...this.reading(itemCode, r), instanceKey: r.instanceKey }));
  }

  /**
   * Antecedentes comunes de un colaborador a una fecha: los de cada contrato vigente
   * (o del indicado), los propios del colaborador y los del empleador de cada contrato.
   */
  async snapshot(params: { employeeId: string; contractId?: string; on: Day; asOf?: Date }) {
    const day = dateOf(params.on);
    const items = await this.prisma.payrollDataItem.findMany({ where: { storage: 'COMMON' }, include: { dataClass: true } });
    const codeOf = new Map(items.map((i) => [i.id, i]));
    const rows = await this.prisma.payrollDataRecord.findMany({
      where: {
        AND: [
          { employeeId: params.employeeId, ...(params.contractId ? { OR: [{ contractId: params.contractId }, { contractId: null }] } : {}), validFrom: { lte: day } },
          { OR: [{ validTo: null }, { validTo: { gte: day } }] },
          this.knownAt(params.asOf),
        ],
      },
    });
    const contracts: Record<string, Record<string, DataReading>> = {};
    const employee: Record<string, DataReading> = {};
    const employeeInstances: Record<string, Record<string, DataReading>> = {};
    for (const r of rows) {
      const code = codeOf.get(r.dataItemId)!.code;
      if (r.contractId) (contracts[r.contractId] ??= {})[code] = this.reading(code, r);
      else if (r.instanceKey) (employeeInstances[r.instanceKey] ??= {})[code] = this.reading(code, r);
      else employee[code] = this.reading(code, r);
    }
    const legalEntities: Record<string, Record<string, DataReading>> = {};
    const leIds = [...new Set(Object.values(contracts).map((c) => c['CTR.EMPLEADOR']?.value.value as string).filter(Boolean))];
    if (leIds.length) {
      const leRows = await this.prisma.payrollDataRecord.findMany({
        where: { AND: [{ legalEntityId: { in: leIds }, validFrom: { lte: day } }, { OR: [{ validTo: null }, { validTo: { gte: day } }] }, this.knownAt(params.asOf)] },
      });
      for (const r of leRows) {
        const code = codeOf.get(r.dataItemId)!.code;
        (legalEntities[r.legalEntityId!] ??= {})[code] = this.reading(code, r);
      }
    }
    return { on: params.on, asOf: params.asOf ?? null, employeeId: params.employeeId, contracts, employee, employeeInstances, legalEntities };
  }

  /**
   * Fase 14: registros integrados de un colaborador (y de sus contratos) y colectivos de
   * sus empleadores que intersectan [from, to], según lo conocido al corte. Base de las
   * consultas especializadas (data-functions.ts): incluye elementos de varias instancias.
   */
  async window(params: { employeeId: string; legalEntityIds: string[]; from: Day; to: Day; asOf?: Date }) {
    const items = await this.prisma.payrollDataItem.findMany({ where: { storage: 'COMMON' }, select: { id: true, code: true } });
    const codeOf = new Map(items.map((i) => [i.id, i.code]));
    const rows = await this.prisma.payrollDataRecord.findMany({
      where: {
        AND: [
          { OR: [{ employeeId: params.employeeId }, ...(params.legalEntityIds.length ? [{ legalEntityId: { in: params.legalEntityIds }, employeeId: null, contractId: null }] : [])] },
          { validFrom: { lte: dateOf(params.to) } },
          { OR: [{ validTo: null }, { validTo: { gte: dateOf(params.from) } }] },
          this.knownAt(params.asOf),
        ],
      },
      orderBy: { validFrom: 'asc' },
    });
    return rows.filter((r) => codeOf.has(r.dataItemId)).map((r) => {
      const v = valueOfRecord(r);
      return {
        recordId: r.id, itemCode: codeOf.get(r.dataItemId)!, contractId: r.contractId, legalEntityId: r.legalEntityId, instanceKey: r.instanceKey,
        validFrom: dayOf(r.validFrom), validTo: r.validTo ? dayOf(r.validTo) : null,
        value: v.kind === 'numeric' ? Number(v.value) : v.kind === 'bool' ? v.value : v.value,
      };
    });
  }

  /**
   * Población de un proceso (B6): contratos cuyo empleador y régimen (CTR.EMPLEADOR,
   * CTR.REGIMEN) rigen en algún día de [from, to], según lo conocido al corte. Devuelve
   * el tramo vigente de cada contrato dentro del rango (para leer sus antecedentes).
   */
  async contractsInScope(params: { legalEntityId: string; laborRegimeId: string; from: Day; to: Day; asOf?: Date }) {
    const overlap = (code: string, refId: string) => this.prisma.payrollDataRecord.findMany({
      where: {
        AND: [
          { dataItem: { code }, refId, contractId: { not: null }, validFrom: { lte: dateOf(params.to) } },
          { OR: [{ validTo: null }, { validTo: { gte: dateOf(params.from) } }] },
          this.knownAt(params.asOf),
        ],
      },
      select: { contractId: true, employeeId: true, validFrom: true, validTo: true },
    });
    const [byEntity, byRegime] = await Promise.all([overlap('CTR.EMPLEADOR', params.legalEntityId), overlap('CTR.REGIMEN', params.laborRegimeId)]);
    const regimeIds = new Set(byRegime.map((r) => r.contractId));
    const out = new Map<string, { contractId: string; employeeId: string; from: Day; to: Day }>();
    for (const r of byEntity) {
      if (!regimeIds.has(r.contractId)) continue;
      const from = dayOf(r.validFrom) > params.from ? dayOf(r.validFrom) : params.from;
      const to = r.validTo && dayOf(r.validTo) < params.to ? dayOf(r.validTo) : params.to;
      out.set(r.contractId!, { contractId: r.contractId!, employeeId: r.employeeId!, from, to });
    }
    return [...out.values()];
  }

  /** Antecedentes comunes de un contrato a una fecha (solo el contrato, sin el colaborador). */
  async contractValues(contractId: string, on: Day, asOf?: Date): Promise<Record<string, DataReading>> {
    const day = dateOf(on);
    const rows = await this.prisma.payrollDataRecord.findMany({
      where: { AND: [{ contractId, validFrom: { lte: day } }, { OR: [{ validTo: null }, { validTo: { gte: day } }] }, this.knownAt(asOf)] },
      include: { dataItem: { select: { code: true } } },
    });
    return Object.fromEntries(rows.map((r) => [r.dataItem.code, this.reading(r.dataItem.code, r)]));
  }

  /** Antecedentes propios del colaborador (sin contrato ni instancias) a una fecha. */
  async employeeValues(employeeId: string, on: Day, asOf?: Date): Promise<Record<string, DataReading>> {
    const day = dateOf(on);
    const rows = await this.prisma.payrollDataRecord.findMany({
      where: { AND: [{ employeeId, contractId: null, instanceKey: null, validFrom: { lte: day } }, { OR: [{ validTo: null }, { validTo: { gte: day } }] }, this.knownAt(asOf)] },
      include: { dataItem: { select: { code: true } } },
    });
    return Object.fromEntries(rows.map((r) => [r.dataItem.code, this.reading(r.dataItem.code, r)]));
  }

  /**
   * Instante de corte de un proceso: el último cálculo registrado o, en su defecto,
   * el cierre. Leer con este `asOf` reproduce lo que la nómina conoció, aunque
   * después se integren novedades retroactivas.
   */
  async processCutoff(processId: string): Promise<Date | null> {
    const [last, process] = await Promise.all([
      this.prisma.payrollResult.findFirst({ where: { processId }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
      this.prisma.payrollProcess.findUnique({ where: { id: processId }, select: { closedAt: true } }),
    ]);
    return last?.createdAt ?? process?.closedAt ?? null;
  }

  /** HAB/DES (especializado): imputaciones APROBADAS del período para el contrato. */
  async payrollInputs(params: { contractId: string; payrollPeriodId: string; kind: 'HAB' | 'DES' }) {
    return this.prisma.payrollInput.findMany({
      where: {
        contractId: params.contractId, payrollPeriodId: params.payrollPeriodId, status: 'APPROVED',
        concept: { type: params.kind === 'HAB' ? 'EARNING' : 'DEDUCTION' },
      },
      include: { concept: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /**
   * APV (B5: estructura común, una instancia por producto): productos con descuento
   * por planilla vigentes a la fecha según lo conocido al corte.
   */
  async pensionSavings(params: { employeeId: string; on: Day; asOf?: Date }) {
    const day = dateOf(params.on);
    const rows = await this.prisma.payrollDataRecord.findMany({
      where: {
        AND: [
          { employeeId: params.employeeId, contractId: null, instanceKey: { not: null }, dataItem: { code: { startsWith: 'APV.' } }, validFrom: { lte: day } },
          { OR: [{ validTo: null }, { validTo: { gte: day } }] },
          this.knownAt(params.asOf),
        ],
      },
      include: { dataItem: { select: { code: true } } },
    });
    const products: Record<string, Record<string, DataReading>> = {};
    for (const r of rows) (products[r.instanceKey!] ??= {})[r.dataItem.code] = this.reading(r.dataItem.code, r);
    return Object.entries(products).map(([productId, items]) => ({ productId, items }));
  }
}
