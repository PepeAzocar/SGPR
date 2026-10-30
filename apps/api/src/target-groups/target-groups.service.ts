import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { DataClassReader } from '../payroll-data/data-class-reader.service.js';
import { criteriaItems, DERIVED_ATTRIBUTES, evaluateGroup, validateCriteria, type CriterionNode } from './criteria.js';
import { loadAttributeCatalog, resolveAttributes, type MasterCache } from './group-attributes.js';

const day = (d: Date | string) => (typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10));
const dateOf = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00.000Z`);
const include = { versions: { orderBy: { version: 'desc' as const } }, formulas: { select: { id: true, version: true, status: true, concept: { select: { code: true, name: true } } } } };

export interface GroupVersionInput { effectiveFrom: string; effectiveTo?: string | null; include: CriterionNode; exclude?: CriterionNode | null; notes?: string | null }

/**
 * Grupos objetivo: criterios sobre Clases de Datos (sin SQL), versionados con vigencia. Una sola
 * versión activa por grupo; al activar, la anterior rige hasta el día previo. La previsualización
 * evalúa los contratos con sus antecedentes vigentes a la fecha y explica cada resultado.
 */
@Injectable()
export class TargetGroupsService {
  constructor(private readonly prisma: PrismaService, private readonly reader: DataClassReader) {}

  list() {
    return this.prisma.payrollTargetGroup.findMany({ include, orderBy: { code: 'asc' } });
  }

  async get(id: string) {
    const g = await this.prisma.payrollTargetGroup.findUnique({ where: { id }, include });
    if (!g) throw new NotFoundException('Grupo objetivo no encontrado');
    return g;
  }

  /** Catálogo de elementos seleccionables (Clases de Datos activas + atributos derivados). */
  async catalog() {
    const items = await this.prisma.payrollDataItem.findMany({
      where: { isActive: true }, orderBy: [{ dataClass: { sortOrder: 'asc' } }, { code: 'asc' }],
      select: { code: true, name: true, valueType: true, scope: true, storage: true, multiInstance: true, referenceEntity: true, allowedValues: true, dataClass: { select: { code: true, name: true } } },
    });
    return {
      items: items.map((i) => ({ code: i.code, name: i.name, valueType: i.valueType, scope: i.scope, multiInstance: i.multiInstance, referenceEntity: i.referenceEntity, allowedValues: i.allowedValues, dataClass: i.dataClass.code, dataClassName: i.dataClass.name, derived: false }))
        .filter((i) => !(i.code === 'HAB.NOVEDAD' || i.code === 'DES.NOVEDAD')),
      derived: Object.entries(DERIVED_ATTRIBUTES).map(([code, d]) => ({ code, name: d.name, valueType: d.valueType, from: d.from, dataClass: 'DER', dataClassName: 'Atributos derivados', derived: true })),
      operators: ['=', '!=', '>', '<', '>=', '<=', 'ENTRE', 'EN', 'NO EN', 'EXISTE', 'NO EXISTE'],
    };
  }

  async create(dto: { code: string; name: string; description?: string }, user?: string) {
    if (!/^[A-Z0-9_]{2,40}$/.test(dto.code ?? '')) throw new BadRequestException('Código: 2 a 40 caracteres en mayúsculas, números o guion bajo');
    if (!dto.name?.trim()) throw new BadRequestException('Indique el nombre del grupo');
    if (await this.prisma.payrollTargetGroup.findUnique({ where: { code: dto.code } })) throw new BadRequestException(`Ya existe el grupo ${dto.code}`);
    return this.prisma.payrollTargetGroup.create({ data: { code: dto.code, name: dto.name.trim(), description: dto.description ?? null, createdBy: user ?? null }, include });
  }

  async update(id: string, dto: { name?: string; description?: string; isActive?: boolean }) {
    await this.get(id);
    if (dto.isActive === false) {
      const used = await this.prisma.payrollFormula.count({ where: { targetGroupId: id, status: 'ACTIVE' } });
      if (used) throw new BadRequestException(`El grupo lo usan ${used} versión(es) de fórmula activas: desactívelas o cámbielas antes`);
    }
    return this.prisma.payrollTargetGroup.update({ where: { id }, data: { name: dto.name, description: dto.description, isActive: dto.isActive }, include });
  }

  private async validate(v: GroupVersionInput) {
    const { types } = await loadAttributeCatalog(this.prisma);
    if (!v.effectiveFrom) throw new BadRequestException('Indique la vigencia desde');
    if (v.effectiveTo && v.effectiveTo < v.effectiveFrom) throw new BadRequestException('La vigencia hasta es anterior a la vigencia desde');
    const errors = [...validateCriteria(v.include, types, 'Inclusión'), ...(v.exclude ? validateCriteria(v.exclude, types, 'Exclusión') : [])];
    if (!criteriaItems(v.include).length) errors.push('Inclusión: agregue al menos un criterio');
    if (errors.length) throw new BadRequestException(errors.join(' · '));
    return [...new Set([...criteriaItems(v.include), ...criteriaItems(v.exclude)])];
  }

  async createVersion(groupId: string, v: GroupVersionInput, user?: string) {
    await this.get(groupId);
    const dataItems = await this.validate(v);
    const last = await this.prisma.payrollTargetGroupVersion.findFirst({ where: { groupId }, orderBy: { version: 'desc' } });
    await this.prisma.payrollTargetGroupVersion.create({
      data: { groupId, version: (last?.version ?? 0) + 1, effectiveFrom: dateOf(v.effectiveFrom), effectiveTo: v.effectiveTo ? dateOf(v.effectiveTo) : null, include: v.include as unknown as Prisma.InputJsonValue, exclude: (v.exclude ?? undefined) as unknown as Prisma.InputJsonValue, dataItems, notes: v.notes ?? null, createdBy: user ?? null },
    });
    return this.get(groupId);
  }

  async updateVersion(versionId: string, v: GroupVersionInput) {
    const cur = await this.prisma.payrollTargetGroupVersion.findUnique({ where: { id: versionId } });
    if (!cur) throw new NotFoundException('Versión no encontrada');
    if (cur.status !== 'DRAFT') throw new BadRequestException('Solo se edita una versión en borrador: cree una versión nueva');
    const dataItems = await this.validate(v);
    await this.prisma.payrollTargetGroupVersion.update({ where: { id: versionId }, data: { effectiveFrom: dateOf(v.effectiveFrom), effectiveTo: v.effectiveTo ? dateOf(v.effectiveTo) : null, include: v.include as unknown as Prisma.InputJsonValue, exclude: (v.exclude ?? undefined) as unknown as Prisma.InputJsonValue, dataItems, notes: v.notes ?? null } });
    return this.get(cur.groupId);
  }

  /** Activa la versión; la activa anterior pasa a INACTIVA y rige hasta el día previo (historia conservada). */
  async activate(versionId: string, user?: string) {
    const v = await this.prisma.payrollTargetGroupVersion.findUnique({ where: { id: versionId } });
    if (!v) throw new NotFoundException('Versión no encontrada');
    if (v.status !== 'DRAFT') throw new BadRequestException(`Solo se activa una versión en borrador (estado ${v.status})`);
    await this.validate({ effectiveFrom: day(v.effectiveFrom), effectiveTo: v.effectiveTo ? day(v.effectiveTo) : null, include: v.include as unknown as CriterionNode, exclude: v.exclude as unknown as CriterionNode | null });
    await this.prisma.$transaction(async (tx) => {
      const prev = await tx.payrollTargetGroupVersion.findFirst({ where: { groupId: v.groupId, status: 'ACTIVE' } });
      if (prev) {
        const until = new Date(v.effectiveFrom.getTime() - 86_400_000);
        await tx.payrollTargetGroupVersion.update({ where: { id: prev.id }, data: { status: 'INACTIVE', effectiveTo: !prev.effectiveTo || prev.effectiveTo > until ? until : prev.effectiveTo, deactivatedBy: user ?? null, deactivatedAt: new Date() } });
      }
      await tx.payrollTargetGroupVersion.update({ where: { id: versionId }, data: { status: 'ACTIVE', activatedBy: user ?? null, activatedAt: new Date() } });
    });
    return this.get(v.groupId);
  }

  async deactivate(versionId: string, effectiveTo: string | undefined, user?: string) {
    const v = await this.prisma.payrollTargetGroupVersion.findUnique({ where: { id: versionId } });
    if (!v || v.status !== 'ACTIVE') throw new BadRequestException('Solo se desactiva la versión activa');
    const until = effectiveTo ? dateOf(effectiveTo) : dateOf(day(new Date()));
    await this.prisma.payrollTargetGroupVersion.update({ where: { id: versionId }, data: { status: 'INACTIVE', effectiveTo: until, deactivatedBy: user ?? null, deactivatedAt: new Date() } });
    return this.get(v.groupId);
  }

  /**
   * Previsualización: contratos con antecedentes en Clases de Datos vigentes en [from, to] (del
   * empleador indicado, si corresponde), evaluados al día `on` con la explicación de cada criterio.
   */
  async preview(dto: { versionId?: string; include?: CriterionNode; exclude?: CriterionNode | null; on: string; from?: string; to?: string; legalEntityId?: string; payrollPeriodId?: string }) {
    let inc = dto.include, exc = dto.exclude ?? null;
    if (dto.versionId) {
      const v = await this.prisma.payrollTargetGroupVersion.findUnique({ where: { id: dto.versionId } });
      if (!v) throw new NotFoundException('Versión no encontrada');
      inc = v.include as unknown as CriterionNode; exc = v.exclude as unknown as CriterionNode | null;
    }
    if (!inc) throw new BadRequestException('Indique los criterios o la versión');
    const catalog = await loadAttributeCatalog(this.prisma);
    const errors = [...validateCriteria(inc, catalog.types, 'Inclusión'), ...(exc ? validateCriteria(exc, catalog.types, 'Exclusión') : [])];
    if (errors.length) throw new BadRequestException(errors.join(' · '));
    const on = dto.on.slice(0, 10), from = (dto.from ?? on).slice(0, 10), to = (dto.to ?? on).slice(0, 10);
    const rows = await this.prisma.payrollDataRecord.findMany({
      where: { AND: [{ dataItem: { code: 'CTR.EMPLEADOR' }, contractId: { not: null }, supersededAt: null, validFrom: { lte: dateOf(to) } }, { OR: [{ validTo: null }, { validTo: { gte: dateOf(from) } }] }, ...(dto.legalEntityId ? [{ refId: dto.legalEntityId }] : [])] },
      select: { contractId: true, employeeId: true },
    });
    const contracts = [...new Map(rows.map((r) => [r.contractId!, r.employeeId!])).entries()];
    const names = new Map((await this.prisma.employee.findMany({ where: { id: { in: contracts.map(([, e]) => e) } }, select: { id: true, firstName: true, lastName: true, rut: true } })).map((e) => [e.id, e]));
    const numbers = new Map((await this.prisma.contract.findMany({ where: { id: { in: contracts.map(([c]) => c) } }, select: { id: true, contractNumber: true } })).map((c) => [c.id, c.contractNumber]));
    const items = [...new Set([...criteriaItems(inc), ...criteriaItems(exc)])];
    const cache: MasterCache = {};
    const out = [];
    for (const [contractId, employeeId] of contracts) {
      const values = { ...(await this.reader.employeeValues(employeeId, on)), ...(await this.reader.contractValues(contractId, on)) };
      const attrs = await resolveAttributes({ prisma: this.prisma, reader: this.reader, catalog, cache }, { items, contractId, employeeId, values, on, from, to, payrollPeriodId: dto.payrollPeriodId ?? null });
      const r = evaluateGroup(inc, exc, (i) => attrs.get(i), catalog.types);
      const e = names.get(employeeId);
      out.push({ contractId, contractNumber: numbers.get(contractId) ?? null, employeeId, employee: e ? `${e.firstName} ${e.lastName}` : employeeId, rut: e?.rut ?? null, verdict: r.verdict, explanation: r.explanation, leaves: [...r.include.leaves, ...(r.exclude?.leaves ?? [])] });
    }
    out.sort((a, b) => (a.verdict === b.verdict ? a.employee.localeCompare(b.employee) : a.verdict === 'CUMPLE' ? -1 : b.verdict === 'CUMPLE' ? 1 : a.verdict.localeCompare(b.verdict)));
    return { on, from, to, total: out.length, selected: out.filter((x) => x.verdict === 'CUMPLE').length, unverifiable: out.filter((x) => x.verdict === 'NO VERIFICABLE').length, contracts: out };
  }
}
