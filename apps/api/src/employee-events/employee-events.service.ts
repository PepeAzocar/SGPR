import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateEmployeeEventDto } from './dto/create-employee-event.dto.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { canonicalNumber, dayOf, EVENT_CONTRACT_FIELDS } from '../payroll-data/timeline.js';
import { assertEventReasonUsable } from './event-validation.js';

const include = {
  employee: true,
  eventType: true,
  eventReason: true,
  laborRegime: true,
  changes: true,
  contract: { select: { id: true, contractNumber: true, staffCategoryId: true } },
} as const;

export interface EmployeeEventFilters {
  employeeId?: string;
  year?: number;
  month?: number;
  eventTypeId?: string;
  status?: string;
  payrollRelevant?: boolean;
  retroactive?: boolean;
}

@Injectable()
export class EmployeeEventsService {
  constructor(
    private prisma: PrismaService,
    private outbox: IntegrationOutboxService,
  ) {}

  /**
   * Contrato al que se aplica el evento: el indicado, o el único contrato activo
   * del colaborador vigente a la fecha del evento. Con contratos simultáneos (D10,
   * estamentos distintos) un cambio contractual exige indicar el contrato.
   */
  private async targetContract(dto: CreateEmployeeEventDto, contractual: boolean) {
    if (dto.contractId) {
      const c = await this.prisma.contract.findUnique({ where: { id: dto.contractId } });
      if (!c || c.employeeId !== dto.employeeId) throw new BadRequestException('El contrato indicado no pertenece al colaborador');
      return c;
    }
    const day = new Date(`${dayOf(new Date(dto.effectiveDate))}T00:00:00.000Z`);
    const covering = await this.prisma.contract.findMany({
      where: { employeeId: dto.employeeId, isActive: true, startDate: { lte: day }, OR: [{ endDate: null }, { endDate: { gte: day } }] },
      orderBy: { startDate: 'desc' },
    });
    if (covering.length > 1 && contractual) {
      throw new BadRequestException('El colaborador tiene más de un contrato vigente a esa fecha: indique a qué contrato se aplica el cambio');
    }
    if (covering.length) return covering[0];
    if (contractual) throw new BadRequestException('El colaborador no tiene un contrato vigente a la fecha del cambio');
    return this.prisma.contract.findFirst({ where: { employeeId: dto.employeeId, isActive: true }, orderBy: { startDate: 'desc' } });
  }

  async create(dto: CreateEmployeeEventDto, actingUserEmail?: string) {
    const employee = await this.prisma.employee.findUnique({ where: { id: dto.employeeId } });
    if (!employee) throw new NotFoundException('Colaborador no encontrado');

    const eventType = await this.prisma.eventType.findUnique({ where: { id: dto.eventTypeId } });
    const eventReason = await this.prisma.eventReason.findUnique({ where: { id: dto.eventReasonId } });
    // MOV-01: evento y motivo activos, relacionados y vigentes a la Fecha Efectiva.
    assertEventReasonUsable(eventType, eventReason, dto.effectiveDate);
    if (!eventType || !eventReason) throw new BadRequestException('Tipo de evento no válido');

    // Un cambio de régimen jurídico es un nuevo contrato (D3/D10), no un evento que
    // reescriba el contrato vigente.
    if (dto.changes?.some((c) => c.fieldCode === 'LABOR_REGIME')) {
      throw new BadRequestException('Un cambio de régimen jurídico requiere un nuevo contrato; no se aplica como evento sobre el contrato vigente');
    }
    const contractual = (dto.changes ?? []).filter((c) => c.fieldCode in EVENT_CONTRACT_FIELDS);
    for (const c of contractual) {
      const n = canonicalNumber(c.newValue);
      const valid = n !== null && !n.startsWith('-') && (c.fieldCode !== 'WEEKLY_HOURS' || (!n.includes('.') && Number(n) >= 1 && Number(n) <= 168));
      if (!valid) throw new BadRequestException(c.fieldCode === 'WEEKLY_HOURS' ? 'Las horas semanales deben ser un entero entre 1 y 168' : 'El sueldo base debe ser un número no negativo');
    }
    const currentContract = await this.targetContract(dto, contractual.length > 0);

    const sequenceNumber = (await this.prisma.employeeEvent.count({ where: { employeeId: dto.employeeId } })) + 1;
    const retroactive = await this.isRetroactive(dto.effectiveDate);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const event = await tx.employeeEvent.create({
          data: {
            employeeId: dto.employeeId,
            effectiveDate: dto.effectiveDate,
            sequenceNumber,
            eventTypeId: dto.eventTypeId,
            eventReasonId: dto.eventReasonId,
            description: dto.description,
            documentReference: dto.documentReference,
            laborRegimeId: currentContract?.laborRegimeId ?? null,
            contractId: currentContract?.id ?? null,
            payrollRelevant: eventType.payrollRelevant,
            retroactive,
            createdBy: actingUserEmail,
            changes: dto.changes?.length ? { create: dto.changes.map((c) => ({ ...c })) } : undefined,
          },
          include,
        });

        // B4: los cambios contractuales (sueldo base, jornada) ya no sobrescriben el
        // Contrato. Rigen desde la fecha efectiva del evento como información con
        // vigencia en las Clases de Datos (CTR); anular el evento restituye el valor
        // previo. B5: la integración la realiza el procesador desde el outbox.
        await this.outbox.record(tx, {
          aggregateId: dto.employeeId, sourceType: 'EMPLOYEE_EVENT', sourceTable: 'EmployeeEvent', sourceId: event.id, operation: 'CREATE',
          effectiveFrom: event.effectiveDate, version: event.createdAt, recordedBy: actingUserEmail,
          payload: { fields: (dto.changes ?? []).map((c) => c.fieldCode), contractId: event.contractId },
        });
        return event;
      });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  private async isRetroactive(effectiveDate: Date): Promise<boolean> {
    const lastProcessed = await this.prisma.payrollPeriod.findFirst({
      where: { status: { in: ['CALCULATED', 'CLOSED', 'PAID'] } },
      orderBy: [{ year: 'desc' }, { month: 'desc' }],
    });
    if (!lastProcessed) return false;
    const periodEnd = new Date(Date.UTC(lastProcessed.year, lastProcessed.month, 0, 23, 59, 59));
    return effectiveDate.getTime() <= periodEnd.getTime();
  }

  findAll(filters: EmployeeEventFilters) {
    const where: Record<string, unknown> = {};
    if (filters.employeeId) where.employeeId = filters.employeeId;
    if (filters.eventTypeId) where.eventTypeId = filters.eventTypeId;
    if (filters.status) where.status = filters.status;
    if (filters.payrollRelevant != null) where.payrollRelevant = filters.payrollRelevant;
    if (filters.retroactive != null) where.retroactive = filters.retroactive;
    if (filters.year != null) {
      const startMonth = filters.month ?? 1;
      const endMonth = filters.month ?? 12;
      where.effectiveDate = {
        gte: new Date(Date.UTC(filters.year, startMonth - 1, 1)),
        lt: new Date(Date.UTC(filters.year, endMonth, 1)),
      };
    }
    return this.prisma.employeeEvent.findMany({ where, include, orderBy: { effectiveDate: 'desc' } });
  }

  async findOne(id: string) {
    const event = await this.prisma.employeeEvent.findUnique({ where: { id }, include });
    if (!event) throw new NotFoundException('Movimiento no encontrado');
    return event;
  }

  async cancel(id: string, actingUserEmail?: string) {
    const event = await this.findOne(id);
    if (event.status === 'CANCELLED') return event;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const cancelled = await tx.employeeEvent.update({ where: { id }, data: { status: 'CANCELLED' }, include });
        await this.outbox.record(tx, {
          aggregateId: event.employeeId, sourceType: 'EMPLOYEE_EVENT', sourceTable: 'EmployeeEvent', sourceId: id, operation: 'CANCEL',
          effectiveFrom: event.effectiveDate, version: 'cancel', recordedBy: actingUserEmail,
        });
        return cancelled;
      });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }
}
