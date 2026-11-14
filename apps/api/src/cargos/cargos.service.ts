import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { CreateCargoDto } from './dto/create-cargo.dto.js';
import { UpdateCargoDto } from './dto/update-cargo.dto.js';
import { normalizeEffectiveDates } from '../common/utils/date.util.js';

type Tx = Prisma.TransactionClient;
type Kind = 'COMPETENCY' | 'EDUCATION_REQUIREMENT';
/** Referencias simples del cargo y el catálogo al que deben pertenecer. */
const SINGLE: Record<string, string> = {
  occupationalFamilyId: 'OCCUPATIONAL_FAMILY', classificationId: 'CARGO_CLASSIFICATION', responsibilityLevelId: 'RESPONSIBILITY_LEVEL',
  professionalCategoryId: 'PROFESSIONAL_CATEGORY', competencyProfileId: 'COMPETENCY_PROFILE',
};
const MULTI: Array<[keyof CreateCargoDto, Kind, string]> = [['competencyIds', 'COMPETENCY', 'competencias'], ['educationRequirementIds', 'EDUCATION_REQUIREMENT', 'requisitosFormacion']];
const LINKS = { where: {}, include: { catalogItem: { select: { id: true, code: true, name: true, status: true, catalogType: true } } }, orderBy: { createdAt: 'asc' as const } };

@Injectable()
export class CargosService {
  constructor(private prisma: PrismaService) {}

  /**
   * Cada referencia debe pertenecer a su catálogo. Una asignación NUEVA exige un elemento activo; una ya existente
   * se conserva aunque el elemento se haya desactivado después (no se pierde la historia).
   */
  private async validateRefs(db: Tx | PrismaService, dto: Partial<CreateCargoDto>, current?: Record<string, unknown> & { links?: Array<{ catalogItemId: string }> }) {
    for (const [field, type] of Object.entries(SINGLE)) {
      const id = (dto as Record<string, unknown>)[field];
      if (!id) continue;
      const it = await db.positionCatalogItem.findUnique({ where: { id: String(id) }, select: { catalogType: true, status: true, code: true } });
      if (!it || it.catalogType !== type) throw new BadRequestException(`${field}: el elemento no pertenece al catálogo correspondiente`);
      if (it.status !== 'ACTIVE' && current?.[field] !== id) throw new BadRequestException(`${field}: «${it.code}» está inactivo y no admite nuevas asignaciones`);
    }
    for (const [field, kind, label] of MULTI) {
      const ids = dto[field] as string[] | undefined;
      if (!ids) continue;
      if (new Set(ids).size !== ids.length) throw new BadRequestException(`${label}: hay elementos repetidos`);
      const items = ids.length ? await db.positionCatalogItem.findMany({ where: { id: { in: ids } }, select: { id: true, catalogType: true, status: true, code: true } }) : [];
      const had = new Set((current?.links ?? []).map((l) => l.catalogItemId));
      for (const id of ids) {
        const it = items.find((x) => x.id === id);
        if (!it || it.catalogType !== kind) throw new BadRequestException(`${label}: un elemento no pertenece al catálogo ${kind === 'COMPETENCY' ? 'Competencias' : 'Requisitos de formación'}`);
        if (it.status !== 'ACTIVE' && !had.has(id)) throw new BadRequestException(`${label}: «${it.code}» está inactivo y no admite nuevas asignaciones`);
      }
    }
  }

  /** Reemplaza las asociaciones indicadas y deja el cambio en el historial del cargo (códigos antes / después). */
  private async syncLinks(tx: Tx, cargoId: string, dto: Partial<CreateCargoDto>, user: string, isNew: boolean) {
    const changes: Record<string, { de: string[]; a: string[] }> = {};
    for (const [field, kind, label] of MULTI) {
      const ids = dto[field] as string[] | undefined;
      if (!ids) continue;
      const before = await tx.cargoCatalogItem.findMany({ where: { cargoId, kind }, include: { catalogItem: { select: { code: true } } } });
      const keep = new Set(ids);
      const remove = before.filter((b) => !keep.has(b.catalogItemId)).map((b) => b.id);
      if (remove.length) await tx.cargoCatalogItem.deleteMany({ where: { id: { in: remove } } });
      const add = ids.filter((id) => !before.some((b) => b.catalogItemId === id));
      for (const id of add) await tx.cargoCatalogItem.create({ data: { id: `cci_${randomUUID().replace(/-/g, '')}`, cargoId, catalogItemId: id, kind, createdBy: user } });
      if (!remove.length && !add.length) continue;
      const after = await tx.cargoCatalogItem.findMany({ where: { cargoId, kind }, include: { catalogItem: { select: { code: true } } } });
      changes[label] = { de: before.map((b) => b.catalogItem.code).sort(), a: after.map((b) => b.catalogItem.code).sort() };
    }
    if (Object.keys(changes).length) {
      await tx.$executeRawUnsafe(`insert into "MasterDataHistory" (id, entity, "entityId", action, changes, "performedBy") values ($1, 'Cargo', $2, $3, $4::jsonb, $5)`,
        `mdh_${randomUUID().replace(/-/g, '')}`, cargoId, 'MODIFICACION', JSON.stringify(isNew ? Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, { de: [], a: v.a }])) : changes), user);
    }
  }

  /** Respuesta con las asociaciones estructuradas (ids y elementos). */
  private shape<T extends { catalogItems?: Array<{ kind: string; catalogItemId: string; catalogItem: unknown }> }>(c: T) {
    const { catalogItems = [], ...rest } = c;
    const of = (k: Kind) => catalogItems.filter((l) => l.kind === k);
    return {
      ...rest,
      competencyIds: of('COMPETENCY').map((l) => l.catalogItemId), competencyItems: of('COMPETENCY').map((l) => l.catalogItem),
      educationRequirementIds: of('EDUCATION_REQUIREMENT').map((l) => l.catalogItemId), educationRequirementItems: of('EDUCATION_REQUIREMENT').map((l) => l.catalogItem),
    };
  }

  async create(dto: CreateCargoDto, actingUserEmail: string) {
    const { competencyIds, educationRequirementIds, ...data } = dto;
    await this.validateRefs(this.prisma, dto);
    const id = await this.prisma.$transaction(async (tx) => {
      const c = await tx.cargo.create({ data: { ...normalizeEffectiveDates(data), createdBy: actingUserEmail, updatedBy: actingUserEmail } });
      await this.syncLinks(tx, c.id, { competencyIds, educationRequirementIds }, actingUserEmail, true);
      return c.id;
    });
    return this.findOne(id);
  }

  async findAll() {
    return (await this.prisma.cargo.findMany({ orderBy: { name: 'asc' }, include: { catalogItems: LINKS } })).map((c) => this.shape(c));
  }

  async findOne(id: string) {
    const entity = await this.prisma.cargo.findUnique({ where: { id }, include: { catalogItems: LINKS } });
    if (!entity) throw new NotFoundException('Cargo no encontrado');
    return this.shape(entity);
  }

  async update(id: string, dto: UpdateCargoDto, actingUserEmail: string) {
    const cur = await this.prisma.cargo.findUnique({ where: { id }, include: { catalogItems: { select: { catalogItemId: true } } } });
    if (!cur) throw new NotFoundException('Cargo no encontrado');
    const { competencyIds, educationRequirementIds, ...data } = dto;
    await this.validateRefs(this.prisma, dto, { ...cur, links: cur.catalogItems });
    await this.prisma.$transaction(async (tx) => {
      if (Object.keys(data).length) await tx.cargo.update({ where: { id }, data: { ...normalizeEffectiveDates(data), updatedBy: actingUserEmail } });
      await this.syncLinks(tx, id, { competencyIds, educationRequirementIds }, actingUserEmail, false);
    });
    return this.findOne(id);
  }

  async remove(id: string) {
    await this.findOne(id);
    try {
      return await this.prisma.cargo.delete({ where: { id } });
    } catch {
      throw new ConflictException('No se puede eliminar: el cargo tiene posiciones, contratos o asignaciones asociadas (históricas o vigentes). Desactívelo.');
    }
  }
}
