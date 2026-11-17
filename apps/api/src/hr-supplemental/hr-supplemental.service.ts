import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { recordMaintainerAudit } from '../common/maintainer-audit/maintainer-audit.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { CreateHrSupplementalRecordDto } from './dto/create-hr-supplemental-record.dto.js';

/** Clases cuyos antecedentes se registran como complementarios en Gestión de Personas. */
/** (BIE se alimenta del Control de Bienios: fuente única.) */
export const SUPPLEMENTAL_CLASSES = ['DTE', 'DEM', 'ASI', 'AFA', 'CAP', 'IND'];

const include = {
  dataItem: { select: { code: true, name: true, valueType: true, scope: true, multiInstance: true, dataClass: { select: { code: true, name: true } } } },
  employee: { select: { firstName: true, lastName: true } },
  contract: { select: { contractNumber: true } },
  legalEntity: { select: { name: true } },
  costCenter: { select: { code: true, name: true } },
};

/**
 * CD-001: antecedentes complementarios de Gestión de Personas. Se registran y anulan
 * (nunca se editan ni eliminan: una corrección es una anulación y un registro nuevo), y
 * cada cambio genera su evento de integración en la misma transacción. Nómina los recibe
 * solo integrados en Clases de Datos, tras el test de consistencia.
 */
@Injectable()
export class HrSupplementalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: IntegrationOutboxService,
  ) {}

  /** Elementos que se registran aquí (catálogo de Clases de Datos). */
  items() {
    return this.prisma.payrollDataItem.findMany({
      where: { isActive: true, dataClass: { code: { in: SUPPLEMENTAL_CLASSES } } },
      select: { code: true, name: true, description: true, valueType: true, scope: true, multiInstance: true, allowedValues: true, minValue: true, dataClass: { select: { code: true, name: true } } },
      orderBy: { code: 'asc' },
    });
  }

  findAll(q: { employeeId?: string; legalEntityId?: string; itemCode?: string }) {
    if (!q.employeeId && !q.legalEntityId) throw new BadRequestException('Indique colaborador o empleador');
    return this.prisma.hrSupplementalRecord.findMany({
      where: {
        ...(q.employeeId ? { employeeId: q.employeeId } : { legalEntityId: q.legalEntityId, employeeId: null }),
        ...(q.itemCode ? { dataItem: { code: q.itemCode } } : {}),
      },
      include,
      orderBy: [{ dataItem: { code: 'asc' } }, { validFrom: 'desc' }],
    });
  }

  private emit(tx: Prisma.TransactionClient, r: { id: string; employeeId: string | null; legalEntityId: string | null; validFrom: Date; validTo: Date | null; updatedAt: Date }, operation: 'CREATE' | 'CANCEL' | 'UPDATE') {
    const collective = !r.employeeId;
    return this.outbox.record(tx, {
      aggregateType: collective ? 'LEGAL_ENTITY' : 'EMPLOYEE', aggregateId: (collective ? r.legalEntityId : r.employeeId)!,
      sourceType: 'SUPPLEMENTAL', sourceTable: 'HrSupplementalRecord', sourceId: r.id, operation,
      effectiveFrom: r.validFrom, effectiveTo: r.validTo, version: r.updatedAt,
    });
  }

  async create(dto: CreateHrSupplementalRecordDto, user: string | null) {
    const item = await this.prisma.payrollDataItem.findUnique({ where: { code: dto.itemCode }, include: { dataClass: true } });
    if (!item || !item.isActive) throw new BadRequestException(`Elemento ${dto.itemCode} inexistente o inactivo`);
    if (!SUPPLEMENTAL_CLASSES.includes(item.dataClass.code)) {
      throw new BadRequestException(`${item.name} (${item.dataClass.name}) no se registra como antecedente complementario: proviene de su propio módulo de Gestión de Personas`);
    }
    if (dto.validTo && dto.validTo < dto.validFrom) throw new BadRequestException('La fecha «Hasta» no puede ser anterior a «Desde»');

    // Sujeto según el alcance del elemento.
    let employeeId: string | null = null, contractId: string | null = null, legalEntityId: string | null = null, costCenterId: string | null = null;
    if (item.scope === 'CONTRACT') {
      if (!dto.contractId) throw new BadRequestException(`${item.name} es un antecedente del contrato: indique el contrato`);
      const c = await this.prisma.contract.findUnique({ where: { id: dto.contractId }, select: { employeeId: true } });
      if (!c) throw new BadRequestException('Contrato inexistente');
      if (dto.employeeId && dto.employeeId !== c.employeeId) throw new BadRequestException('El contrato no pertenece al colaborador indicado');
      employeeId = c.employeeId; contractId = dto.contractId;
    } else if (item.scope === 'EMPLOYEE') {
      if (!dto.employeeId) throw new BadRequestException(`${item.name} es un antecedente del colaborador: indíquelo`);
      employeeId = dto.employeeId;
    } else {
      if (!dto.legalEntityId) throw new BadRequestException(`${item.name} es un antecedente colectivo: indique el empleador`);
      legalEntityId = dto.legalEntityId;
      if (item.multiInstance) {
        if (!dto.costCenterId) throw new BadRequestException(`${item.name} se registra por centro de costo o establecimiento: indíquelo`);
        const cc = await this.prisma.costCenter.findUnique({ where: { id: dto.costCenterId }, select: { id: true } });
        if (!cc) throw new BadRequestException('Centro de costo inexistente');
        costCenterId = dto.costCenterId;
      }
    }
    const instanceKey = item.multiInstance ? (costCenterId ?? dto.instanceKey?.trim() ?? null) : null;
    if (item.multiInstance && !instanceKey) throw new BadRequestException(`${item.name} admite varias instancias: indique su identificación (crédito, convenio o curso)`);

    // Valor según el tipo del elemento.
    const t = item.valueType;
    const value: Prisma.HrSupplementalRecordUncheckedCreateInput = { dataItemId: item.id, validFrom: dto.validFrom, validTo: dto.validTo ?? null, employeeId, contractId, legalEntityId, costCenterId, instanceKey };
    if (t === 'DECIMAL' || t === 'INTEGER') {
      if (dto.numericValue === undefined || dto.numericValue === null) throw new BadRequestException(`${item.name} requiere un valor numérico`);
      if (t === 'INTEGER' && !Number.isInteger(dto.numericValue)) throw new BadRequestException(`${item.name} requiere un número entero`);
      if (item.minValue !== null && dto.numericValue < item.minValue.toNumber()) throw new BadRequestException(`${item.name}: el valor mínimo es ${item.minValue.toString()}`);
      value.numericValue = new Prisma.Decimal(dto.numericValue);
    } else if (t === 'TEXT') {
      if (!dto.textValue?.trim()) throw new BadRequestException(`${item.name} requiere un texto`);
      if (item.allowedValues.length && !item.allowedValues.includes(dto.textValue.trim())) throw new BadRequestException(`${item.name}: valores permitidos ${item.allowedValues.join(', ')}`);
      value.textValue = dto.textValue.trim();
    } else if (t === 'BOOLEAN') {
      if (dto.boolValue === undefined) throw new BadRequestException(`${item.name} requiere Sí o No`);
      value.boolValue = dto.boolValue;
    } else if (t === 'DATE') {
      if (!dto.dateValue) throw new BadRequestException(`${item.name} requiere una fecha`);
      value.dateValue = dto.dateValue;
    }
    // MOV-01: no se aceptan dos tramos activos del mismo elemento y sujeto que se traslapen.
    // Un cambio de valor es un término del tramo vigente (Fecha Efectiva − 1) y un tramo nuevo.
    const overlapping = await this.prisma.hrSupplementalRecord.findFirst({
      where: {
        dataItemId: item.id, status: 'ACTIVE', employeeId, contractId, legalEntityId, instanceKey,
        ...(dto.validTo ? { validFrom: { lte: dto.validTo } } : {}),
        OR: [{ validTo: null }, { validTo: { gte: dto.validFrom } }],
      },
    });
    if (overlapping) {
      const d = (x: Date | null) => (x ? x.toISOString().slice(0, 10) : 'sin término');
      throw new ConflictException(`${item.name}: ya existe un tramo activo (${d(overlapping.validFrom)} a ${d(overlapping.validTo)}) que se superpone. Para cambiar el valor, termine primero ese tramo con la Fecha Efectiva que corresponda`);
    }
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.hrSupplementalRecord.create({ data: { ...value, document: dto.document, notes: dto.notes, createdBy: user }, include });
      await this.emit(tx, created, 'CREATE');
      return created;
    });
  }

  /**
   * MOV-01: término con Fecha Efectiva (baja funcional, no anulación). El tramo se conserva y
   * deja de regir desde el día siguiente a `validTo`: lo ya aplicable se mantiene en la
   * historia (p. ej. un descuento vigente hasta noviembre que termina desde diciembre).
   * Solo acorta la vigencia; ampliarla o reabrirla exige un tramo nuevo.
   */
  async terminate(id: string, validTo: Date, reason: string, user: string | null) {
    const current = await this.prisma.hrSupplementalRecord.findUnique({ where: { id }, include });
    if (!current) throw new NotFoundException('Antecedente no encontrado');
    if (current.status !== 'ACTIVE') throw new BadRequestException('Solo se termina un antecedente activo');
    if (validTo < current.validFrom) throw new BadRequestException('El último día de vigencia no puede ser anterior al inicio del tramo');
    if (current.validTo && validTo >= current.validTo) throw new BadRequestException('El término solo puede acortar la vigencia vigente; para extenderla registre un tramo nuevo');
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.hrSupplementalRecord.update({ where: { id }, data: { validTo }, include });
      await recordMaintainerAudit(tx, {
        entity: 'HrSupplementalRecord', entityId: id, action: 'TERMINO', employeeId: current.employeeId, reason, performedBy: user ?? 'sistema',
        before: { validTo: current.validTo }, after: { validTo },
      });
      await this.emit(tx, updated, 'UPDATE');
      return updated;
    });
  }

  /** Anulación (conserva el registro): la integración retira el antecedente de las Clases de Datos. */
  async cancel(id: string, reason: string, user: string | null) {
    const current = await this.prisma.hrSupplementalRecord.findUnique({ where: { id } });
    if (!current) throw new NotFoundException('Antecedente no encontrado');
    if (current.status === 'CANCELLED') throw new BadRequestException('El antecedente ya está anulado');
    return this.prisma.$transaction(async (tx) => {
      const cancelled = await tx.hrSupplementalRecord.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledBy: user, cancelReason: reason }, include });
      await this.emit(tx, cancelled, 'CANCEL');
      return cancelled;
    });
  }
}
