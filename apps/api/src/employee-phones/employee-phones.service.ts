import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { assertPersonVisible } from '../common/security/person-visibility.js';
import { CreateEmployeePhoneDto, UpdateEmployeePhoneDto } from './dto/employee-phone.dto.js';
import { CreateCodeNameCatalogDto, UpdateCodeNameCatalogDto } from '../common/dto/code-name-catalog.dto.js';
import { effectiveOnWhere, planEffectiveChange, toDay } from '../common/effective-dating/effective-dating.js';
import { rethrowAsHttpError, rethrowDeleteConflict } from '../common/utils/prisma-error.util.js';

const include = { phoneType: true };

/** Normaliza "+56 9 1234-5678" → { countryCode: '+56', number: '912345678' }. */
function normalizePhone(countryCode: string | undefined, number: string) {
  const code = countryCode?.trim() ? `+${countryCode.replace(/[^\d]/g, '')}` : null;
  if (code !== null && !/^\+\d{1,4}$/.test(code)) throw new BadRequestException('Código de país inválido (ej. +56)');
  const digits = number.replace(/[\s\-().]/g, '');
  if (!/^\d{6,15}$/.test(digits)) throw new BadRequestException('Número telefónico inválido: debe tener entre 6 y 15 dígitos');
  return { countryCode: code, number: digits };
}

@Injectable()
export class EmployeePhonesService {
  constructor(private prisma: PrismaService, private readonly scope: EmployerScopeService) {}

  /** Historial completo, o solo lo vigente en la fecha `at` (YYYY-MM-DD). */
  async list(employeeId: string, at?: string) {
    await this.ensureEmployee(employeeId);
    return this.prisma.employeePhone.findMany({
      where: { employeeId, ...(at ? effectiveOnWhere(toDay(at)) : {}) },
      include,
      orderBy: [{ phoneTypeId: 'asc' }, { effectiveFrom: 'desc' }],
    });
  }

  async create(employeeId: string, dto: CreateEmployeePhoneDto, actor: string) {
    await this.ensureEmployee(employeeId);
    await this.ensureActiveType(dto.phoneTypeId);
    const phone = normalizePhone(dto.countryCode, dto.number);
    const period = { effectiveFrom: toDay(dto.effectiveFrom), effectiveTo: dto.effectiveTo ? toDay(dto.effectiveTo) : null };
    const { close } = planEffectiveChange(await this.siblings(employeeId, dto.phoneTypeId), period, {
      allowCloseOpen: true,
      label: 'teléfono',
    });
    return this.prisma.$transaction(async (tx) => {
      // Cambio normal de teléfono: se cierra el anterior, nunca se sobrescribe.
      if (close) {
        await tx.employeePhone.update({ where: { id: close.id }, data: { effectiveTo: close.effectiveTo, updatedBy: actor } });
      }
      return tx.employeePhone.create({
        data: { ...dto, ...phone, ...period, employeeId, createdBy: actor, updatedBy: actor },
        include,
      });
    });
  }

  /** Corrección de un registro (datos o vigencia); no cierra otros registros. */
  async update(employeeId: string, id: string, dto: UpdateEmployeePhoneDto, actor: string) {
    const current = await this.findOwned(employeeId, id);
    const phoneTypeId = dto.phoneTypeId ?? current.phoneTypeId;
    if (dto.phoneTypeId) await this.ensureActiveType(phoneTypeId);
    const phone =
      dto.number !== undefined || dto.countryCode !== undefined
        ? normalizePhone(dto.countryCode ?? current.countryCode ?? undefined, dto.number ?? current.number)
        : {};
    const period = {
      effectiveFrom: dto.effectiveFrom ? toDay(dto.effectiveFrom) : current.effectiveFrom,
      effectiveTo: dto.effectiveTo === undefined ? current.effectiveTo : dto.effectiveTo ? toDay(dto.effectiveTo) : null,
    };
    if (current.status === 'ACTIVE') {
      planEffectiveChange(await this.siblings(employeeId, phoneTypeId), { id, ...period }, { allowCloseOpen: false, label: 'teléfono' });
    }
    try {
      return await this.prisma.employeePhone.update({ where: { id }, data: { ...dto, ...phone, ...period, updatedBy: actor }, include });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  /** Anulación lógica de un registro erróneo: conserva la historia. */
  async annul(employeeId: string, id: string, actor: string) {
    await this.findOwned(employeeId, id);
    return this.prisma.employeePhone.update({ where: { id }, data: { status: 'INACTIVE', updatedBy: actor }, include });
  }

  private siblings(employeeId: string, phoneTypeId: string) {
    return this.prisma.employeePhone.findMany({
      where: { employeeId, phoneTypeId, status: 'ACTIVE' },
      select: { id: true, effectiveFrom: true, effectiveTo: true },
    });
  }

  private async findOwned(employeeId: string, id: string) {
    await this.ensureEmployee(employeeId);
    const record = await this.prisma.employeePhone.findFirst({ where: { id, employeeId } });
    if (!record) throw new NotFoundException('Teléfono no encontrado para esta persona');
    return record;
  }

  /** ACC-FIX: la persona debe existir y ser visible para el usuario (alcance por empleador, mismo criterio que la ficha). */
  private ensureEmployee(employeeId: string) {
    return assertPersonVisible(this.prisma, this.scope, employeeId);
  }

  private async ensureActiveType(phoneTypeId: string) {
    const type = await this.prisma.phoneType.findUnique({ where: { id: phoneTypeId } });
    if (!type?.isActive) throw new BadRequestException('Tipo de teléfono inexistente o inactivo');
  }

  // --- Catálogo Tipo de teléfono ---
  listTypes() {
    return this.prisma.phoneType.findMany({ orderBy: { name: 'asc' } });
  }

  async createType(dto: CreateCodeNameCatalogDto) {
    try {
      return await this.prisma.phoneType.create({ data: dto });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  async updateType(id: string, dto: UpdateCodeNameCatalogDto) {
    try {
      return await this.prisma.phoneType.update({ where: { id }, data: dto });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  async removeType(id: string) {
    try {
      return await this.prisma.phoneType.delete({ where: { id } });
    } catch (err) {
      rethrowDeleteConflict(err, 'No se puede eliminar: hay teléfonos registrados con este tipo. Desactívelo en su lugar.');
    }
  }
}
