import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { dayOfDate } from '../common/utils/date-only.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';
import type { CatalogItemDto, SalaryBandDto, SectorProfileDto } from './dto/position-catalog.dto.js';
import { exclusiveScopeErrors, SPECIALTY_SCOPES } from './profession-specialty.rules.js';

export const CATALOG_TYPES = ['OCCUPATIONAL_FAMILY', 'POSITION_TYPE', 'HIERARCHY_LEVEL', 'RESPONSIBILITY_LEVEL', 'CARGO_CLASSIFICATION', 'PROFESSIONAL_CATEGORY', 'GRADE', 'COMPETENCY_PROFILE', 'COMPETENCY', 'EDUCATION_REQUIREMENT', 'PROFESSIONAL_REQUIREMENT', 'WORKPLACE', 'WORKDAY_MODALITY', 'ADMIN_STATUS', 'BUDGET_STATUS', 'PROFESSION', 'PROFESSIONAL_SPECIALTY'] as const;
export type CatalogType = (typeof CATALOG_TYPES)[number];
export const CATALOG_LABELS: Record<CatalogType, string> = {
  OCCUPATIONAL_FAMILY: 'Familias ocupacionales', POSITION_TYPE: 'Tipos de posición', HIERARCHY_LEVEL: 'Niveles jerárquicos', RESPONSIBILITY_LEVEL: 'Niveles de responsabilidad',
  CARGO_CLASSIFICATION: 'Clasificaciones de cargo', PROFESSIONAL_CATEGORY: 'Categorías profesionales', GRADE: 'Grados o clasificaciones', COMPETENCY_PROFILE: 'Perfiles de competencias', COMPETENCY: 'Competencias', EDUCATION_REQUIREMENT: 'Requisitos de formación',
  PROFESSIONAL_REQUIREMENT: 'Requisitos y habilitaciones profesionales', PROFESSION: 'Profesiones', PROFESSIONAL_SPECIALTY: 'Especialidades profesionales', WORKPLACE: 'Establecimientos y lugares de trabajo', WORKDAY_MODALITY: 'Modalidades de jornada', ADMIN_STATUS: 'Estados administrativos', BUDGET_STATUS: 'Estados presupuestarios',
};
const DAY = (s: string) => new Date(`${s}T00:00:00Z`);
/** POS-04: tipos de ubicación física del catálogo «Establecimientos y lugares de trabajo» (COLEGIO y CLINICA_DENTAL son los códigos ya en uso). */
export const WORKPLACE_KINDS: Record<string, string> = { CASA_MATRIZ: 'Casa Matriz', OFICINA: 'Oficinas', CESFAM: 'CESFAM', CLINICA_DENTAL: 'Clínica odontológica', SALUD_MENTAL: 'Salud mental', COLEGIO: 'Establecimiento educacional', OTRO: 'Otro' };
type Attrs = Record<string, unknown>;
type Field = { key: string; label: string; type: 'text' | 'number' | 'select' | 'multiselect' | 'catalog'; options?: string[]; catalogType?: CatalogType; required?: boolean; min?: number; max?: number };
type Rule = { type: 'sum'; fields: string[]; equals: string; message: string };
export type SectorSchema = { fields: Field[]; rules?: Rule[] };

/**
 * POS-01 — Catálogos estructurales de posiciones: un catálogo genérico tipado (código, descripción,
 * estado y vigencia; listas desplegables), bandas salariales y perfiles sectoriales versionados.
 * Cargos y centros de costo son los mantenedores existentes (ampliados).
 */
@Injectable()
export class PositionCatalogsService {
  constructor(private readonly prisma: PrismaService) {}

  private type(t: string): CatalogType {
    if (!(CATALOG_TYPES as readonly string[]).includes(t)) throw new NotFoundException(`Catálogo desconocido: ${t}`);
    return t as CatalogType;
  }

  types() { return CATALOG_TYPES.map((code) => ({ code, name: CATALOG_LABELS[code] })); }

  list(t: string, q: { status?: string; on?: string; legalEntityId?: string; parentId?: string; professionId?: string }) {
    const catalogType = this.type(t), on = q.on ? DAY(q.on) : null;
    return this.prisma.positionCatalogItem.findMany({
      where: { catalogType, ...(q.status ? { status: q.status as 'ACTIVE' | 'INACTIVE' } : {}), ...(q.legalEntityId ? { OR: [{ legalEntityId: null }, { legalEntityId: q.legalEntityId }] } : {}),
        ...(on ? { effectiveFrom: { lte: on }, AND: [{ OR: [{ effectiveTo: null }, { effectiveTo: { gte: on } }] }] } : {}), ...(q.parentId ? { parentId: q.parentId } : {}),
        // PROF-ESP-01: especialidades asociadas a una profesión (relación de muchos a muchos, cualquier estado).
        ...(q.professionId && catalogType === 'PROFESSIONAL_SPECIALTY' ? { professionsOfSpecialty: { some: { professionId: q.professionId } } } : {}) },
      include: { parent: { select: { id: true, code: true, name: true } }, _count: { select: { children: true, positionRequirements: true, specialtiesOfProfession: true, professionsOfSpecialty: true } },
        // PROF-ESP-01: profesiones con asociación activa de cada especialidad.
        ...(catalogType === 'PROFESSIONAL_SPECIALTY' ? { professionsOfSpecialty: { where: { status: 'ACTIVE' as const }, select: { id: true, professionId: true, effectiveFrom: true, effectiveTo: true, profession: { select: { code: true, name: true } } }, orderBy: { effectiveFrom: 'asc' as const } } } : {}),
        // POS-04: el perfil de competencias muestra los cargos que lo usan (consulta de la asociación).
        ...(catalogType === 'COMPETENCY_PROFILE' ? { cargosCompetency: { select: { id: true, code: true, name: true, status: true }, orderBy: { code: 'asc' as const } } } : {}) },
      orderBy: [{ status: 'asc' }, { code: 'asc' }],
    });
  }

  /**
   * POS-04 — Atributos estructurados de los catálogos que los tienen (se conservan las demás claves existentes):
   * - COMPETENCY_PROFILE: competencias del catálogo COMPETENCY, sin duplicados, de la misma empresa (o comunes) y
   *   activas al agregarse; cargo de referencia y su aplicabilidad.
   * - WORKPLACE: tipo, país, región, comuna (coherentes entre sí) y dirección.
   */
  private async checkAttributes(catalogType: CatalogType, attrs: Attrs | null | undefined, legalEntityId: string | null, before: Attrs | null): Promise<Attrs | null | undefined> {
    if (attrs === undefined || attrs === null) return attrs;
    const out: Attrs = { ...before, ...attrs };
    if (catalogType === 'COMPETENCY_PROFILE' && 'competencias' in attrs) {
      const list = Array.isArray(attrs.competencias) ? (attrs.competencias as Array<{ id?: unknown; tipo?: unknown }>) : null;
      if (!list) throw new BadRequestException('Las competencias del perfil deben ser una lista');
      const ids = list.map((x) => String(x?.id ?? ''));
      if (ids.some((x) => !x)) throw new BadRequestException('Cada competencia del perfil debe indicar su identificador');
      if (new Set(ids).size !== ids.length) throw new BadRequestException('Una competencia figura más de una vez en el perfil');
      const had = new Set((Array.isArray(before?.competencias) ? (before!.competencias as Array<{ id?: string }>) : []).map((x) => x.id));
      const items = ids.length ? await this.prisma.positionCatalogItem.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, catalogType: true, status: true, legalEntityId: true } }) : [];
      const errors: string[] = [];
      for (const id of ids) {
        const it = items.find((x) => x.id === id);
        if (!it || it.catalogType !== 'COMPETENCY') { errors.push('Una competencia del perfil no pertenece al catálogo de Competencias'); continue; }
        if (it.legalEntityId && it.legalEntityId !== legalEntityId) errors.push(`La competencia «${it.code}» pertenece a otra empresa`);
        if (it.status !== 'ACTIVE' && !had.has(id)) errors.push(`La competencia «${it.code}» está inactiva y no admite nuevas asignaciones`);
      }
      if (errors.length) throw new BadRequestException([...new Set(errors)].join('; '));
      out.competencias = list.map((x) => ({ ...(x as object), id: String(x.id), codigo: items.find((i) => i.id === x.id)!.code, ...(x.tipo ? { tipo: String(x.tipo).slice(0, 60) } : {}) }));
    }
    if (catalogType === 'COMPETENCY_PROFILE' && 'cargoReferencia' in attrs && attrs.cargoReferencia) {
      const ref = attrs.cargoReferencia as Attrs;
      const prev = (before?.cargoReferencia ?? {}) as Attrs;
      if (ref.codigo) {
        const cargo = await this.prisma.cargo.findUnique({ where: { code: String(ref.codigo) }, select: { code: true, name: true } });
        if (!cargo) throw new BadRequestException(`El cargo de referencia «${String(ref.codigo)}» no existe`);
        out.cargoReferencia = { ...prev, ...ref, codigo: cargo.code, denominacion: cargo.name, ...(ref.aplicabilidad !== undefined ? { aplicabilidad: String(ref.aplicabilidad ?? '').slice(0, 200) } : {}) };
      } else out.cargoReferencia = { ...prev, ...ref };
    }
    if (catalogType === 'PROFESSIONAL_SPECIALTY' && 'alcance' in attrs) {
      const v = attrs.alcance;
      if (v !== null && v !== '' && !(String(v) in SPECIALTY_SCOPES)) throw new BadRequestException(`Alcance de especialidad no reconocido: ${String(v)}`);
      out.alcance = v === null || v === '' ? null : String(v);
    }
    if (catalogType === 'WORKPLACE') {
      if (attrs.tipo !== undefined && attrs.tipo !== null && attrs.tipo !== '' && !(String(attrs.tipo) in WORKPLACE_KINDS)) throw new BadRequestException(`Tipo de ubicación no reconocido: ${String(attrs.tipo)}`);
      if (attrs.direccion !== undefined && String(attrs.direccion ?? '').length > 300) throw new BadRequestException('La dirección admite hasta 300 caracteres');
      const paisId = (out.paisId as string) || null, regionId = (out.regionId as string) || null, comunaId = (out.comunaId as string) || null;
      const [pais, region, comuna] = await Promise.all([
        paisId ? this.prisma.country.findUnique({ where: { id: paisId }, select: { id: true, name: true } }) : null,
        regionId ? this.prisma.region.findUnique({ where: { id: regionId }, select: { id: true, name: true, countryId: true } }) : null,
        comunaId ? this.prisma.commune.findUnique({ where: { id: comunaId }, select: { id: true, name: true, regionId: true } }) : null,
      ]);
      if (paisId && !pais) throw new BadRequestException('El país indicado no existe');
      if (regionId && !region) throw new BadRequestException('La región indicada no existe');
      if (comunaId && !comuna) throw new BadRequestException('La comuna indicada no existe');
      if (region && paisId && region.countryId !== paisId) throw new BadRequestException('La región no pertenece al país indicado');
      if (comuna && regionId && comuna.regionId !== regionId) throw new BadRequestException('La comuna no pertenece a la región indicada');
      out.pais = pais?.name ?? null; out.region = region?.name ?? null; out.comuna = comuna?.name ?? null;
      if (typeof out.direccion === 'string') out.direccion = out.direccion.trim() || null;
    }
    return out;
  }

  async create(t: string, dto: CatalogItemDto, user: string) {
    const catalogType = this.type(t);
    if (dto.effectiveTo && dto.effectiveTo < dto.effectiveFrom) throw new BadRequestException('La vigencia hasta no puede ser anterior a la vigencia desde');
    dto = { ...dto, attributes: (await this.checkAttributes(catalogType, dto.attributes, dto.legalEntityId || null, null)) ?? undefined };
    try {
      return await this.prisma.positionCatalogItem.create({ data: { catalogType, code: dto.code.trim(), name: dto.name.trim(), description: dto.description?.trim() || null, legalEntityId: dto.legalEntityId || null, parentId: dto.parentId || null,
        attributes: (dto.attributes ?? undefined) as Prisma.InputJsonValue | undefined, status: dto.status ?? 'ACTIVE', effectiveFrom: DAY(dto.effectiveFrom), effectiveTo: dto.effectiveTo ? DAY(dto.effectiveTo) : null, createdBy: user, updatedBy: user } });
    } catch (err) { rethrowAsHttpError(err); }
  }

  async update(t: string, id: string, dto: Partial<CatalogItemDto>, user: string) {
    const catalogType = this.type(t);
    const cur = await this.prisma.positionCatalogItem.findUnique({ where: { id } });
    if (!cur || cur.catalogType !== catalogType) throw new NotFoundException('Elemento de catálogo no encontrado');
    if (dto.effectiveFrom && dto.effectiveTo && dto.effectiveTo < dto.effectiveFrom) throw new BadRequestException('La vigencia hasta no puede ser anterior a la vigencia desde');
    if (dto.attributes !== undefined) {
      const le = dto.legalEntityId !== undefined ? dto.legalEntityId || null : cur.legalEntityId;
      dto = { ...dto, attributes: (await this.checkAttributes(catalogType, dto.attributes, le, (cur.attributes as Attrs | null) ?? null)) ?? undefined };
      // PROF-ESP-01: una especialidad pasa a exclusiva solo si no tiene asociaciones activas simultáneas con varias profesiones.
      if (catalogType === 'PROFESSIONAL_SPECIALTY' && (dto.attributes as Attrs | undefined)?.alcance === 'EXCLUSIVA' && (cur.attributes as Attrs | null)?.alcance !== 'EXCLUSIVA') {
        const links = await this.prisma.professionSpecialty.findMany({ where: { specialtyId: id }, select: { professionId: true, specialtyId: true, status: true, effectiveFrom: true, effectiveTo: true } });
        const errors = exclusiveScopeErrors(cur.name, links);
        if (errors.length) throw new BadRequestException(errors.join('; '));
      }
    }
    try {
      return await this.prisma.positionCatalogItem.update({ where: { id }, data: { ...(dto.code ? { code: dto.code.trim() } : {}), ...(dto.name ? { name: dto.name.trim() } : {}), ...(dto.description !== undefined ? { description: dto.description?.trim() || null } : {}), ...(dto.parentId !== undefined ? { parentId: dto.parentId || null } : {}),
        ...(dto.attributes !== undefined ? { attributes: dto.attributes as Prisma.InputJsonValue } : {}), ...(dto.status ? { status: dto.status } : {}), ...(dto.effectiveFrom ? { effectiveFrom: DAY(dto.effectiveFrom) } : {}),
        ...(dto.effectiveTo !== undefined ? { effectiveTo: dto.effectiveTo ? DAY(dto.effectiveTo) : null } : {}), updatedBy: user } });
    } catch (err) { rethrowAsHttpError(err); }
  }

  /** Desactivación (no se elimina: puede estar referenciado por cargos, bandas o posiciones históricas). */
  async deactivate(t: string, id: string, user: string) {
    return this.update(t, id, { status: 'INACTIVE', effectiveTo: dayOfDate(new Date()) }, user);
  }

  /** Historial común de un registro maestro (cargo, centro de costo, banda o elemento de catálogo). */
  history(entity: string, entityId: string) {
    if (!['Cargo', 'CostCenter', 'SalaryBand', 'PositionCatalogItem', 'ProfessionSpecialty'].includes(entity)) throw new BadRequestException('Entidad sin historial');
    return this.prisma.masterDataHistory.findMany({ where: { entity, entityId }, orderBy: { performedAt: 'desc' } });
  }

  // ── Bandas salariales ──────────────────────────────────────────────────
  bands(q: { legalEntityId?: string; status?: string }) {
    return this.prisma.salaryBand.findMany({ where: { ...(q.legalEntityId ? { OR: [{ legalEntityId: null }, { legalEntityId: q.legalEntityId }] } : {}), ...(q.status ? { status: q.status as 'ACTIVE' | 'INACTIVE' } : {}) },
      include: { occupationalFamily: { select: { code: true, name: true } }, grade: { select: { code: true, name: true } } }, orderBy: { code: 'asc' } });
  }

  private bandData(dto: Partial<SalaryBandDto>, cur?: { minValue: Prisma.Decimal; referenceValue: Prisma.Decimal; maxValue: Prisma.Decimal }) {
    const min = dto.minValue ?? Number(cur?.minValue), ref = dto.referenceValue ?? Number(cur?.referenceValue), max = dto.maxValue ?? Number(cur?.maxValue);
    if (!(min <= ref && ref <= max)) throw new BadRequestException('La banda debe cumplir mínimo ≤ referencial ≤ máximo');
    if (dto.effectiveFrom && dto.effectiveTo && dto.effectiveTo < dto.effectiveFrom) throw new BadRequestException('La vigencia hasta no puede ser anterior a la vigencia desde');
    return {
      ...(dto.code ? { code: dto.code.trim() } : {}), ...(dto.name ? { name: dto.name.trim() } : {}), ...(dto.legalEntityId !== undefined ? { legalEntityId: dto.legalEntityId || null } : {}),
      ...(dto.currency ? { currency: dto.currency } : {}), ...(dto.minValue !== undefined ? { minValue: dto.minValue } : {}), ...(dto.referenceValue !== undefined ? { referenceValue: dto.referenceValue } : {}), ...(dto.maxValue !== undefined ? { maxValue: dto.maxValue } : {}),
      ...(dto.periodicity ? { periodicity: dto.periodicity } : {}), ...(dto.referenceWeeklyHours !== undefined ? { referenceWeeklyHours: dto.referenceWeeklyHours ?? null } : {}),
      ...(dto.occupationalFamilyId !== undefined ? { occupationalFamilyId: dto.occupationalFamilyId || null } : {}), ...(dto.gradeId !== undefined ? { gradeId: dto.gradeId || null } : {}),
      ...(dto.status ? { status: dto.status } : {}), ...(dto.effectiveFrom ? { effectiveFrom: DAY(dto.effectiveFrom) } : {}), ...(dto.effectiveTo !== undefined ? { effectiveTo: dto.effectiveTo ? DAY(dto.effectiveTo) : null } : {}),
    };
  }

  async createBand(dto: SalaryBandDto, user: string) {
    try { return await this.prisma.salaryBand.create({ data: { ...(this.bandData(dto) as Prisma.SalaryBandUncheckedCreateInput), createdBy: user, updatedBy: user } }); } catch (err) { if (err instanceof BadRequestException) throw err; rethrowAsHttpError(err); }
  }

  async updateBand(id: string, dto: Partial<SalaryBandDto>, user: string) {
    const cur = await this.prisma.salaryBand.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Banda salarial no encontrada');
    try { return await this.prisma.salaryBand.update({ where: { id }, data: { ...this.bandData(dto, cur), updatedBy: user } }); } catch (err) { if (err instanceof BadRequestException) throw err; rethrowAsHttpError(err); }
  }

  deactivateBand(id: string, user: string) { return this.updateBand(id, { status: 'INACTIVE', effectiveTo: dayOfDate(new Date()) }, user); }

  // ── Perfiles sectoriales (versionados) ─────────────────────────────────
  async profiles(all = false) {
    const rows = await this.prisma.sectorProfile.findMany({ orderBy: [{ code: 'asc' }, { version: 'desc' }] });
    return all ? rows : rows.filter((r, i) => i === 0 || rows[i - 1].code !== r.code);
  }

  /** Nueva versión de un perfil (las publicadas no se modifican); un código nuevo crea un perfil adicional. */
  async createProfileVersion(dto: SectorProfileDto, user: string) {
    this.checkSchema(dto.schema as SectorSchema);
    const last = await this.prisma.sectorProfile.findFirst({ where: { code: dto.code }, orderBy: { version: 'desc' } });
    const version = (last?.version ?? 0) + 1;
    return this.prisma.sectorProfile.create({ data: { id: `sp_${dto.code.toLowerCase()}_v${version}`, code: dto.code, name: dto.name ?? last?.name ?? dto.code, version, description: dto.description ?? null,
      schema: dto.schema as unknown as Prisma.InputJsonValue, effectiveFrom: DAY(dto.effectiveFrom ?? dayOfDate(new Date())), createdBy: user } });
  }

  private checkSchema(s: SectorSchema) {
    if (!s || !Array.isArray(s.fields)) throw new BadRequestException('El esquema requiere una lista de campos');
    const keys = new Set<string>();
    for (const f of s.fields) {
      if (!f.key || !f.label || !['text', 'number', 'select', 'multiselect', 'catalog'].includes(f.type)) throw new BadRequestException(`Campo inválido en el esquema: ${f.key ?? '(sin clave)'}`);
      if (keys.has(f.key)) throw new BadRequestException(`Campo repetido: ${f.key}`); keys.add(f.key);
      if ((f.type === 'select' || f.type === 'multiselect') && !f.options?.length) throw new BadRequestException(`El campo ${f.key} requiere opciones`);
      if (f.type === 'catalog' && !(CATALOG_TYPES as readonly string[]).includes(f.catalogType ?? '')) throw new BadRequestException(`El campo ${f.key} requiere un catálogo válido`);
    }
  }

  /** Valida los atributos sectoriales de una posición contra el esquema de la versión del perfil. */
  async validateSectorAttributes(profileId: string | null | undefined, attrs: Record<string, unknown> | null | undefined) {
    if (!profileId) { if (attrs && Object.keys(attrs).length) throw new BadRequestException('Los atributos sectoriales requieren un perfil sectorial'); return null; }
    const p = await this.prisma.sectorProfile.findUnique({ where: { id: profileId } });
    if (!p) throw new BadRequestException('El perfil sectorial no existe');
    const schema = p.schema as unknown as SectorSchema, a = attrs ?? {}, errors: string[] = [];
    const known = new Set(schema.fields.map((f) => f.key));
    for (const k of Object.keys(a)) if (!known.has(k)) errors.push(`Atributo no definido en el perfil ${p.code} v${p.version}: ${k}`);
    for (const f of schema.fields) {
      const v = a[f.key];
      if (v === undefined || v === null || v === '') { if (f.required) errors.push(`${f.label} es obligatorio en el perfil ${p.name}`); continue; }
      if (f.type === 'number') { const n = Number(v); if (!Number.isFinite(n)) errors.push(`${f.label} debe ser numérico`); else if ((f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) errors.push(`${f.label} fuera de rango (${f.min ?? '−'} a ${f.max ?? '−'})`); }
      if (f.type === 'select' && !f.options!.includes(String(v))) errors.push(`${f.label}: valor no permitido (${String(v)})`);
      if (f.type === 'multiselect' && (!Array.isArray(v) || v.some((x) => !f.options!.includes(String(x))))) errors.push(`${f.label}: valores no permitidos`);
      if (f.type === 'catalog') { const it = await this.prisma.positionCatalogItem.findUnique({ where: { id: String(v) }, select: { catalogType: true, status: true } }); if (!it || it.catalogType !== f.catalogType) errors.push(`${f.label}: elemento de catálogo inválido`); }
    }
    for (const r of schema.rules ?? []) {
      if (r.type === 'sum' && r.fields.every((k) => a[k] !== undefined && a[k] !== '') && a[r.equals] !== undefined && a[r.equals] !== '') {
        const total = r.fields.reduce((s, k) => s + Number(a[k]), 0);
        if (Math.abs(total - Number(a[r.equals])) > 0.001) errors.push(r.message);
      }
    }
    if (errors.length) throw new BadRequestException(errors.join('; '));
    return { id: p.id, code: p.code, version: p.version };
  }
}
