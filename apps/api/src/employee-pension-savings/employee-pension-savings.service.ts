import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { closingDayFor } from '../integration/closing-day.js';
import { CreateEmployeePensionSavingDto } from './dto/create-employee-pension-saving.dto.js';
import { UpdateEmployeePensionSavingDto } from './dto/update-employee-pension-saving.dto.js';

@Injectable()
export class EmployeePensionSavingsService {
  constructor(
    private prisma: PrismaService,
    private outbox: IntegrationOutboxService,
  ) {}

  /** Evento de integración (B5) en la misma transacción que el cambio. */
  private emit(tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0], row: { id: string; employeeId: string; effectiveFrom: Date; effectiveTo: Date | null; updatedAt?: Date }, operation: 'CREATE' | 'UPDATE' | 'DELETE', from?: Date) {
    return this.outbox.record(tx, {
      aggregateId: row.employeeId, sourceType: 'PENSION_SAVING', sourceTable: 'EmployeePensionSaving', sourceId: row.id, operation,
      effectiveFrom: from && from < row.effectiveFrom ? from : row.effectiveFrom, effectiveTo: row.effectiveTo, version: row.updatedAt ?? null,
    });
  }

  async create(dto: CreateEmployeePensionSavingDto) {
    return this.prisma.$transaction(async (tx) => {
      // Solo cierra la vigencia anterior del MISMO tipo de producto: un empleado
      // puede tener varios productos voluntarios distintos activos a la vez
      // (ej. APV y Cuenta 2 simultáneamente).
      const previous = await tx.employeePensionSaving.findMany({
        where: { employeeId: dto.employeeId, productType: dto.productType, status: 'ACTIVE', effectiveTo: null },
      });
      for (const p of previous) {
        await tx.employeePensionSaving.update({ where: { id: p.id }, data: { status: 'FINISHED', effectiveTo: closingDayFor(p.effectiveFrom, dto.effectiveFrom) } });
        await this.emit(tx, { ...p, effectiveTo: closingDayFor(p.effectiveFrom, dto.effectiveFrom) }, 'UPDATE');
      }

      const created = await tx.employeePensionSaving.create({ data: dto });
      await this.emit(tx, created, 'CREATE');
      return created;
    });
  }

  findAll(employeeId?: string) {
    return this.prisma.employeePensionSaving.findMany({
      where: { employeeId },
      include: { institution: true },
      orderBy: { effectiveFrom: 'desc' },
    });
  }

  async findOne(id: string) {
    const record = await this.prisma.employeePensionSaving.findUnique({
      where: { id },
      include: { institution: true },
    });
    if (!record) throw new NotFoundException('Producto de ahorro previsional no encontrado');
    return record;
  }

  async update(id: string, dto: UpdateEmployeePensionSavingDto) {
    const current = await this.findOne(id);
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.employeePensionSaving.update({ where: { id }, data: dto });
      await this.emit(tx, updated, 'UPDATE', current.effectiveFrom);
      return updated;
    });
  }

  async remove(id: string) {
    const current = await this.findOne(id);
    return this.prisma.$transaction(async (tx) => {
      await this.emit(tx, current, 'DELETE');
      return tx.employeePensionSaving.delete({ where: { id } });
    });
  }
}
