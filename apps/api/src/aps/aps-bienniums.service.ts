import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateApsBienniumDto } from './dto/create-aps-biennium.dto.js';
import { UpdateApsBienniumDto } from './dto/update-aps-biennium.dto.js';
import { CreateApsRecognizedServiceDto } from './dto/create-aps-recognized-service.dto.js';
import { UpdateApsRecognizedServiceDto } from './dto/update-aps-recognized-service.dto.js';
import { CreateApsServiceExclusionDto } from './dto/create-aps-service-exclusion.dto.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';

const employeeSelect = { id: true, firstName: true, lastName: true, secondLastName: true, rut: true };

const include = {
  employee: { select: employeeSelect },
  recognizedServices: {
    where: { voidedAt: null },
    include: { institution: true, exclusions: { where: { voidedAt: null } } },
    orderBy: { startDate: 'asc' as const },
  },
};

// Maestro-detalle de "Control Bienal": ApsBiennium es el maestro (un bienio
// en curso o reconocido); ApsRecognizedService es el detalle (cada período de
// servicio que aporta días a ese bienio); ApsServiceExclusion es un tercer
// nivel, anidado bajo cada servicio (licencias sin goce, interrupciones que
// no cuentan). Ver docs/ley-19378-modelo-fisico.md sección 6.
// APS-01: DEPRECADO como fuente de experiencia (D-15): la carrera APS usa el módulo transversal de Bienios
// (EmployeeExperienceRecord, con certificación y aprobación segregadas). Se conserva sin borrado físico.
@Injectable()
export class ApsBienniumsService {
  constructor(private prisma: PrismaService) {}

  async create(dto: CreateApsBienniumDto) {
    try {
      return await this.prisma.apsBiennium.create({ data: dto, include });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  findAll(employeeId?: string) {
    return this.prisma.apsBiennium.findMany({
      where: { voidedAt: null, ...(employeeId ? { employeeId } : {}) },
      include,
      orderBy: [{ employeeId: 'asc' }, { bienniumNumber: 'asc' }],
    });
  }

  async findOne(id: string) {
    const biennium = await this.prisma.apsBiennium.findUnique({ where: { id }, include });
    if (!biennium || biennium.voidedAt) throw new NotFoundException('Bienio no encontrado');
    return biennium;
  }

  async update(id: string, dto: UpdateApsBienniumDto) {
    await this.findOne(id);
    try {
      return await this.prisma.apsBiennium.update({ where: { id }, data: dto, include });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  /** APS-01 (F1-04): anulación lógica con motivo. */
  async remove(id: string, reason: string, user: string) {
    const b = await this.findOne(id);
    if (b.recognizedServices.length) throw new BadRequestException('El bienio tiene servicios vigentes: anúlelos primero');
    return this.prisma.apsBiennium.update({ where: { id }, data: { voidedAt: new Date(), voidedBy: user, voidReason: reason.trim() } });
  }

  async addService(bienniumId: string, dto: CreateApsRecognizedServiceDto) {
    const biennium = await this.findOne(bienniumId);
    try {
      return await this.prisma.apsRecognizedService.create({
        data: { ...dto, employeeId: biennium.employeeId, bienniumId },
        include: { institution: true, exclusions: true },
      });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  private async getServiceOrThrow(bienniumId: string, serviceId: string) {
    const service = await this.prisma.apsRecognizedService.findUnique({ where: { id: serviceId } });
    if (!service || service.bienniumId !== bienniumId || service.voidedAt) {
      throw new NotFoundException('Servicio reconocido no encontrado en este bienio');
    }
    return service;
  }

  async updateService(bienniumId: string, serviceId: string, dto: UpdateApsRecognizedServiceDto) {
    await this.getServiceOrThrow(bienniumId, serviceId);
    try {
      return await this.prisma.apsRecognizedService.update({
        where: { id: serviceId },
        data: dto,
        include: { institution: true, exclusions: true },
      });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  async removeService(bienniumId: string, serviceId: string, reason: string, user: string) {
    await this.getServiceOrThrow(bienniumId, serviceId);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await tx.apsServiceExclusion.updateMany({ where: { serviceId, voidedAt: null }, data: { voidedAt: now, voidedBy: user, voidReason: `Anulación del servicio: ${reason.trim()}`.slice(0, 500) } });
      return tx.apsRecognizedService.update({ where: { id: serviceId }, data: { voidedAt: now, voidedBy: user, voidReason: reason.trim() } });
    });
  }

  async addExclusion(bienniumId: string, serviceId: string, dto: CreateApsServiceExclusionDto) {
    const service = await this.getServiceOrThrow(bienniumId, serviceId);
    try {
      return await this.prisma.apsServiceExclusion.create({
        data: { ...dto, employeeId: service.employeeId, serviceId },
      });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  async removeExclusion(bienniumId: string, serviceId: string, exclusionId: string, reason: string, user: string) {
    await this.getServiceOrThrow(bienniumId, serviceId);
    const exclusion = await this.prisma.apsServiceExclusion.findUnique({ where: { id: exclusionId } });
    if (!exclusion || exclusion.serviceId !== serviceId || exclusion.voidedAt) {
      throw new NotFoundException('Exclusión no encontrada en este servicio');
    }
    return this.prisma.apsServiceExclusion.update({ where: { id: exclusionId }, data: { voidedAt: new Date(), voidedBy: user, voidReason: reason.trim() } });
  }
}
