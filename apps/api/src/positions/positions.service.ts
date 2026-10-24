import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { PayrollDataSourcesService } from '../payroll-data/payroll-data-sources.service.js';
import { PositionCatalogsService } from '../position-catalogs/position-catalogs.service.js';
import { CreatePositionDto } from './dto/create-position.dto.js';
import { UpdatePositionDto } from './dto/update-position.dto.js';
import { normalizeEffectiveDates } from '../common/utils/date.util.js';
import { dayOfDate } from '../common/utils/date-only.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';

type Tx = Prisma.TransactionClient;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const REQUIREMENT_KEYS = ['formacion', 'titulo', 'especialidad', 'experienciaMinimaMeses', 'habilitaciones', 'competencias', 'certificaciones', 'otros'];
/** Campos propios de la posición (el resto del DTO son relaciones o metadatos del cambio). */
const SCALAR_KEYS = ['code', 'title', 'description', 'effectiveFrom', 'effectiveTo', 'status', 'departmentId', 'cargoId', 'costCenterId', 'positionTypeId', 'occupationalFamilyId', 'parentPositionId', 'establishmentId', 'workplaceId',
  'responsibilityLevelId', 'salaryBandId', 'gradeId', 'workdayModalityId', 'adminStatusId', 'budgetStatusId', 'authorizedSlots', 'authorizedWeeklyHours', 'referenceWeeklyHours', 'budgetAmount', 'occupancyMode', 'requirements', 'sectorProfileId', 'sectorAttributes', 'staffingDefined'] as const;
const CATALOG_FIELDS: Record<string, string> = { positionTypeId: 'POSITION_TYPE', occupationalFamilyId: 'OCCUPATIONAL_FAMILY', establishmentId: 'WORKPLACE', workplaceId: 'WORKPLACE', responsibilityLevelId: 'RESPONSIBILITY_LEVEL',
  gradeId: 'GRADE', workdayModalityId: 'WORKDAY_MODALITY', adminStatusId: 'ADMIN_STATUS', budgetStatusId: 'BUDGET_STATUS' };

/**
 * POS-02 — Posición universal (cualquier empresa, sector y régimen): misma entidad que ya usan Contratos y
 * Nómina, ampliada con dependencia, clasificación, dotación y presupuesto, requisitos, perfil sectorial,
 * regímenes permitidos y distribución en centros de costo. La ocupación se calcula siempre desde los
 * contratos vigentes (horas efectivas con anexos y eventos); el historial lo escribe la base.
 */
@Injectable()
export class PositionsService {
  constructor(
    private prisma: PrismaService,
    private outbox: IntegrationOutboxService,
    private payrollData: PayrollDataSourcesService,
    private catalogs: PositionCatalogsService,
  ) {}

  private async scope(user?: AuthenticatedUser): Promise<string[] | null> {
    if (!user || user.role === 'ADMIN') return null;
    const rows = await this.prisma.userLegalEntityScope.findMany({ where: { userId: user.userId }, select: { legalEntityId: true } });
    return rows.length ? rows.map((r) => r.legalEntityId) : null;
  }
  private async assertScope(user: AuthenticatedUser | undefined, legalEntityId: string | null) {
    const s = await this.scope(user);
    if (s && (!legalEntityId || !s.includes(legalEntityId))) throw new ForbiddenException('No tiene acceso a las posiciones de esta empresa');
  }

  private context(tx: Tx, user: string, reason?: string | null, effectiveDate?: string | null) {
    return tx.$executeRaw`SELECT set_config('gpr.org_reason', ${reason ?? ''}, true), set_config('gpr.org_user', ${user ?? ''}, true), set_config('gpr.org_effective', ${effectiveDate ? effectiveDate.slice(0, 10) : ''}, true)`;
  }

  /** Validaciones de negocio que la base no expresa (catálogos, banda, perfil sectorial, distribución, requisitos). */
  private async validate(dto: Partial<CreatePositionDto>, current?: { sectorProfileId: string | null; sectorAttributes: unknown; occupancyMode: string; authorizedSlots: number; legalEntityId: string | null; departmentId: string }) {
    for (const [k, type] of Object.entries(CATALOG_FIELDS)) {
      const id = (dto as Record<string, unknown>)[k];
      if (!id) continue;
      const it = await this.prisma.positionCatalogItem.findUnique({ where: { id: String(id) }, select: { catalogType: true, status: true } });
      if (!it || it.catalogType !== type) throw new BadRequestException(`${k}: el elemento no pertenece al catálogo ${type}`);
      if (it.status !== 'ACTIVE' && !current) throw new BadRequestException(`${k}: el elemento del catálogo no está activo`);
    }
    if (dto.salaryBandId) {
      const b = await this.prisma.salaryBand.findUnique({ where: { id: dto.salaryBandId }, select: { status: true, legalEntityId: true } });
      if (!b) throw new BadRequestException('La banda salarial no existe');
      if (b.status !== 'ACTIVE' && !current) throw new BadRequestException('La banda salarial no está activa');
    }
    const mode = dto.occupancyMode ?? current?.occupancyMode ?? 'INDIVIDUAL', slots = dto.authorizedSlots ?? current?.authorizedSlots ?? 1;
    if (mode === 'INDIVIDUAL' && slots !== 1) throw new BadRequestException('Una posición de ocupación individual tiene un cupo; use ocupación múltiple o compartida para más cupos');
    if (dto.requirements) {
      const extra = Object.keys(dto.requirements).filter((k) => !REQUIREMENT_KEYS.includes(k));
      if (extra.length) throw new BadRequestException(`Requisitos no reconocidos: ${extra.join(', ')} (use "otros" para requisitos configurables adicionales)`);
      const exp = dto.requirements.experienciaMinimaMeses;
      if (exp !== undefined && exp !== null && !(Number.isInteger(Number(exp)) && Number(exp) >= 0)) throw new BadRequestException('La experiencia mínima se expresa en meses (entero ≥ 0)');
    }
    if (dto.costCenterAllocations?.length) {
      const total = Math.round(dto.costCenterAllocations.reduce((a, x) => a + Number(x.percentage), 0) * 100) / 100;
      if (total !== 100) throw new BadRequestException(`La distribución entre centros de costo debe sumar 100 % (suma ${total} %)`);
      if (new Set(dto.costCenterAllocations.map((x) => x.costCenterId)).size !== dto.costCenterAllocations.length) throw new BadRequestException('Un centro de costo figura más de una vez en la distribución');
      if (dto.costCenterId && !dto.costCenterAllocations.some((x) => x.costCenterId === dto.costCenterId)) throw new BadRequestException('El centro de costo principal debe formar parte de la distribución');
    }
    const profileId = dto.sectorProfileId !== undefined ? dto.sectorProfileId : current?.sectorProfileId;
    if (dto.sectorProfileId !== undefined || dto.sectorAttributes !== undefined) {
      await this.catalogs.validateSectorAttributes(profileId, (dto.sectorAttributes ?? (current?.sectorAttributes as Record<string, unknown> | null)) ?? null);
    }
    if (dto.laborRegimeIds?.length && (await this.prisma.laborRegime.count({ where: { id: { in: dto.laborRegimeIds } } })) !== new Set(dto.laborRegimeIds).size) throw new BadRequestException('Un régimen laboral permitido no existe');
  }

  private data(dto: Partial<CreatePositionDto>) {
    const d = normalizeEffectiveDates(Object.fromEntries(SCALAR_KEYS.filter((k) => (dto as Record<string, unknown>)[k] !== undefined).map((k) => [k, (dto as Record<string, unknown>)[k]])) as Record<string, unknown>) as Record<string, unknown>;
    for (const k of ['costCenterId', 'parentPositionId', 'salaryBandId', 'sectorProfileId', ...Object.keys(CATALOG_FIELDS)]) if (d[k] === '') d[k] = null;
    return d;
  }

  private async writeRelations(tx: Tx, id: string, dto: Partial<CreatePositionDto>) {
    if (dto.costCenterAllocations) {
      await tx.positionCostCenterAllocation.deleteMany({ where: { positionId: id } });
      if (dto.costCenterAllocations.length) await tx.positionCostCenterAllocation.createMany({ data: dto.costCenterAllocations.map((a) => ({ positionId: id, costCenterId: a.costCenterId, percentage: a.percentage })) });
    }
    if (dto.laborRegimeIds) {
      await tx.positionLaborRegime.deleteMany({ where: { positionId: id } });
      if (dto.laborRegimeIds.length) await tx.positionLaborRegime.createMany({ data: [...new Set(dto.laborRegimeIds)].map((laborRegimeId) => ({ positionId: id, laborRegimeId })) });
    }
  }

  async create(dto: CreatePositionDto, actingUserEmail: string, user?: AuthenticatedUser) {
    const unit = await this.prisma.department.findUnique({ where: { id: dto.departmentId }, select: { legalEntityId: true } });
    if (!unit) throw new BadRequestException('La unidad organizacional no existe');
    await this.assertScope(user, unit.legalEntityId);
    await this.validate(dto);
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.context(tx, actingUserEmail, dto.reason || 'Creación de la posición', dto.effectiveDate ?? dto.effectiveFrom);
        const p = await tx.position.create({ data: { staffingDefined: true, ...(this.data(dto) as Prisma.PositionUncheckedCreateInput), createdBy: actingUserEmail, updatedBy: actingUserEmail } });
        await this.writeRelations(tx, p.id, dto);
        return p;
      });
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      rethrowAsHttpError(err);
    }
  }

  // ── Capacidad y ocupación (desde contratos vigentes) ──────────────────
  /** Ocupación a una fecha por posición: contratos vigentes, horas efectivas (anexos y eventos) y disponibilidad. */
  async occupancy(positionIds: string[], on: string) {
    const day = new Date(`${on}T00:00:00Z`);
    const [positions, contracts] = await Promise.all([
      this.prisma.position.findMany({ where: { id: { in: positionIds } }, select: { id: true, authorizedSlots: true, authorizedWeeklyHours: true, referenceWeeklyHours: true, staffingDefined: true } }),
      this.prisma.contract.findMany({ where: { positionId: { in: positionIds }, startDate: { lte: day }, OR: [{ endDate: null }, { endDate: { gte: day } }] }, select: { id: true, positionId: true, employeeId: true, startDate: true, endDate: true, weeklyHours: true } }),
    ]);
    const terms = await this.payrollData.contractTerms(contracts, on);
    const out = new Map<string, ReturnType<typeof summary>>();
    const summary = (p: (typeof positions)[number], cs: typeof contracts) => {
      const hours = cs.reduce((a, c) => a + (terms.get(c.id)?.weeklyHours ?? c.weeklyHours), 0);
      const authorizedHours = num(p.authorizedWeeklyHours), ref = num(p.referenceWeeklyHours);
      return {
        authorizedSlots: p.authorizedSlots, authorizedHours, referenceHours: ref, authorizedFte: authorizedHours !== null && ref ? Math.round((authorizedHours / ref) * 1000) / 1000 : null,
        occupiedSlots: cs.length, occupiedHours: hours, occupiedFte: ref ? Math.round((hours / ref) * 1000) / 1000 : null, employees: new Set(cs.map((c) => c.employeeId)).size,
        availableSlots: Math.max(0, p.authorizedSlots - cs.length), availableHours: authorizedHours === null ? null : Math.round((authorizedHours - hours) * 100) / 100,
        staffingDefined: p.staffingDefined,
        status: cs.length === 0 ? 'VACANTE' : (authorizedHours !== null ? hours < authorizedHours : cs.length < p.authorizedSlots) ? 'PARCIAL' : 'OCUPADA',
        overAllocated: p.staffingDefined && cs.length > p.authorizedSlots || (authorizedHours !== null && hours > authorizedHours + 0.001),
        contracts: cs.map((c) => ({ id: c.id, employeeId: c.employeeId, startDate: dayOfDate(c.startDate), endDate: c.endDate ? dayOfDate(c.endDate) : null, weeklyHours: terms.get(c.id)?.weeklyHours ?? c.weeklyHours })),
      };
    };
    for (const p of positions) out.set(p.id, summary(p, contracts.filter((c) => c.positionId === p.id)));
    return out;
  }

  async findAll(q: { legalEntityId?: string; departmentId?: string; status?: string; q?: string; on?: string } = {}, user?: AuthenticatedUser) {
    const scope = await this.scope(user);
    const rows = await this.prisma.position.findMany({
      where: { AND: [scope ? { legalEntityId: { in: scope } } : {}, q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}, q.departmentId ? { departmentId: q.departmentId } : {},
        q.status ? { status: q.status as 'ACTIVE' | 'INACTIVE' } : {}, q.q ? { OR: [{ code: { contains: q.q, mode: 'insensitive' } }, { title: { contains: q.q, mode: 'insensitive' } }] } : {}] },
      include: { department: true, cargo: true, costCenter: true, salaryBand: { select: { code: true, name: true, minValue: true, referenceValue: true, maxValue: true, currency: true, periodicity: true } }, positionType: { select: { code: true, name: true } } },
      orderBy: { title: 'asc' },
    });
    const occ = await this.occupancy(rows.map((r) => r.id), q.on ?? dayOfDate(new Date()));
    return rows.map((r) => ({ ...r, capacity: occ.get(r.id) }));
  }

  async findOne(id: string, user?: AuthenticatedUser) {
    const position = await this.prisma.position.findUnique({
      where: { id },
      include: {
        department: { include: { parent: { include: { parent: true } } } }, cargo: true, costCenter: true, salaryBand: true, sectorProfile: true, parentPosition: { select: { id: true, code: true, title: true } },
        childPositions: { select: { id: true, code: true, title: true, status: true } }, positionType: true, occupationalFamily: true, establishment: true, workplace: true, responsibilityLevel: true, grade: true,
        workdayModality: true, adminStatus: true, budgetStatus: true, laborRegimes: { include: { laborRegime: { select: { id: true, code: true, name: true } } } },
        costCenterAllocations: { include: { costCenter: { select: { id: true, code: true, name: true } } } }, versions: { orderBy: { version: 'desc' } },
      },
    });
    if (!position) throw new NotFoundException('Posición no encontrada');
    await this.assertScope(user, position.legalEntityId);
    const capacity = (await this.occupancy([id], dayOfDate(new Date()))).get(id);
    return { ...position, capacity };
  }

  async update(id: string, dto: UpdatePositionDto, actingUserEmail: string, user?: AuthenticatedUser) {
    const current = await this.prisma.position.findUnique({ where: { id } });
    if (!current) throw new NotFoundException('Posición no encontrada');
    await this.assertScope(user, current.legalEntityId);
    if (dto.departmentId && dto.departmentId !== current.departmentId) {
      const u = await this.prisma.department.findUnique({ where: { id: dto.departmentId }, select: { legalEntityId: true } });
      if (u?.legalEntityId !== current.legalEntityId && current.legalEntityId) throw new BadRequestException('Una posición no cambia de empresa: cree la posición en la otra empresa');
    }
    await this.validate(dto, current);
    // La reducción de cupos u horas no puede dejar contratos vigentes fuera de la capacidad autorizada.
    if (dto.authorizedSlots !== undefined || dto.authorizedWeeklyHours !== undefined) {
      const occ = (await this.occupancy([id], dayOfDate(new Date()))).get(id)!;
      if (dto.authorizedSlots !== undefined && occ.occupiedSlots > dto.authorizedSlots) throw new ConflictException(`La posición tiene ${occ.occupiedSlots} contrato(s) vigente(s): no puede autorizar menos cupos`);
      if (dto.authorizedWeeklyHours !== undefined && occ.occupiedHours > dto.authorizedWeeklyHours + 0.001) throw new ConflictException(`La posición tiene ${occ.occupiedHours} horas ocupadas por contratos vigentes: no puede autorizar menos`);
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.context(tx, actingUserEmail, dto.reason || 'Modificación de la posición', dto.effectiveDate);
        const updated = await tx.position.update({ where: { id }, data: { ...this.data(dto), updatedBy: actingUserEmail } });
        await this.writeRelations(tx, id, dto);
        // B5: cada colaborador con contratos en la posición recibe el evento (área del contrato).
        const holders = await tx.contract.findMany({ where: { positionId: id }, select: { employeeId: true } });
        await this.outbox.record(tx, [...new Set(holders.map((h) => h.employeeId))].map((employeeId) => ({
          aggregateId: employeeId, sourceType: 'POSITION' as const, sourceTable: 'Position', sourceId: id, operation: 'UPDATE' as const,
          version: updated.updatedAt, recordedBy: actingUserEmail, payload: { fields: Object.keys(dto) },
        })));
        return updated;
      });
    } catch (err) {
      if (err instanceof BadRequestException || err instanceof ConflictException) throw err;
      rethrowAsHttpError(err);
    }
  }

  /** Sin eliminación física de posiciones con historial o contratos: se desactivan (vigencia hasta). */
  async remove(id: string) {
    const p = await this.prisma.position.findUnique({ where: { id }, include: { _count: { select: { contracts: true, versions: true } } } });
    if (!p) throw new NotFoundException('Posición no encontrada');
    if (p._count.contracts || p._count.versions) throw new ConflictException('La posición tiene historial o contratos: desactívela (estado inactivo y vigencia hasta) en lugar de eliminarla');
    try {
      return await this.prisma.position.delete({ where: { id } });
    } catch {
      throw new ConflictException('No se puede eliminar: tiene contratos asociados');
    }
  }
}
