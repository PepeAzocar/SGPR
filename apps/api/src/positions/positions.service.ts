import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { masterScope } from '../master-data/scope.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { PayrollDataSourcesService } from '../payroll-data/payroll-data-sources.service.js';
import { PositionCatalogsService } from '../position-catalogs/position-catalogs.service.js';
import { CreatePositionDto } from './dto/create-position.dto.js';
import { UpdatePositionDto } from './dto/update-position.dto.js';
import { normalizeEffectiveDates } from '../common/utils/date.util.js';
import { dayOfDate } from '../common/utils/date-only.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';
import { operativeVersion, legacyPositionVersionsAllowed, allocationErrors, classificationDeviations, referenceValidFor, regimeSelectionErrors, specialtyCompatibilityErrors, validityOverlaps, wouldCreateCycle } from './position-rules.js';
import { scopeOf } from '../position-catalogs/profession-specialty.rules.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';

type Tx = Prisma.TransactionClient;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const REQUIREMENT_KEYS = ['formacion', 'titulo', 'especialidad', 'experienciaMinimaMeses', 'habilitaciones', 'competencias', 'certificaciones', 'otros'];
/** Campos propios de la posición (el resto del DTO son relaciones o metadatos del cambio). */
const SCALAR_KEYS = ['code', 'title', 'description', 'effectiveFrom', 'effectiveTo', 'status', 'departmentId', 'cargoId', 'costCenterId', 'positionTypeId', 'occupationalFamilyId', 'parentPositionId', 'establishmentId', 'workplaceId',
  'responsibilityLevelId', 'salaryBandId', 'gradeId', 'workdayModalityId', 'adminStatusId', 'budgetStatusId', 'authorizedSlots', 'authorizedWeeklyHours', 'referenceWeeklyHours', 'budgetAmount', 'budgetPeriodicity', 'occupancyMode', 'requirements', 'sectorProfileId', 'sectorAttributes', 'staffingDefined', 'physicalLocationId', 'classificationOverrideReason'] as const;
const CATALOG_FIELDS: Record<string, string> = { positionTypeId: 'POSITION_TYPE', occupationalFamilyId: 'OCCUPATIONAL_FAMILY', establishmentId: 'WORKPLACE', workplaceId: 'WORKPLACE', responsibilityLevelId: 'RESPONSIBILITY_LEVEL',
  gradeId: 'GRADE', workdayModalityId: 'WORKDAY_MODALITY', adminStatusId: 'ADMIN_STATUS', budgetStatusId: 'BUDGET_STATUS', physicalLocationId: 'WORKPLACE' };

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
    // MNT-01: alcance OBLIGATORIO (sin empresas asignadas = ninguna); ADMIN legado y payroll.scope.global sin restricción.
    if (!user) return null;
    return masterScope(this.prisma, user);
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
    const profileId = dto.sectorProfileId !== undefined ? dto.sectorProfileId : current?.sectorProfileId;
    if (dto.sectorProfileId !== undefined || dto.sectorAttributes !== undefined) {
      await this.catalogs.validateSectorAttributes(profileId, (dto.sectorAttributes ?? (current?.sectorAttributes as Record<string, unknown> | null)) ?? null);
    }
    if (dto.professionalRequirements?.length) {
      const ids = dto.professionalRequirements.map((r) => r.catalogItemId);
      if (new Set(ids).size !== ids.length) throw new BadRequestException('Un requisito profesional figura más de una vez');
      const found = await this.prisma.positionCatalogItem.count({ where: { id: { in: ids }, catalogType: { in: ['PROFESSION', 'PROFESSIONAL_SPECIALTY', 'PROFESSIONAL_REQUIREMENT'] } } });
      if (found !== ids.length) throw new BadRequestException('Un requisito profesional no existe o no es profesión, especialidad o habilitación');
    }
  }

  /** REG-POS — regímenes laborales permitidos (ver regimeSelectionErrors). Solo se evalúa si el DTO los trae. */
  private async validateRegimes(dto: Partial<CreatePositionDto>, positionId: string | null) {
    if (!dto.laborRegimeIds) return;
    const today = dayOfDate(new Date());
    const [previous, inUse] = await Promise.all([
      positionId ? this.prisma.positionLaborRegime.findMany({ where: { positionId }, select: { laborRegimeId: true } }) : [],
      positionId ? this.regimesInUse(positionId, today) : [],
    ]);
    const ids = [...new Set([...dto.laborRegimeIds, ...inUse])];
    const regimes = ids.length ? await this.prisma.laborRegime.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, isActive: true, effectiveFrom: true, effectiveTo: true } }) : [];
    const errors = regimeSelectionErrors({ selected: dto.laborRegimeIds, previous: previous.map((r) => r.laborRegimeId), inUse, regimes, today });
    if (errors.length) throw new BadRequestException(errors.join('; '));
  }

  /**
   * PROF-ESP-01 — Especialidades exigidas compatibles con las profesiones exigidas (asociación activa en el período
   * de la posición, o especialidad transversal). Solo se evalúa si el DTO trae los requisitos profesionales.
   */
  private async validateSpecialties(dto: Partial<CreatePositionDto>, current: { id: string; effectiveFrom: Date; effectiveTo: Date | null } | null) {
    if (!dto.professionalRequirements) return;
    const selected = dto.professionalRequirements.map((r) => r.catalogItemId);
    const previous = current ? (await this.prisma.positionProfessionalRequirement.findMany({ where: { positionId: current.id }, select: { catalogItemId: true } })).map((r) => r.catalogItemId) : [];
    const ids = [...new Set([...selected, ...previous])];
    const items = ids.length ? await this.prisma.positionCatalogItem.findMany({ where: { id: { in: ids } }, select: { id: true, catalogType: true, name: true, attributes: true } }) : [];
    const specialties = items.filter((x) => x.catalogType === 'PROFESSIONAL_SPECIALTY').map((x) => x.id);
    if (!specialties.length) return;
    const from = dto.effectiveFrom ? new Date(`${String(dto.effectiveFrom).slice(0, 10)}T00:00:00Z`) : current?.effectiveFrom ?? new Date();
    const to = dto.effectiveTo !== undefined ? (dto.effectiveTo ? new Date(`${String(dto.effectiveTo).slice(0, 10)}T00:00:00Z`) : null) : current?.effectiveTo ?? null;
    const links = await this.prisma.professionSpecialty.findMany({ where: { specialtyId: { in: specialties }, status: 'ACTIVE', ...(to ? { effectiveFrom: { lte: to } } : {}), OR: [{ effectiveTo: null }, { effectiveTo: { gte: from } }] }, select: { professionId: true, specialtyId: true } });
    const errors = specialtyCompatibilityErrors({ selected, previous, links, items: items.map((x) => ({ id: x.id, catalogType: x.catalogType, name: x.name, scope: scopeOf(x.attributes) })) });
    if (errors.length) throw new BadRequestException(errors.join('; '));
  }

  /** Regímenes de los contratos vigentes (o por iniciar) de la posición a la fecha: inmutables en esos contratos. */
  async regimesInUse(positionId: string, today = dayOfDate(new Date())): Promise<string[]> {
    const day = new Date(`${today}T00:00:00Z`);
    const rows = await this.prisma.contract.findMany({ where: { positionId, OR: [{ endDate: null }, { endDate: { gte: day } }] }, select: { laborRegimeId: true }, distinct: ['laborRegimeId'] });
    return rows.map((r) => r.laborRegimeId);
  }

  /**
   * POS-04 — Coherencia estructural de la posición con su empresa y su vigencia: catálogos (incluida la ubicación
   * física), herencia de familia ocupacional y nivel de responsabilidad desde el cargo (excepción solo con
   * justificación), dependencia jerárquica (misma empresa, sin autorreferencia ni ciclos, vigencias compatibles;
   * superior vacante o posición raíz admitidos) y centros de costo (empresa, estado, vigencia y distribución).
   * Las referencias ya asignadas que luego se desactivaron se conservan (no se reescribe la historia).
   * Devuelve los campos en que la posición se aparta del cargo (null si no se evaluó).
   */
  private async validateStructure(dto: Partial<CreatePositionDto>, current: Record<string, unknown> | null, legalEntityId: string | null): Promise<string[] | null> {
    const d = dto as Record<string, unknown>;
    const has = (k: string) => d[k] !== undefined;
    const merged = (k: string): string | null => (has(k) ? ((d[k] as string) || null) : ((current?.[k] as string | null | undefined) ?? null));
    const changed = (k: string) => !current || (has(k) && ((d[k] as string) || null) !== ((current[k] as string | null | undefined) ?? null));
    const dayOf = (v: unknown) => (v ? (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)) : null);
    const rawDate = (k: string) => (has(k) ? d[k] || null : current?.[k] ?? null);
    const period = { from: dayOf(rawDate('effectiveFrom')), to: dayOf(rawDate('effectiveTo')) };
    if (period.from && period.to && period.to < period.from) throw new BadRequestException('La vigencia hasta no puede ser anterior a la vigencia desde');
    const errors: string[] = [];

    // Catálogos: misma empresa (o comunes) y vigentes en algún momento de la vigencia de la posición (solo asignaciones nuevas).
    const LABEL: Record<string, string> = { positionTypeId: 'Tipo de posición', occupationalFamilyId: 'Familia ocupacional', establishmentId: 'Establecimiento', workplaceId: 'Lugar de prestación de servicios', responsibilityLevelId: 'Nivel de responsabilidad',
      gradeId: 'Grado', workdayModalityId: 'Modalidad de jornada', adminStatusId: 'Estado administrativo', budgetStatusId: 'Estado presupuestario', physicalLocationId: 'Ubicación física' };
    for (const k of Object.keys(CATALOG_FIELDS)) {
      const id = merged(k);
      if (!id || !changed(k)) continue;
      const it = await this.prisma.positionCatalogItem.findUnique({ where: { id }, select: { legalEntityId: true, effectiveFrom: true, effectiveTo: true, code: true } });
      if (!it) continue; // la pertenencia al catálogo la valida validate()
      if (it.legalEntityId && it.legalEntityId !== legalEntityId) errors.push(`${LABEL[k] ?? k}: «${it.code}» pertenece a otra empresa`);
      else if (!referenceValidFor(it, period)) errors.push(`${LABEL[k] ?? k}: «${it.code}» no está vigente en el período de la posición`);
    }

    // Herencia desde el cargo: la familia y el nivel de la posición son los del cargo, salvo excepción justificada.
    let deviations: string[] | null = null;
    const cargoId = merged('cargoId');
    if (cargoId && (changed('cargoId') || changed('occupationalFamilyId') || changed('responsibilityLevelId') || changed('classificationOverrideReason'))) {
      const cargo = await this.prisma.cargo.findUnique({ where: { id: cargoId }, select: { code: true, status: true, effectiveFrom: true, effectiveTo: true, occupationalFamilyId: true, responsibilityLevelId: true } });
      if (!cargo) errors.push('El cargo no existe');
      else {
        if (changed('cargoId') && cargo.status !== 'ACTIVE') errors.push(`El cargo «${cargo.code}» no está activo`);
        else if (changed('cargoId') && !referenceValidFor(cargo, period)) errors.push(`El cargo «${cargo.code}» no está vigente en el período de la posición`);
        deviations = classificationDeviations(cargo, { occupationalFamilyId: merged('occupationalFamilyId'), responsibilityLevelId: merged('responsibilityLevelId') });
        const why = (merged('classificationOverrideReason') ?? '').trim();
        if (deviations.length && why.length < 10) errors.push(`La posición se aparta de su cargo en ${deviations.join(' y ')}: registre la justificación de la excepción (mínimo 10 caracteres)`);
      }
    }

    // Dependencia jerárquica: cualquier nivel, misma empresa, sin autorreferencia ni ciclos, vigencias compatibles.
    const parentId = merged('parentPositionId');
    if (parentId && (changed('parentPositionId') || changed('effectiveFrom') || changed('effectiveTo'))) {
      const selfId = (current?.id as string | undefined) ?? null;
      const parent = await this.prisma.position.findUnique({ where: { id: parentId }, select: { code: true, legalEntityId: true, status: true, effectiveFrom: true, effectiveTo: true } });
      if (!parent) errors.push('La posición superior no existe');
      else if (selfId && parentId === selfId) errors.push('Una posición no puede depender de sí misma');
      else if (parent.legalEntityId !== legalEntityId) errors.push('La posición superior pertenece a otra empresa');
      else {
        const tree = await this.prisma.position.findMany({ where: { legalEntityId }, select: { id: true, parentPositionId: true } });
        const up = new Map(tree.map((x) => [x.id, x.parentPositionId]));
        if (wouldCreateCycle(selfId, parentId, (x) => up.get(x))) errors.push(`Dependencia circular: «${parent.code}» ya depende (directa o indirectamente) de esta posición`);
        if (changed('parentPositionId') && parent.status !== 'ACTIVE') errors.push(`La posición superior «${parent.code}» no está activa`);
        if (!validityOverlaps({ from: parent.effectiveFrom, to: parent.effectiveTo }, period)) errors.push(`La vigencia de la posición superior «${parent.code}» no es compatible con la de esta posición`);
      }
    }

    // Centros de costo: principal y distribución (empresa, estado y vigencia; reglas de la distribución).
    if (has('costCenterAllocations') || changed('costCenterId')) {
      const allocs = (dto.costCenterAllocations ?? (current ? (await this.prisma.positionCostCenterAllocation.findMany({ where: { positionId: current.id as string }, select: { costCenterId: true, percentage: true } })).map((a) => ({ costCenterId: a.costCenterId, percentage: Number(a.percentage) })) : []));
      errors.push(...allocationErrors(merged('costCenterId'), allocs));
      const before = current ? new Set([(current.costCenterId as string | null) ?? '', ...(await this.prisma.positionCostCenterAllocation.findMany({ where: { positionId: current.id as string }, select: { costCenterId: true } })).map((a) => a.costCenterId)]) : new Set<string>();
      const ids = [...new Set([merged('costCenterId'), ...allocs.map((a) => a.costCenterId)].filter((x): x is string => !!x))];
      const ccs = ids.length ? await this.prisma.costCenter.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, legalEntityId: true, status: true, effectiveFrom: true, effectiveTo: true } }) : [];
      for (const id of ids) {
        const c = ccs.find((x) => x.id === id);
        if (!c) { errors.push('Un centro de costo indicado no existe'); continue; }
        if (before.has(id)) continue; // ya asignado: se conserva (no se reescribe la historia)
        if (c.legalEntityId && c.legalEntityId !== legalEntityId) errors.push(`El centro de costo «${c.code}» pertenece a otra empresa`);
        else if (c.status !== 'ACTIVE') errors.push(`El centro de costo «${c.code}» no está activo`);
        else if (!referenceValidFor(c, period)) errors.push(`El centro de costo «${c.code}» no está vigente en el período de la posición`);
      }
    }
    if (errors.length) throw new BadRequestException([...new Set(errors)].join('; '));
    return deviations;
  }

  private data(dto: Partial<CreatePositionDto>) {
    const d = normalizeEffectiveDates(Object.fromEntries(SCALAR_KEYS.filter((k) => (dto as Record<string, unknown>)[k] !== undefined).map((k) => [k, (dto as Record<string, unknown>)[k]])) as Record<string, unknown>) as Record<string, unknown>;
    for (const k of ['costCenterId', 'parentPositionId', 'salaryBandId', 'sectorProfileId', 'classificationOverrideReason', 'budgetPeriodicity', ...Object.keys(CATALOG_FIELDS)]) if (d[k] === '') d[k] = null;
    if (typeof d.classificationOverrideReason === 'string') d.classificationOverrideReason = d.classificationOverrideReason.trim() || null;
    return d;
  }

  private async writeRelations(tx: Tx, id: string, dto: Partial<CreatePositionDto>) {
    if (dto.costCenterAllocations) {
      await tx.positionCostCenterAllocation.deleteMany({ where: { positionId: id } });
      if (dto.costCenterAllocations.length) await tx.positionCostCenterAllocation.createMany({ data: dto.costCenterAllocations.map((a) => ({ positionId: id, costCenterId: a.costCenterId, percentage: a.percentage })) });
    }
    if (dto.professionalRequirements) {
      await tx.positionProfessionalRequirement.deleteMany({ where: { positionId: id } });
      if (dto.professionalRequirements.length) await tx.positionProfessionalRequirement.createMany({ data: dto.professionalRequirements.map((r) => ({ positionId: id, catalogItemId: r.catalogItemId, mandatory: r.mandatory ?? true, notes: r.notes?.trim() || null })) });
    }
    if (dto.laborRegimeIds) {
      await tx.positionLaborRegime.deleteMany({ where: { positionId: id } });
      if (dto.laborRegimeIds.length) await tx.positionLaborRegime.createMany({ data: [...new Set(dto.laborRegimeIds)].map((laborRegimeId) => ({ positionId: id, laborRegimeId })) });
    }
  }

  /** DOC-02: empresa de una unidad y estado de versiones (para el control documental del controlador). */
  async unitEntity(departmentId: string) { return (await this.prisma.department.findUnique({ where: { id: departmentId }, select: { legalEntityId: true } }))?.legalEntityId ?? null; }
  async versionState(id: string) {
    const p = await this.prisma.position.findUnique({ where: { id }, select: { status: true, legalEntityId: true, versions: { orderBy: { version: 'desc' }, take: 1, select: { version: true, approvalStatus: true } } } });
    return p ? { status: p.status, legalEntityId: p.legalEntityId, latest: p.versions[0] ?? null } : null;
  }

  async create(dto: CreatePositionDto, actingUserEmail: string, user?: AuthenticatedUser) {
    const unit = await this.prisma.department.findUnique({ where: { id: dto.departmentId }, select: { legalEntityId: true } });
    if (!unit) throw new BadRequestException('La unidad organizacional no existe');
    await this.assertScope(user, unit.legalEntityId);
    await this.validate(dto);
    await this.validateRegimes(dto, null);
    await this.validateSpecialties(dto, null);
    const deviations = await this.validateStructure(dto, null, unit.legalEntityId);
    const data = this.data(dto);
    if (deviations && !deviations.length) data.classificationOverrideReason = null; // sin excepción no se guarda justificación
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.context(tx, actingUserEmail, dto.reason || 'Creación de la posición', dto.effectiveDate ?? dto.effectiveFrom);
        const p = await tx.position.create({ data: { staffingDefined: true, ...(data as Prisma.PositionUncheckedCreateInput), createdBy: actingUserEmail, updatedBy: actingUserEmail } });
        await this.writeRelations(tx, p.id, dto);
        return p;
      });
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      rethrowAsHttpError(err);
    }
  }

  // ── Capacidad, ocupación y cobertura (desde contratos vigentes) ───────
  /**
   * A una fecha y por posición: (1) capacidad autorizada; (2) ocupación contractual (contratos TITULAR,
   * horas efectivas con anexos y eventos); (3) ausencia temporal (titulares con ausencia aprobada o
   * licencia médica); (4) cobertura efectiva (titulares presentes + horas de reemplazos); (5) capacidad
   * disponible. Los reemplazos no consumen dotación. Advierte reemplazos que requieren revisión.
   */
  async occupancy(positionIds: string[], on: string, db: Tx | PrismaService = this.prisma) {
    const day = new Date(`${on}T00:00:00Z`);
    const [positions, contracts] = await Promise.all([
      db.position.findMany({ where: { id: { in: positionIds } }, select: { id: true, authorizedSlots: true, authorizedWeeklyHours: true, referenceWeeklyHours: true, staffingDefined: true } }),
      db.contract.findMany({ where: { positionId: { in: positionIds }, startDate: { lte: day }, OR: [{ endDate: null }, { endDate: { gte: day } }] },
        select: { id: true, positionId: true, employeeId: true, startDate: true, endDate: true, weeklyHours: true, coverageType: true, replacesContractId: true, coveredWeeklyHours: true, employee: { select: { firstName: true, lastName: true } } } }),
    ]);
    const terms = await this.payrollData.contractTerms(contracts, on, db);
    const employees = [...new Set(contracts.map((c) => c.employeeId))];
    const [leaves, medical] = employees.length ? await Promise.all([
      db.leave.findMany({ where: { employeeId: { in: employees }, status: 'APPROVED', startDate: { lte: day }, endDate: { gte: day } }, select: { employeeId: true, type: true } }),
      db.medicalLeave.findMany({ where: { employeeId: { in: employees }, annulledAt: null, adminStatus: { not: 'RECHAZADA' }, startDate: { lte: day }, endDate: { gte: day } }, select: { employeeId: true, leaveNumber: true } }),
    ]) : [[], []];
    const absent = new Map<string, string>();
    for (const l of leaves) absent.set(l.employeeId, `ausencia ${l.type}`);
    for (const m of medical) absent.set(m.employeeId, `licencia médica ${m.leaveNumber}`);
    const hoursOf = (c: (typeof contracts)[number]) => terms.get(c.id)?.weeklyHours ?? c.weeklyHours;
    const out = new Map<string, ReturnType<typeof summary>>();
    const summary = (p: (typeof positions)[number], cs: typeof contracts) => {
      const holders = cs.filter((c) => c.coverageType !== 'REEMPLAZO'), repl = cs.filter((c) => c.coverageType === 'REEMPLAZO');
      const hours = holders.reduce((a, c) => a + hoursOf(c), 0);
      const absentHolders = holders.filter((c) => absent.has(c.employeeId));
      const absentHours = absentHolders.reduce((a, c) => a + hoursOf(c), 0);
      const coverageHours = repl.reduce((a, c) => a + Number(c.coveredWeeklyHours ?? 0), 0);
      const authorizedHours = num(p.authorizedWeeklyHours), ref = num(p.referenceWeeklyHours);
      const byId = new Map(cs.map((c) => [c.id, c]));
      const review: string[] = [];
      for (const r of repl) {
        const covered = r.replacesContractId ? byId.get(r.replacesContractId) : undefined;
        if (!covered) review.push(`El reemplazo ${r.id} cubre un contrato que ya no está vigente: revise su término`);
        else if (!absent.has(covered.employeeId)) review.push(`El reemplazo ${r.id} cubre a un colaborador sin ausencia vigente: revise si corresponde mantenerlo`);
      }
      return {
        staffingDefined: p.staffingDefined,
        authorizedSlots: p.authorizedSlots, authorizedHours, referenceHours: ref, authorizedFte: authorizedHours !== null && ref ? Math.round((authorizedHours / ref) * 1000) / 1000 : null,
        occupiedSlots: holders.length, occupiedHours: hours, occupiedFte: ref ? Math.round((hours / ref) * 1000) / 1000 : null, employees: new Set(holders.map((c) => c.employeeId)).size,
        absentSlots: absentHolders.length, absentHours, coverageContracts: repl.length, coverageHours,
        effectiveCoverageHours: Math.round((hours - absentHours + coverageHours) * 100) / 100, uncoveredAbsentHours: Math.max(0, Math.round((absentHours - coverageHours) * 100) / 100),
        availableSlots: Math.max(0, p.authorizedSlots - holders.length), availableHours: authorizedHours === null ? null : Math.round((authorizedHours - hours) * 100) / 100,
        status: holders.length === 0 ? 'VACANTE' : (authorizedHours !== null ? hours < authorizedHours : holders.length < p.authorizedSlots) ? 'PARCIAL' : 'OCUPADA',
        overAllocated: p.staffingDefined && (holders.length > p.authorizedSlots || (authorizedHours !== null && hours > authorizedHours + 0.001)),
        reviewWarnings: review,
        contracts: cs.map((c) => ({ id: c.id, employeeId: c.employeeId, employeeName: `${c.employee.firstName} ${c.employee.lastName}`, startDate: dayOfDate(c.startDate), endDate: c.endDate ? dayOfDate(c.endDate) : null, weeklyHours: hoursOf(c), coverageType: c.coverageType,
          replacesContractId: c.replacesContractId, coveredWeeklyHours: num(c.coveredWeeklyHours), absence: absent.get(c.employeeId) ?? null })),
      };
    };
    for (const p of positions) out.set(p.id, summary(p, contracts.filter((c) => c.positionId === p.id)));
    return out;
  }

  // ── POS-03: contratación desde la posición ─────────────────────────────
  /**
   * Validación al formalizar o modificar un contrato en la posición: posición y unidad vigentes al
   * inicio, régimen permitido y capacidad. Un TITULAR no puede exceder cupos ni horas autorizadas en
   * ningún momento de su vigencia (solo si la dotación está definida). Un REEMPLAZO cubre horas de un
   * contrato de la misma posición sin consumir dotación: no supera las horas del contrato cubierto (sumando
   * los demás reemplazos simultáneos) ni las del propio reemplazante. Devuelve la versión de la posición.
   */
  async hiringCheck(i: { positionId: string; laborRegimeId: string; startDate: Date; endDate: Date | null; weeklyHours: number; coverageType?: string | null; replacesContractId?: string | null; coveredWeeklyHours?: number | null; excludeContractId?: string; requireOperative?: boolean }, db: Tx | PrismaService = this.prisma) {
    const p = await db.position.findUnique({ where: { id: i.positionId }, include: { department: { select: { status: true, name: true } }, laborRegimes: { select: { laborRegimeId: true } } } });
    if (!p) throw new BadRequestException('La posición no existe');
    const start = dayOfDate(i.startDate), end = i.endDate ? dayOfDate(i.endDate) : null;
    if (p.status !== 'ACTIVE' || p.department.status !== 'ACTIVE') throw new BadRequestException('La posición o su unidad organizacional no están vigentes');
    if (p.laborRegimes.length && !p.laborRegimes.some((r) => r.laborRegimeId === i.laborRegimeId)) throw new BadRequestException(`El régimen laboral del contrato no está permitido en la posición ${p.code}`);
    const warnings: string[] = [];
    // Vigencia de la posición al inicio del contrato: exigida en posiciones con dotación definida; en las
    // existentes (cargadas con vigencias posteriores a contratos históricos) solo se advierte.
    if ((p.effectiveFrom && dayOfDate(p.effectiveFrom) > start) || (p.effectiveTo && dayOfDate(p.effectiveTo) < start)) {
      if (p.staffingDefined) throw new BadRequestException(`La posición ${p.code} no está vigente al inicio del contrato (${start})`);
      warnings.push(`La posición ${p.code} no está vigente al inicio del contrato (${start}): revise su vigencia`);
    }
    const overlap = { positionId: i.positionId, ...(i.excludeContractId ? { id: { not: i.excludeContractId } } : {}), ...(end ? { startDate: { lte: new Date(`${end}T00:00:00Z`) } } : {}), OR: [{ endDate: null }, { endDate: { gte: new Date(`${start}T00:00:00Z`) } }] };
    if ((i.coverageType ?? 'TITULAR') === 'TITULAR') {
      if (p.staffingDefined) {
        const others = await db.contract.findMany({ where: { ...overlap, coverageType: 'TITULAR' }, select: { id: true, startDate: true, endDate: true, weeklyHours: true } });
        // Puntos de control: inicio del contrato y cada inicio de otro titular dentro de su vigencia.
        const points = [...new Set([start, ...others.map((o) => dayOfDate(o.startDate)).filter((d) => d > start && (!end || d <= end))])];
        for (const d of points) {
          const active = others.filter((o) => dayOfDate(o.startDate) <= d && (!o.endDate || dayOfDate(o.endDate) >= d));
          const terms = await this.payrollData.contractTerms(active, d, db);
          const hours = active.reduce((a, o) => a + (terms.get(o.id)?.weeklyHours ?? o.weeklyHours), 0) + i.weeklyHours;
          if (active.length + 1 > p.authorizedSlots) throw new ConflictException(`Sin cupos disponibles en la posición ${p.code} al ${d}: ${active.length} de ${p.authorizedSlots} ocupados (para cubrir una ausencia registre un reemplazo)`);
          if (p.authorizedWeeklyHours !== null && hours > Number(p.authorizedWeeklyHours) + 0.001) throw new ConflictException(`La jornada excede las horas autorizadas de la posición ${p.code} al ${d}: ${hours} de ${Number(p.authorizedWeeklyHours)} (disponibles ${Number(p.authorizedWeeklyHours) - hours + i.weeklyHours})`);
        }
      } else warnings.push(`La posición ${p.code} no tiene dotación definida: el contrato no se valida contra cupos ni horas`);
    } else {
      if (!i.replacesContractId || !i.coveredWeeklyHours) throw new BadRequestException('Un reemplazo indica el contrato cubierto y las horas cubiertas');
      if (i.coveredWeeklyHours > i.weeklyHours + 0.001) throw new BadRequestException('Las horas cubiertas no pueden superar la jornada del contrato de reemplazo');
      const covered = await db.contract.findUnique({ where: { id: i.replacesContractId }, select: { id: true, positionId: true, employeeId: true, startDate: true, endDate: true, weeklyHours: true, coverageType: true, coveredWeeklyHours: true } });
      if (!covered || covered.positionId !== i.positionId) throw new BadRequestException('El contrato cubierto debe ser de la misma posición');
      if (dayOfDate(covered.startDate) > start || (covered.endDate && dayOfDate(covered.endDate) < start)) throw new BadRequestException('El contrato cubierto no está vigente al inicio del reemplazo');
      const base = covered.coverageType === 'REEMPLAZO' ? Number(covered.coveredWeeklyHours) : (await this.payrollData.contractTerms([covered], start, db)).get(covered.id)?.weeklyHours ?? covered.weeklyHours;
      const siblings = await db.contract.findMany({ where: { ...overlap, coverageType: 'REEMPLAZO', replacesContractId: covered.id }, select: { coveredWeeklyHours: true } });
      const used = siblings.reduce((a, x) => a + Number(x.coveredWeeklyHours), 0);
      if (used + i.coveredWeeklyHours > base + 0.001) throw new ConflictException(`Las horas cubiertas (${used + i.coveredWeeklyHours}) superan las del contrato cubierto (${base}): los reemplazos no incrementan la dotación`);
      const abs = await db.leave.count({ where: { employeeId: covered.employeeId, status: 'APPROVED', startDate: { lte: new Date(`${end ?? '9999-12-31'}T00:00:00Z`) }, endDate: { gte: new Date(`${start}T00:00:00Z`) } } })
        + await db.medicalLeave.count({ where: { employeeId: covered.employeeId, annulledAt: null, adminStatus: { not: 'RECHAZADA' }, startDate: { lte: new Date(`${end ?? '9999-12-31'}T00:00:00Z`) }, endDate: { gte: new Date(`${start}T00:00:00Z`) } } });
      if (!abs) warnings.push('El colaborador cubierto no registra ausencia ni licencia en el período del reemplazo: revise la causa de la cobertura');
    }
    // DOC-02: el uso operacional se vincula a la versión APROBADA vigente a la fecha de inicio (aprobación y vigencia son
    // eventos distintos). Las versiones históricas «No sometidas» siguen operando mientras se regularizan.
    const vs = await db.positionVersion.findMany({ where: { positionId: i.positionId }, orderBy: { version: 'desc' }, select: { id: true, version: true, approvalStatus: true, effectiveDate: true } });
    const op = operativeVersion(vs, start, { allowLegacy: legacyPositionVersionsAllowed() });
    const v = op.version, approved = op.legacy ? null : op.version;
    if (!v && i.requireOperative !== false) {
      if (op.legacyBlocked) throw new BadRequestException(`La posición ${p.code} solo tiene la versión histórica ${op.legacyBlocked.version}, no sometida a aprobación: regularícela (documento de origen, revisión, aprobación y firma) antes de usarla en un contrato`);
      const future = vs.find((x) => x.approvalStatus === 'APROBADA');
      throw new BadRequestException(future ? `La versión ${future.version} de la posición ${p.code} está aprobada pero rige desde ${dayOfDate(future.effectiveDate)}: no puede usarse antes de su fecha efectiva`
        : `La posición ${p.code} no tiene una versión aprobada y vigente: su uso operacional exige completar la revisión, aprobación y firma`);
    }
    if (v && !approved) warnings.push(`La posición opera con su versión histórica ${v.version}, pendiente de regularización documental`);
    if (v && vs[0] && vs[0].id !== v.id) warnings.push(`La versión ${vs[0].version} de la posición está en trámite o aún no rige: el contrato se vincula a la versión ${v.version}`);
    return { positionVersionId: v?.id ?? null, positionVersion: v?.version ?? null, warnings };
  }

  /** Datos que la posición aporta al contrato (estructurales heredados) y su capacidad, para el formulario. */
  async hiringContext(id: string, on: string, laborRegimeId?: string, user?: AuthenticatedUser) {
    const p = await this.findOne(id, user);
    const unitPath: Array<{ id: string; code: string | null; name: string; level: number }> = [];
    type Node = { id: string; code: string | null; name: string; level: number; parent?: Node | null };
    let u: Node | null = p.department as unknown as Node;
    while (u) { unitPath.unshift({ id: u.id, code: u.code, name: u.name, level: u.level }); u = u.parent ?? null; }
    const labels = p.legalEntityId ? await this.prisma.orgLevelLabel.findMany({ where: { legalEntityId: p.legalEntityId } }) : [];
    const capacity = (await this.occupancy([id], on)).get(id)!;
    const regimeAllowed = !laborRegimeId || !p.laborRegimes.length || p.laborRegimes.some((r) => r.laborRegimeId === laborRegimeId);
    const warnings = [...capacity.reviewWarnings];
    if (!regimeAllowed) warnings.push('El régimen laboral seleccionado no está permitido en la posición');
    if (p.status !== 'ACTIVE') warnings.push('La posición no está activa');
    if (!p.staffingDefined) warnings.push('La posición no tiene dotación definida (no se validan cupos ni horas)');
    else if (capacity.availableSlots === 0 || capacity.availableHours === 0) warnings.push('Sin capacidad disponible para un titular: solo se admiten reemplazos de contratos con ausencia');
    const ref = num(p.referenceWeeklyHours);
    return {
      positionId: p.id, positionVersionId: p.versions[0]?.id ?? null, positionVersion: p.versions[0]?.version ?? null,
      inherited: {
        code: p.code, title: p.title, cargo: p.cargo ? { id: p.cargo.id, code: p.cargo.code, name: p.cargo.name } : null,
        unitPath: unitPath.map((x) => ({ ...x, levelName: labels.find((l) => l.level === x.level)?.name ?? null })),
        establishment: p.establishment ? { id: p.establishment.id, name: p.establishment.name } : null, workplace: p.workplace ? { id: p.workplace.id, name: p.workplace.name } : null,
        costCenter: p.costCenter ? { id: p.costCenter.id, code: p.costCenter.code, name: p.costCenter.name } : null,
        costCenterAllocations: p.costCenterAllocations.map((a) => ({ costCenterId: a.costCenterId, code: a.costCenter.code, name: a.costCenter.name, percentage: Number(a.percentage) })),
        salaryBand: p.salaryBand ? { code: p.salaryBand.code, name: p.salaryBand.name, currency: p.salaryBand.currency, min: Number(p.salaryBand.minValue), reference: Number(p.salaryBand.referenceValue), max: Number(p.salaryBand.maxValue), periodicity: p.salaryBand.periodicity, referenceWeeklyHours: num(p.salaryBand.referenceWeeklyHours) } : null,
        grade: p.grade?.name ?? null, workdayModality: p.workdayModality?.name ?? null, responsibilityLevel: p.responsibilityLevel?.name ?? null,
        requirements: p.requirements ?? null, sectorProfile: p.sectorProfile ? { id: p.sectorProfile.id, code: p.sectorProfile.code, name: p.sectorProfile.name, version: p.sectorProfile.version } : null, sectorAttributes: p.sectorAttributes ?? null,
        allowedLaborRegimes: p.laborRegimes.map((r) => r.laborRegime),
      },
      capacity,
      suggested: { costCenterId: p.costCenterId ?? null, weeklyHours: capacity.availableHours !== null ? Math.min(capacity.availableHours, ref ?? capacity.availableHours) : ref, regimeAllowed },
      warnings,
    };
  }

  async findAll(q: { legalEntityId?: string; departmentId?: string; status?: string; q?: string; on?: string } = {}, user?: AuthenticatedUser) {
    const scope = await this.scope(user);
    const rows = await this.prisma.position.findMany({
      where: { AND: [scope ? { legalEntityId: { in: scope } } : {}, q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}, q.departmentId ? { departmentId: q.departmentId } : {},
        q.status ? { status: q.status as 'ACTIVE' | 'INACTIVE' } : {}, q.q ? { OR: [{ code: { contains: q.q, mode: 'insensitive' } }, { title: { contains: q.q, mode: 'insensitive' } }] } : {}] },
      include: { department: true, cargo: true, costCenter: true, salaryBand: { select: { code: true, name: true, minValue: true, referenceValue: true, maxValue: true, currency: true, periodicity: true } }, positionType: { select: { code: true, name: true } },
        physicalLocation: { select: { id: true, code: true, name: true } }, parentPosition: { select: { id: true, code: true, title: true } } },
      orderBy: { title: 'asc' },
    });
    const occ = await this.occupancy(rows.map((r) => r.id), q.on ?? dayOfDate(new Date()));
    return rows.map((r) => ({ ...r, capacity: occ.get(r.id) }));
  }

  async findOne(id: string, user?: AuthenticatedUser) {
    const position = await this.prisma.position.findUnique({
      where: { id },
      include: {
        department: { include: { parent: { include: { parent: true } } } }, costCenter: true, salaryBand: true, sectorProfile: true,
        // Ficha PDF: empresa (identificación y logotipo) y clasificación del cargo.
        legalEntity: { select: { id: true, code: true, name: true, legalName: true, rut: true, address: true, city: true } },
        cargo: { include: { occupationalFamily: { select: { code: true, name: true } }, classification: { select: { code: true, name: true } }, responsibilityLevel: { select: { code: true, name: true } }, professionalCategory: { select: { code: true, name: true } }, competencyProfile: { select: { code: true, name: true } } } }, parentPosition: { select: { id: true, code: true, title: true } },
        childPositions: { select: { id: true, code: true, title: true, status: true } }, positionType: true, occupationalFamily: true, establishment: true, workplace: true, physicalLocation: true, responsibilityLevel: true, grade: true,
        workdayModality: true, adminStatus: true, budgetStatus: true, laborRegimes: { include: { laborRegime: { select: { id: true, code: true, name: true } } } },
        costCenterAllocations: { include: { costCenter: { select: { id: true, code: true, name: true } } } }, versions: { orderBy: { version: 'desc' } },
        professionalRequirements: { include: { catalogItem: { select: { id: true, catalogType: true, code: true, name: true, status: true, parent: { select: { id: true, code: true, name: true } } } } } },
      },
    });
    if (!position) throw new NotFoundException('Posición no encontrada');
    await this.assertScope(user, position.legalEntityId);
    const capacity = (await this.occupancy([id], dayOfDate(new Date()))).get(id);
    // REG-POS: regímenes que no pueden excluirse por estar en contratos vigentes de la posición.
    return { ...position, capacity, laborRegimesInUse: await this.regimesInUse(id) };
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
    await this.validateRegimes(dto, id);
    await this.validateSpecialties(dto, { id, effectiveFrom: current.effectiveFrom ?? new Date(), effectiveTo: current.effectiveTo });
    const deviations = await this.validateStructure(dto, current as unknown as Record<string, unknown>, current.legalEntityId);
    const data = this.data(dto);
    if (deviations && !deviations.length) data.classificationOverrideReason = null;
    // La reducción de cupos u horas no puede dejar contratos vigentes fuera de la capacidad autorizada.
    if (dto.authorizedSlots !== undefined || dto.authorizedWeeklyHours !== undefined) {
      const occ = (await this.occupancy([id], dayOfDate(new Date()))).get(id)!;
      if (dto.authorizedSlots !== undefined && occ.occupiedSlots > dto.authorizedSlots) throw new ConflictException(`La posición tiene ${occ.occupiedSlots} contrato(s) vigente(s): no puede autorizar menos cupos`);
      if (dto.authorizedWeeklyHours !== undefined && occ.occupiedHours > dto.authorizedWeeklyHours + 0.001) throw new ConflictException(`La posición tiene ${occ.occupiedHours} horas ocupadas por contratos vigentes: no puede autorizar menos`);
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.context(tx, actingUserEmail, dto.reason || 'Modificación de la posición', dto.effectiveDate);
        const updated = await tx.position.update({ where: { id }, data: { ...data, updatedBy: actingUserEmail } });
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
