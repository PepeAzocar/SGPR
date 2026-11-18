import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { assertPersonVisible } from '../common/security/person-visibility.js';
import { CreateEmployeeAddressDto, UpdateEmployeeAddressDto } from './dto/employee-address.dto.js';
import { CreateCodeNameCatalogDto, UpdateCodeNameCatalogDto } from '../common/dto/code-name-catalog.dto.js';
import { effectiveOnWhere, planEffectiveChange, toDay } from '../common/effective-dating/effective-dating.js';
import { rethrowAsHttpError, rethrowDeleteConflict } from '../common/utils/prisma-error.util.js';

const include = { addressType: true, country: true, region: true, commune: true };

@Injectable()
export class EmployeeAddressesService {
  constructor(private prisma: PrismaService, private readonly scope: EmployerScopeService) {}

  /** Historial completo, o solo lo vigente en la fecha `at` (YYYY-MM-DD). */
  async list(employeeId: string, at?: string) {
    await this.ensureEmployee(employeeId);
    return this.prisma.employeeAddress.findMany({
      where: { employeeId, ...(at ? effectiveOnWhere(toDay(at)) : {}) },
      include,
      orderBy: [{ addressTypeId: 'asc' }, { effectiveFrom: 'desc' }],
    });
  }

  async create(employeeId: string, dto: CreateEmployeeAddressDto, actor: string) {
    await this.ensureEmployee(employeeId);
    await this.ensureActiveType(dto.addressTypeId);
    const geo = await this.resolveGeo(dto.countryId, dto.regionId, dto.communeId);
    const period = { effectiveFrom: toDay(dto.effectiveFrom), effectiveTo: dto.effectiveTo ? toDay(dto.effectiveTo) : null };
    const { close } = planEffectiveChange(await this.siblings(employeeId, dto.addressTypeId), period, {
      allowCloseOpen: true,
      label: 'domicilio',
    });
    return this.prisma.$transaction(async (tx) => {
      // Cambio normal de domicilio: se cierra el anterior, nunca se sobrescribe.
      if (close) {
        await tx.employeeAddress.update({ where: { id: close.id }, data: { effectiveTo: close.effectiveTo, updatedBy: actor } });
      }
      return tx.employeeAddress.create({
        data: { ...dto, ...geo, ...period, employeeId, createdBy: actor, updatedBy: actor },
        include,
      });
    });
  }

  /** Corrección de un registro (datos o vigencia); no cierra otros registros. */
  async update(employeeId: string, id: string, dto: UpdateEmployeeAddressDto, actor: string) {
    const current = await this.findOwned(employeeId, id);
    const addressTypeId = dto.addressTypeId ?? current.addressTypeId;
    if (dto.addressTypeId) await this.ensureActiveType(addressTypeId);
    const touchesGeo = dto.countryId !== undefined || dto.regionId !== undefined || dto.communeId !== undefined;
    const geo = touchesGeo ? await this.resolveGeo(dto.countryId ?? current.countryId, dto.regionId, dto.communeId) : {};
    const period = {
      effectiveFrom: dto.effectiveFrom ? toDay(dto.effectiveFrom) : current.effectiveFrom,
      effectiveTo: dto.effectiveTo === undefined ? current.effectiveTo : dto.effectiveTo ? toDay(dto.effectiveTo) : null,
    };
    if (current.status === 'ACTIVE') {
      planEffectiveChange(await this.siblings(employeeId, addressTypeId), { id, ...period }, { allowCloseOpen: false, label: 'domicilio' });
    }
    try {
      return await this.prisma.employeeAddress.update({ where: { id }, data: { ...dto, ...geo, ...period, updatedBy: actor }, include });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  /** Anulación lógica de un registro erróneo: conserva la historia. */
  async annul(employeeId: string, id: string, actor: string) {
    await this.findOwned(employeeId, id);
    return this.prisma.employeeAddress.update({ where: { id }, data: { status: 'INACTIVE', updatedBy: actor }, include });
  }

  private siblings(employeeId: string, addressTypeId: string) {
    return this.prisma.employeeAddress.findMany({
      where: { employeeId, addressTypeId, status: 'ACTIVE' },
      select: { id: true, effectiveFrom: true, effectiveTo: true },
    });
  }

  private async findOwned(employeeId: string, id: string) {
    await this.ensureEmployee(employeeId);
    const record = await this.prisma.employeeAddress.findFirst({ where: { id, employeeId } });
    if (!record) throw new NotFoundException('Domicilio no encontrado para esta persona');
    return record;
  }

  /** ACC-FIX: la persona debe existir y ser visible para el usuario (alcance por empleador, mismo criterio que la ficha). */
  private ensureEmployee(employeeId: string) {
    return assertPersonVisible(this.prisma, this.scope, employeeId);
  }

  private async ensureActiveType(addressTypeId: string) {
    const type = await this.prisma.addressType.findUnique({ where: { id: addressTypeId } });
    if (!type?.isActive) throw new BadRequestException('Tipo de domicilio inexistente o inactivo');
  }

  /** Coherencia con los catálogos geográficos: comuna ∈ región ∈ país. */
  private async resolveGeo(countryId: string, regionId?: string | null, communeId?: string | null) {
    const country = await this.prisma.country.findUnique({ where: { id: countryId } });
    if (!country) throw new BadRequestException('País inexistente');
    let resolvedRegionId = regionId || null;
    if (communeId) {
      const commune = await this.prisma.commune.findUnique({ where: { id: communeId } });
      if (!commune) throw new BadRequestException('Comuna inexistente');
      if (resolvedRegionId && commune.regionId !== resolvedRegionId) {
        throw new BadRequestException('La comuna no pertenece a la región seleccionada');
      }
      resolvedRegionId = commune.regionId;
    }
    if (resolvedRegionId) {
      const region = await this.prisma.region.findUnique({ where: { id: resolvedRegionId } });
      if (!region) throw new BadRequestException('Región inexistente');
      if (region.countryId !== countryId) throw new BadRequestException('La región no pertenece al país seleccionado');
    }
    return { countryId, regionId: resolvedRegionId, communeId: communeId || null };
  }

  // --- Catálogo Tipo de domicilio ---
  listTypes() {
    return this.prisma.addressType.findMany({ orderBy: { name: 'asc' } });
  }

  async createType(dto: CreateCodeNameCatalogDto) {
    try {
      return await this.prisma.addressType.create({ data: dto });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  async updateType(id: string, dto: UpdateCodeNameCatalogDto) {
    try {
      return await this.prisma.addressType.update({ where: { id }, data: dto });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  async removeType(id: string) {
    try {
      return await this.prisma.addressType.delete({ where: { id } });
    } catch (err) {
      rethrowDeleteConflict(err, 'No se puede eliminar: hay domicilios registrados con este tipo. Desactívelo en su lugar.');
    }
  }
}
