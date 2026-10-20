import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateStaffCategoryDto } from './dto/create-staff-category.dto.js';
import { UpdateStaffCategoryDto } from './dto/update-staff-category.dto.js';
import { rethrowAsHttpError, rethrowDeleteConflict } from '../common/utils/prisma-error.util.js';
import { assertValidRange } from '../common/effective-dating/effective-dating.js';

const include = { laborRegime: true, _count: { select: { contracts: true } } };

/**
 * Estamentos por régimen jurídico (D10). El estamento agrupa los contratos que
 * no pueden traslaparse para un mismo colaborador.
 */
@Injectable()
export class StaffCategoriesService {
  constructor(private prisma: PrismaService) {}

  async create(dto: CreateStaffCategoryDto, createdBy?: string) {
    if (dto.effectiveFrom) assertValidRange(dto.effectiveFrom, dto.effectiveTo ?? null);
    try {
      return await this.prisma.staffCategory.create({ data: { ...dto, createdBy }, include });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  findAll(laborRegimeId?: string) {
    return this.prisma.staffCategory.findMany({
      where: laborRegimeId ? { laborRegimeId } : undefined,
      include,
      orderBy: [{ laborRegime: { name: 'asc' } }, { name: 'asc' }],
    });
  }

  async findOne(id: string) {
    const category = await this.prisma.staffCategory.findUnique({ where: { id }, include });
    if (!category) throw new NotFoundException('Estamento no encontrado');
    return category;
  }

  async update(id: string, dto: UpdateStaffCategoryDto, updatedBy?: string) {
    const current = await this.findOne(id);
    // Cambiar el régimen dejaría contratos con un estamento de otro régimen.
    if (dto.laborRegimeId && dto.laborRegimeId !== current.laborRegimeId && current._count.contracts > 0) {
      throw new ConflictException('No se puede cambiar el régimen jurídico de un estamento que tiene contratos');
    }
    const from = dto.effectiveFrom ?? current.effectiveFrom;
    const to = dto.effectiveTo !== undefined ? dto.effectiveTo : current.effectiveTo;
    if (from) assertValidRange(from, to ?? null);
    else if (to) throw new BadRequestException('Indique la fecha "vigente desde" antes de la fecha "vigente hasta"');
    try {
      return await this.prisma.staffCategory.update({ where: { id }, data: { ...dto, updatedBy }, include });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  async remove(id: string) {
    await this.findOne(id);
    try {
      return await this.prisma.staffCategory.delete({ where: { id } });
    } catch (err) {
      rethrowDeleteConflict(err, 'No se puede eliminar: hay contratos asociados a este estamento');
    }
  }
}
