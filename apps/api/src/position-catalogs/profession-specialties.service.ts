import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { dayOfDate } from '../common/utils/date-only.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';
import { linkErrors, type ItemRef, type LinkRef } from './profession-specialty.rules.js';
import type { ProfessionSpecialtyDto, UpdateProfessionSpecialtyDto } from './dto/profession-specialty.dto.js';

const DAY = (s: string) => new Date(`${s}T00:00:00Z`);
const ITEM = { id: true, catalogType: true, code: true, name: true, status: true, effectiveFrom: true, effectiveTo: true, attributes: true } as const;

/**
 * PROF-ESP-01 — Asociaciones profesión ↔ especialidad (muchos a muchos) sobre los mantenedores existentes de
 * Profesiones y Especialidades: alta, modificación de vigencia/estado/observación y desactivación (no se eliminan).
 * El historial lo escribe la base (MasterDataHistory, entidad «ProfessionSpecialty»).
 */
@Injectable()
export class ProfessionSpecialtiesService {
  constructor(private readonly prisma: PrismaService) {}

  list(q: { professionId?: string; specialtyId?: string; status?: string; on?: string }) {
    const on = q.on ? DAY(q.on) : null;
    return this.prisma.professionSpecialty.findMany({
      where: { ...(q.professionId ? { professionId: q.professionId } : {}), ...(q.specialtyId ? { specialtyId: q.specialtyId } : {}),
        ...(q.status ? { status: q.status as 'ACTIVE' | 'INACTIVE' } : {}),
        ...(on ? { effectiveFrom: { lte: on }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: on } }] } : {}) },
      include: { profession: { select: { id: true, code: true, name: true, status: true } }, specialty: { select: { id: true, code: true, name: true, status: true, attributes: true, parentId: true } } },
      orderBy: [{ status: 'asc' }, { effectiveFrom: 'asc' }],
    });
  }

  private async check(link: LinkRef, activating: boolean) {
    const [profession, specialty, others] = await Promise.all([
      this.prisma.positionCatalogItem.findUnique({ where: { id: link.professionId }, select: ITEM }),
      this.prisma.positionCatalogItem.findUnique({ where: { id: link.specialtyId }, select: ITEM }),
      this.prisma.professionSpecialty.findMany({ where: { specialtyId: link.specialtyId }, select: { id: true, professionId: true, specialtyId: true, status: true, effectiveFrom: true, effectiveTo: true, profession: { select: { name: true } } } }),
    ]);
    const names = new Map(others.map((o) => [o.professionId, o.profession.name]));
    const errors = linkErrors({ link, others, profession: profession as ItemRef | null, specialty: specialty as ItemRef | null, activating, professionName: (id) => names.get(id) ?? id });
    if (errors.length) throw new BadRequestException(errors.join('; '));
  }

  private async write<T>(user: string, fn: (tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0]) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`select set_config('gpr.org_user', $1, true)`, user);
        return fn(tx);
      });
    } catch (err) { if (err instanceof BadRequestException || err instanceof NotFoundException) throw err; rethrowAsHttpError(err); }
  }

  async create(dto: ProfessionSpecialtyDto, user: string) {
    const link: LinkRef = { professionId: dto.professionId, specialtyId: dto.specialtyId, status: dto.status ?? 'ACTIVE', effectiveFrom: dto.effectiveFrom, effectiveTo: dto.effectiveTo ?? null };
    await this.check(link, link.status === 'ACTIVE');
    return this.write(user, (tx) => tx.professionSpecialty.create({ data: { professionId: dto.professionId, specialtyId: dto.specialtyId, status: link.status as 'ACTIVE' | 'INACTIVE',
      effectiveFrom: DAY(dto.effectiveFrom), effectiveTo: dto.effectiveTo ? DAY(dto.effectiveTo) : null, notes: dto.notes?.trim() || null, createdBy: user, updatedBy: user } }));
  }

  async update(id: string, dto: UpdateProfessionSpecialtyDto, user: string) {
    const cur = await this.prisma.professionSpecialty.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Asociación no encontrada');
    const link: LinkRef = { id, professionId: cur.professionId, specialtyId: cur.specialtyId, status: dto.status ?? cur.status,
      effectiveFrom: dto.effectiveFrom ?? cur.effectiveFrom, effectiveTo: dto.effectiveTo !== undefined ? dto.effectiveTo || null : cur.effectiveTo };
    await this.check(link, link.status === 'ACTIVE' && cur.status !== 'ACTIVE');
    return this.write(user, (tx) => tx.professionSpecialty.update({ where: { id }, data: { ...(dto.status ? { status: dto.status } : {}), ...(dto.effectiveFrom ? { effectiveFrom: DAY(dto.effectiveFrom) } : {}),
      ...(dto.effectiveTo !== undefined ? { effectiveTo: dto.effectiveTo ? DAY(dto.effectiveTo) : null } : {}), ...(dto.notes !== undefined ? { notes: dto.notes?.trim() || null } : {}), updatedBy: user } }));
  }

  /** Desactivación: estado inactivo y cierre de la vigencia a la fecha (o al inicio, si la asociación aún no comenzaba). */
  async deactivate(id: string, user: string) {
    const cur = await this.prisma.professionSpecialty.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Asociación no encontrada');
    const today = dayOfDate(new Date()), from = dayOfDate(cur.effectiveFrom);
    return this.update(id, { status: 'INACTIVE', effectiveTo: from > today ? from : today }, user);
  }
}
