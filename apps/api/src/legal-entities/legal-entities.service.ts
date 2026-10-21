import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateLegalEntityDto } from './dto/create-legal-entity.dto.js';
import { UpdateLegalEntityDto } from './dto/update-legal-entity.dto.js';
import { normalizeEffectiveDates } from '../common/utils/date.util.js';
import { PayrollDataLoaderService } from '../payroll-data/payroll-data-loader.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';

@Injectable()
export class LegalEntitiesService {
  constructor(
    private prisma: PrismaService,
    private payrollData: PayrollDataLoaderService,
    private outbox: IntegrationOutboxService,
  ) {}

  create(dto: CreateLegalEntityDto, actingUserEmail: string) {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.legalEntity.create({
        data: { ...normalizeEffectiveDates(dto), createdBy: actingUserEmail, updatedBy: actingUserEmail },
      });
      await this.outbox.record(tx, this.event(created, 'CREATE', actingUserEmail));
      return created;
    });
  }

  /** Evento de integración del empleador (B5): agregado LEGAL_ENTITY (clase EMP). */
  private event(le: { id: string; effectiveFrom: Date; effectiveTo: Date | null; updatedAt?: Date }, operation: 'CREATE' | 'UPDATE' | 'DELETE', user?: string) {
    return {
      aggregateType: 'LEGAL_ENTITY' as const, aggregateId: le.id, sourceType: 'LEGAL_ENTITY' as const, sourceTable: 'LegalEntity', sourceId: le.id,
      operation, effectiveFrom: le.effectiveFrom, effectiveTo: le.effectiveTo, version: le.updatedAt ?? null, recordedBy: user ?? null,
    };
  }

  findAll() {
    return this.prisma.legalEntity.findMany({ orderBy: { name: 'asc' } });
  }

  async findOne(id: string) {
    const entity = await this.prisma.legalEntity.findUnique({ where: { id } });
    if (!entity) throw new NotFoundException('Entidad legal no encontrada');
    return entity;
  }

  async update(id: string, dto: UpdateLegalEntityDto, actingUserEmail: string) {
    await this.findOne(id);
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.legalEntity.update({
        where: { id },
        data: { ...normalizeEffectiveDates(dto), updatedBy: actingUserEmail },
      });
      await this.outbox.record(tx, this.event(updated, 'UPDATE', actingUserEmail));
      return updated;
    });
  }

  async remove(id: string) {
    await this.findOne(id);
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.outbox.record(tx, this.event(await tx.legalEntity.findUniqueOrThrow({ where: { id } }), 'DELETE'));
        await this.payrollData.purgeDerived(tx, { legalEntityId: id });
        return tx.legalEntity.delete({ where: { id } });
      });
    } catch {
      throw new ConflictException('No se puede eliminar: tiene unidades de negocio o centros de costo asociados');
    }
  }
}
