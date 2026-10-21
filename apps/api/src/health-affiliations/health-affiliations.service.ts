import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { closingDayFor } from '../integration/closing-day.js';
import { CreateHealthAffiliationDto } from './dto/create-health-affiliation.dto.js';
import { UpdateHealthAffiliationDto } from './dto/update-health-affiliation.dto.js';

@Injectable()
export class HealthAffiliationsService {
  constructor(
    private prisma: PrismaService,
    private outbox: IntegrationOutboxService,
  ) {}

  /** Evento de integración (B5) en la misma transacción que el cambio. */
  private emit(tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0], row: { id: string; employeeId: string; effectiveFrom: Date; effectiveTo: Date | null; updatedAt?: Date }, operation: 'CREATE' | 'UPDATE' | 'DELETE', from?: Date) {
    return this.outbox.record(tx, {
      aggregateId: row.employeeId, sourceType: 'HEALTH_AFFILIATION', sourceTable: 'HealthAffiliation', sourceId: row.id, operation,
      effectiveFrom: from && from < row.effectiveFrom ? from : row.effectiveFrom, effectiveTo: row.effectiveTo, version: row.updatedAt ?? null,
    });
  }

  async create(dto: CreateHealthAffiliationDto) {
    return this.prisma.$transaction(async (tx) => {
      const previous = await tx.healthAffiliation.findMany({ where: { employeeId: dto.employeeId, status: 'ACTIVE', effectiveTo: null } });
      for (const p of previous) {
        await tx.healthAffiliation.update({ where: { id: p.id }, data: { status: 'FINISHED', effectiveTo: closingDayFor(p.effectiveFrom, dto.effectiveFrom) } });
        await this.emit(tx, { ...p, effectiveTo: closingDayFor(p.effectiveFrom, dto.effectiveFrom) }, 'UPDATE');
      }

      const created = await tx.healthAffiliation.create({ data: dto });
      await this.emit(tx, created, 'CREATE');
      return created;
    });
  }

  findAll(employeeId?: string) {
    return this.prisma.healthAffiliation.findMany({
      where: { employeeId },
      include: { healthInstitution: true },
      orderBy: { effectiveFrom: 'desc' },
    });
  }

  async findOne(id: string) {
    const record = await this.prisma.healthAffiliation.findUnique({
      where: { id },
      include: { healthInstitution: true },
    });
    if (!record) throw new NotFoundException('Afiliación de salud no encontrada');
    return record;
  }

  async update(id: string, dto: UpdateHealthAffiliationDto) {
    const current = await this.findOne(id);
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.healthAffiliation.update({ where: { id }, data: dto });
      await this.emit(tx, updated, 'UPDATE', current.effectiveFrom);
      return updated;
    });
  }

  async remove(id: string) {
    const current = await this.findOne(id);
    return this.prisma.$transaction(async (tx) => {
      await this.emit(tx, current, 'DELETE');
      return tx.healthAffiliation.delete({ where: { id } });
    });
  }
}
