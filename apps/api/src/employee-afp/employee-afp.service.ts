import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { closingDayFor } from '../integration/closing-day.js';
import { CreateEmployeeAfpDto } from './dto/create-employee-afp.dto.js';
import { UpdateEmployeeAfpDto } from './dto/update-employee-afp.dto.js';

@Injectable()
export class EmployeeAfpService {
  constructor(
    private prisma: PrismaService,
    private outbox: IntegrationOutboxService,
  ) {}

  /** Evento de integración (B5) en la misma transacción que el cambio. */
  private emit(tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0], row: { id: string; employeeId: string; effectiveFrom: Date; effectiveTo: Date | null; updatedAt?: Date }, operation: 'CREATE' | 'UPDATE' | 'DELETE', from?: Date) {
    return this.outbox.record(tx, {
      aggregateId: row.employeeId, sourceType: 'EMPLOYEE_AFP', sourceTable: 'EmployeeAfp', sourceId: row.id, operation,
      effectiveFrom: from && from < row.effectiveFrom ? from : row.effectiveFrom, effectiveTo: row.effectiveTo, version: row.updatedAt ?? null,
    });
  }

  async create(dto: CreateEmployeeAfpDto) {
    return this.prisma.$transaction(async (tx) => {
      // Cierra la afiliación vigente anterior (si existe) en la fecha en que
      // comienza a regir la nueva, en vez de sobrescribirla.
      // La vigencia anterior termina el día previo al inicio de la nueva (convención de
      // vigencias); si la nueva parte el mismo día, se conserva el criterio previo.
      const previous = await tx.employeeAfp.findMany({ where: { employeeId: dto.employeeId, status: 'ACTIVE', effectiveTo: null } });
      for (const p of previous) {
        await tx.employeeAfp.update({ where: { id: p.id }, data: { status: 'FINISHED', effectiveTo: closingDayFor(p.effectiveFrom, dto.effectiveFrom) } });
        await this.emit(tx, { ...p, effectiveTo: closingDayFor(p.effectiveFrom, dto.effectiveFrom) }, 'UPDATE');
      }

      const created = await tx.employeeAfp.create({ data: dto });
      await this.emit(tx, created, 'CREATE');
      return created;
    });
  }

  findAll(employeeId?: string) {
    return this.prisma.employeeAfp.findMany({
      where: { employeeId },
      include: { afp: true },
      orderBy: { effectiveFrom: 'desc' },
    });
  }

  async findOne(id: string) {
    const record = await this.prisma.employeeAfp.findUnique({ where: { id }, include: { afp: true } });
    if (!record) throw new NotFoundException('Afiliación AFP no encontrada');
    return record;
  }

  async update(id: string, dto: UpdateEmployeeAfpDto) {
    const current = await this.findOne(id);
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.employeeAfp.update({ where: { id }, data: dto });
      await this.emit(tx, updated, 'UPDATE', current.effectiveFrom);
      return updated;
    });
  }

  async remove(id: string) {
    const current = await this.findOne(id);
    return this.prisma.$transaction(async (tx) => {
      await this.emit(tx, current, 'DELETE');
      return tx.employeeAfp.delete({ where: { id } });
    });
  }
}
