import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreatePayrollConceptDto } from './dto/create-payroll-concept.dto.js';
import { UpdatePayrollConceptDto } from './dto/update-payroll-concept.dto.js';

const include = { laborRegimes: { include: { laborRegime: true } } };

@Injectable()
export class PayrollConceptsService {
  constructor(private prisma: PrismaService) {}

  create(dto: CreatePayrollConceptDto, actingUserEmail: string) {
    const { laborRegimeIds = [], effectiveFrom, effectiveTo, ...data } = dto;
    return this.prisma.payrollConcept.create({
      data: {
        ...data,
        createdBy: actingUserEmail,
        updatedBy: actingUserEmail,
        effectiveFrom: effectiveFrom ? new Date(effectiveFrom) : undefined,
        effectiveTo: effectiveTo ? new Date(effectiveTo) : undefined,
        laborRegimes: { create: laborRegimeIds.map((laborRegimeId) => ({ laborRegimeId })) },
      },
      include,
    });
  }

  findAll() {
    return this.prisma.payrollConcept.findMany({ include, orderBy: { code: 'asc' } });
  }

  async findOne(id: string) {
    const concept = await this.prisma.payrollConcept.findUnique({ where: { id }, include });
    if (!concept) throw new NotFoundException('Concepto de remuneración no encontrado');
    return concept;
  }

  async update(id: string, dto: UpdatePayrollConceptDto, actingUserEmail: string) {
    await this.findOne(id);
    const { laborRegimeIds, effectiveFrom, effectiveTo, ...data } = dto;
    return this.prisma.$transaction(async (tx) => {
      if (laborRegimeIds) {
        await tx.payrollConceptLaborRegime.deleteMany({ where: { conceptId: id } });
      }
      return tx.payrollConcept.update({
        where: { id },
        data: {
          ...data,
          updatedBy: actingUserEmail,
          ...(effectiveFrom !== undefined ? { effectiveFrom: effectiveFrom ? new Date(effectiveFrom) : null } : {}),
          ...(effectiveTo !== undefined ? { effectiveTo: effectiveTo ? new Date(effectiveTo) : null } : {}),
          ...(laborRegimeIds ? { laborRegimes: { create: laborRegimeIds.map((laborRegimeId) => ({ laborRegimeId })) } } : {}),
        },
        include,
      });
    });
  }

  async remove(id: string) {
    await this.findOne(id);
    return this.prisma.payrollConcept.update({ where: { id }, data: { isActive: false } });
  }
}
