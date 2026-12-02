import { BadRequestException, Body, ConflictException, Controller, Delete, Get, Injectable, NotFoundException, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ArrayMaxSize, IsArray, IsNumber, IsObject, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { ProtectOwnRemuneration } from '../common/identity/own-remuneration.guard.js';
import { reviewHiring, type HiringData } from './regime-review.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { assertPersonVisible } from '../common/security/person-visibility.js';
import { recordMaintainerAudit } from '../common/maintainer-audit/maintainer-audit.js';
import { IMPLEMENTED_ENGINE_REGIMES } from '../payroll/regime-resolver.js';
import type { PayrollEngineRegime } from '../generated/prisma/enums.js';
import { classifyHiring } from './regime-classification.js';
import { contractValidity } from './agreement-validity.js';
import { todayCivil } from '../common/time/time.js';

export class HiringCheckDto {
  @IsString({ message: 'Seleccione el empleador' }) legalEntityId: string;
  @IsString({ message: 'Seleccione el régimen laboral' }) laborRegimeId: string;
  @IsOptional() @IsString() employeeId?: string;
  @IsOptional() @IsString() staffCategoryId?: string;
  @IsOptional() @IsString() contractTypeId?: string;
}

export class HiringReviewDto {
  @IsString({ message: 'Seleccione el empleador' }) legalEntityId: string;
  @IsString({ message: 'Seleccione el régimen laboral' }) laborRegimeId: string;
  @IsString({ message: 'Seleccione el colaborador' }) employeeId: string;
  @IsOptional() @IsString() contractTypeId?: string | null;
  @IsOptional() @IsObject() data?: Record<string, unknown>;
}

export class HiringDraftUpdateDto {
  @IsOptional() @IsString() contractTypeId?: string | null;
  @IsOptional() @IsObject() data?: Record<string, unknown>;
}

export class StaffingBudgetDto {
  @IsString() legalEntityId: string;
  @IsString() laborRegimeId: string;
  @IsString() @MaxLength(10) validFrom: string;
  @IsOptional() @IsString() @MaxLength(10) validTo?: string | null;
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Total de horas inválido' }) @Min(0.5) totalWeeklyHours: number;
  @IsString({ message: 'Indique el acto que fija la dotación' }) @MaxLength(200) instrumentReference: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class StaffingCloseDto {
  @IsString() @MaxLength(10) validTo: string;
  @IsString({ message: 'Indique el motivo' }) @MaxLength(300) reason: string;
}

export class DraftDiscardDto {
  @IsString({ message: 'Indique el motivo del descarte' }) @MaxLength(300) reason: string;
}

/** Datos admitidos en un borrador (lista cerrada; nada se interpreta como código). */
const TEXT_KEYS = ['staffCategoryId', 'positionId', 'costCenterId', 'startDate', 'endDate', 'apsCategoryId', 'facilityId', 'cause', 'replacedName', 'replacedContractId', 'absenceCause', 'functionsDescription', 'establishment', 'schedule', 'teachingLevel'] as const;
const NUMBER_KEYS = ['weeklyHours', 'teachingHours', 'baseSalary', 'level'] as const;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export function sanitizeHiringData(raw: Record<string, unknown> | undefined): HiringData {
  const out: Record<string, unknown> = {};
  const src = raw ?? {};
  for (const k of TEXT_KEYS) {
    const v = src[k];
    if (v === undefined || v === null || v === '') continue;
    if (typeof v !== 'string' || v.length > 500) throw new BadRequestException(`Dato inválido: ${k}`);
    if ((k === 'startDate' || k === 'endDate') && !DAY.test(v)) throw new BadRequestException(`Fecha inválida: ${k}`);
    out[k] = v.trim();
  }
  for (const k of NUMBER_KEYS) {
    const v = src[k];
    if (v === undefined || v === null || v === '') continue;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 100_000_000) throw new BadRequestException(`Dato numérico inválido: ${k}`);
    out[k] = n;
  }
  const checks = src.requirementChecks;
  if (checks !== undefined && checks !== null) {
    if (typeof checks !== 'object' || Array.isArray(checks)) throw new BadRequestException('Requisitos inválidos');
    const entries = Object.entries(checks as Record<string, unknown>);
    if (entries.length > 50 || entries.some(([k, v]) => !/^[A-Z0-9_]{1,40}$/.test(k) || typeof v !== 'boolean')) throw new BadRequestException('Requisitos inválidos');
    out.requirementChecks = Object.fromEntries(entries);
  }
  return out as HiringData;
}

export class EmployerRegimesDto {
  @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) laborRegimeIds: string[];
  @IsString({ message: 'Indique el motivo del cambio' }) @MaxLength(300) reason: string;
}

/**
 * MREG-01 — Contratos laborales multirrégimen (fase 1): perfiles de contratación por régimen,
 * campos comunes y específicos, instrumentos, compatibilidad empleador–régimen y verificación de
 * la clasificación. El estado OPERATIVO/PREPARADO no se cambia desde aquí (solo por migración).
 */
@Injectable()
export class ContractRegimesService {
  constructor(private readonly prisma: PrismaService, private readonly scope: EmployerScopeService) {}

  async profiles() {
    const rows = await this.prisma.contractRegimeProfile.findMany({
      orderBy: { sequence: 'asc' },
      include: {
        laborRegime: { select: { id: true, code: true, name: true, mainNorm: true, isActive: true, engineRegime: true, _count: { select: { contracts: true } } } },
        fields: { where: { isActive: true }, orderBy: { sequence: 'asc' }, include: { source: true } },
        instruments: { orderBy: { sequence: 'asc' }, include: { source: true } },
        modalities: { where: { isActive: true }, orderBy: { sequence: 'asc' }, include: { contractType: { select: { id: true, code: true, name: true, isActive: true } }, source: true } },
        rules: { orderBy: { code: 'asc' }, include: { source: true } },
        requirements: { orderBy: { sequence: 'asc' }, include: { source: true } },
        source: true,
      },
    });
    const ids = rows.map((r) => r.laborRegimeId);
    const [categories, types, matrices] = await Promise.all([
      this.prisma.staffCategory.findMany({ where: { laborRegimeId: { in: ids } }, select: { id: true, code: true, name: true, laborRegimeId: true, isActive: true }, orderBy: { code: 'asc' } }),
      this.prisma.contractType.findMany({ where: { laborRegimeId: { in: ids } }, select: { id: true, code: true, name: true, laborRegimeId: true, isActive: true, requiresEndDate: true }, orderBy: { code: 'asc' } }),
      this.prisma.contractMatrix.groupBy({ by: ['legalRegimeId'], where: { documentType: 'CONTRATO', status: 'ACTIVE', legalRegimeId: { in: ids } }, _count: true }),
    ]);
    return rows.map((p) => ({
      id: p.id, code: p.code, name: p.name, description: p.description, hiringStatus: p.hiringStatus,
      blockedMessage: p.blockedMessage, formalizationEnabled: p.hiringStatus === 'OPERATIVO',
      laborRegime: { ...p.laborRegime, contracts: p.laborRegime._count.contracts, _count: undefined },
      payrollCalculation: !!p.laborRegime.engineRegime && IMPLEMENTED_ENGINE_REGIMES.has(p.laborRegime.engineRegime as PayrollEngineRegime),
      staffCategories: categories.filter((c) => c.laborRegimeId === p.laborRegimeId),
      contractTypes: types.filter((t) => t.laborRegimeId === p.laborRegimeId),
      activeMatrices: matrices.find((m) => m.legalRegimeId === p.laborRegimeId)?._count ?? 0,
      fields: p.fields, instruments: p.instruments, source: p.source, employerNatures: p.employerNatures,
      modalities: p.modalities.map((m) => ({ ...m, staffingShareMaxPct: m.staffingShareMaxPct === null ? null : Number(m.staffingShareMaxPct) })),
      rules: p.rules.map((r) => ({ ...r, valueMin: r.valueMin === null ? null : Number(r.valueMin), valueMax: r.valueMax === null ? null : Number(r.valueMax) })),
      requirements: p.requirements,
    }));
  }

  /** Empleadores del alcance del operador con sus regímenes configurados (segregación por empleador). */
  async employers() {
    const les = await this.prisma.legalEntity.findMany({
      where: await this.scope.where('id'), select: { id: true, code: true, name: true, status: true, employerNature: true, laborRegimesAllowed: { select: { laborRegimeId: true } } }, orderBy: { name: 'asc' },
    });
    return les.map(({ laborRegimesAllowed, ...le }) => ({ ...le, configured: laborRegimesAllowed.length > 0, laborRegimeIds: laborRegimesAllowed.map((r) => r.laborRegimeId) }));
  }

  /** Regímenes configurados para el empleador (null = sin configuración). */
  async employerRegimeIds(legalEntityId: string, db: Pick<PrismaService, 'legalEntityLaborRegime'> = this.prisma): Promise<string[] | null> {
    const rows = await db.legalEntityLaborRegime.findMany({ where: { legalEntityId }, select: { laborRegimeId: true } });
    return rows.length ? rows.map((r) => r.laborRegimeId) : null;
  }

  async employerRegimes(legalEntityId: string) {
    await this.scope.assert([legalEntityId]);
    const le = await this.prisma.legalEntity.findUnique({ where: { id: legalEntityId }, select: { id: true, name: true } });
    if (!le) throw new NotFoundException('Empleador no encontrado');
    return { legalEntity: le, configured: (await this.employerRegimeIds(legalEntityId)) !== null, laborRegimeIds: (await this.employerRegimeIds(legalEntityId)) ?? [] };
  }

  async setEmployerRegimes(legalEntityId: string, dto: EmployerRegimesDto, user: AuthenticatedUser) {
    await this.scope.assert([legalEntityId]);
    const le = await this.prisma.legalEntity.findUnique({ where: { id: legalEntityId }, select: { id: true, name: true } });
    if (!le) throw new NotFoundException('Empleador no encontrado');
    const ids = [...new Set(dto.laborRegimeIds)];
    const known = await this.prisma.laborRegime.findMany({ where: { id: { in: ids } }, select: { id: true, code: true } });
    if (known.length !== ids.length) throw new BadRequestException('Régimen laboral inexistente');
    if (known.some((r) => r.code === 'HONORARIOS')) throw new BadRequestException('Honorarios no es un régimen de contratación laboral: se administra en su módulo');
    if (!dto.reason?.trim()) throw new BadRequestException('Indique el motivo del cambio');
    const before = await this.employerRegimeIds(legalEntityId);
    return this.prisma.$transaction(async (tx) => {
      await tx.legalEntityLaborRegime.deleteMany({ where: { legalEntityId } });
      if (ids.length) await tx.legalEntityLaborRegime.createMany({ data: ids.map((laborRegimeId) => ({ legalEntityId, laborRegimeId, createdBy: user?.email ?? null })) });
      await recordMaintainerAudit(tx, {
        entity: 'LegalEntityLaborRegime', entityId: legalEntityId, action: 'MODIFICACION', performedBy: user?.email ?? 'sistema', reason: dto.reason.trim(),
        before: { laborRegimes: before }, after: { laborRegimes: ids.length ? known.map((r) => r.code) : null },
      });
      return { legalEntity: le, configured: ids.length > 0, laborRegimeIds: ids };
    });
  }

  /** Clasificación de una relación: lo usa la verificación de la interfaz y el alta/cambio de contratos. */
  async classify(i: { legalEntityId: string; laborRegimeId: string; staffCategoryId?: string | null; contractTypeId?: string | null }, db: PrismaService = this.prisma) {
    const [regime, profile, employerRegimeIds, le, staffCategory, contractType] = await Promise.all([
      db.laborRegime.findUnique({ where: { id: i.laborRegimeId }, select: { id: true, code: true, name: true, isActive: true, engineRegime: true } }),
      db.contractRegimeProfile.findUnique({ where: { laborRegimeId: i.laborRegimeId }, select: { code: true, name: true, hiringStatus: true, blockedMessage: true, employerNatures: true } }),
      this.employerRegimeIds(i.legalEntityId, db),
      db.legalEntity.findUnique({ where: { id: i.legalEntityId }, select: { name: true, employerNature: true } }),
      i.staffCategoryId ? db.staffCategory.findUnique({ where: { id: i.staffCategoryId }, select: { laborRegimeId: true, isActive: true, code: true } }) : null,
      i.contractTypeId ? db.contractType.findUnique({ where: { id: i.contractTypeId }, select: { laborRegimeId: true, isActive: true, code: true } }) : null,
    ]);
    if (!le) return { profile, regime, result: { formalizable: false, preparatory: false, blockers: ['Empleador inexistente'], blockedMessage: null } };
    return { profile, regime, result: classifyHiring({ regime: regime ? { ...regime, engineRegime: regime.engineRegime ?? null } : null, profile, employerRegimeIds, employerName: le.name, employerNature: le.employerNature, staffCategory, contractType }) };
  }

  /** Exigido por el alta (y el cambio de régimen o empleador) de contratos: nunca se formaliza un régimen preparado. */
  async assertFormalizable(i: { legalEntityId: string; laborRegimeId: string }) {
    const { result } = await this.classify(i);
    if (!result.formalizable) throw new BadRequestException([...result.blockers, ...(result.blockedMessage ? [result.blockedMessage] : [])].join('; '));
  }

  /** Revisión del registro contra la configuración normativa del régimen (pasos 3 y 4). */
  async review(dto: HiringReviewDto) {
    await this.scope.assert([dto.legalEntityId]);
    await assertPersonVisible(this.prisma, this.scope, dto.employeeId);
    const data = sanitizeHiringData(dto.data);
    const c = await this.classify({ legalEntityId: dto.legalEntityId, laborRegimeId: dto.laborRegimeId, staffCategoryId: data.staffCategoryId, contractTypeId: dto.contractTypeId ?? null });
    const profile = await this.prisma.contractRegimeProfile.findUnique({
      where: { laborRegimeId: dto.laborRegimeId },
      include: {
        modalities: { where: { isActive: true }, include: { contractType: true, source: true } },
        rules: { include: { source: true } }, requirements: { include: { source: true } },
        fields: { where: { isActive: true } }, instruments: { include: { source: true }, orderBy: { sequence: 'asc' } },
      },
    });
    if (!profile) return { classification: c.result, review: null, instruments: [] };
    const le = await this.prisma.legalEntity.findUnique({ where: { id: dto.legalEntityId }, select: { employerNature: true } });
    const nature = le?.employerNature ?? null;
    const label = (src: { norm: string; article: string } | null) => (src ? `${src.norm}, ${src.article}` : null);
    const applies = (n: string[]) => !n.length || (!!nature && n.includes(nature));
    const mod = profile.modalities.find((m) => m.contractTypeId === dto.contractTypeId) ?? null;
    if (dto.contractTypeId && !mod) throw new BadRequestException('La modalidad no está configurada para este régimen');
    // Datos derivados con validación de pertenencia (estamento del régimen, contrato reemplazado del mismo empleador).
    const [cat, aps, replaced] = await Promise.all([
      data.staffCategoryId ? this.prisma.staffCategory.findUnique({ where: { id: data.staffCategoryId }, select: { code: true, laborRegimeId: true } }) : null,
      data.apsCategoryId ? this.prisma.apsEmployeeCategory.findUnique({ where: { id: data.apsCategoryId }, select: { code: true } }) : null,
      data.replacedContractId ? this.prisma.contract.findUnique({ where: { id: data.replacedContractId }, select: { legalEntityId: true, endDate: true, employee: { select: { firstName: true, lastName: true } } } }) : null,
    ]);
    if (data.staffCategoryId && (!cat || cat.laborRegimeId !== dto.laborRegimeId)) throw new BadRequestException('La categoría o estamento no pertenece al régimen');
    if (data.apsCategoryId && !aps) throw new BadRequestException('Categoría funcionaria inexistente');
    if (data.replacedContractId && (!replaced || replaced.legalEntityId !== dto.legalEntityId)) throw new BadRequestException('El contrato reemplazado no pertenece al empleador');
    // MREG-06: dotación vigente a la fecha de inicio y horas ya contratadas en la misma modalidad.
    let staffing: { totalHours: number; usedHours: number; reference: string } | null = null;
    if (mod?.staffingShareMaxPct != null) {
      const at = new Date(`${data.startDate ?? todayCivil()}T00:00:00.000Z`);
      const budget = await this.prisma.regimeStaffingBudget.findFirst({ where: { legalEntityId: dto.legalEntityId, laborRegimeId: dto.laborRegimeId, validFrom: { lte: at }, OR: [{ validTo: null }, { validTo: { gte: at } }] }, orderBy: { validFrom: 'desc' } });
      if (budget) {
        const used = await this.prisma.contract.aggregate({ _sum: { weeklyHours: true }, where: { legalEntityId: dto.legalEntityId, laborRegimeId: dto.laborRegimeId, contractTypeId: mod.contractTypeId, isActive: true, startDate: { lte: at }, OR: [{ endDate: null }, { endDate: { gte: at } }] } });
        staffing = { totalHours: Number(budget.totalWeeklyHours), usedHours: used._sum.weeklyHours ?? 0, reference: budget.instrumentReference };
      }
    }
    const review = reviewHiring({
      staffing,
      profile: { code: profile.code, name: profile.name, hiringStatus: profile.hiringStatus, blockedMessage: profile.blockedMessage, employerNatures: profile.employerNatures },
      employerNature: nature,
      modality: mod && { code: mod.contractType.code, name: mod.contractType.name, employerNatures: mod.employerNatures, requiresEndDate: mod.requiresEndDate, requiresReplacement: mod.requiresReplacement,
        causeOptions: mod.causeOptions, durationNote: mod.durationNote, staffingShareMaxPct: mod.staffingShareMaxPct === null ? null : Number(mod.staffingShareMaxPct), staffingShareBlocking: mod.staffingShareBlocking, validationStatus: mod.validationStatus, source: label(mod.source) },
      modalitiesForEmployer: profile.modalities.filter((m) => applies(m.employerNatures)).length,
      rules: profile.rules.map((r) => ({ code: r.code, kind: r.kind, valueMin: r.valueMin === null ? null : Number(r.valueMin), valueMax: r.valueMax === null ? null : Number(r.valueMax),
        categories: r.categories, employerNatures: r.employerNatures, validFrom: r.validFrom ? r.validFrom.toISOString().slice(0, 10) : null, validTo: r.validTo ? r.validTo.toISOString().slice(0, 10) : null,
        validationStatus: r.validationStatus, description: r.description, source: label(r.source)! })),
      fields: profile.fields.map((f) => ({ fieldCode: f.fieldCode, label: f.label, requirement: f.requirement })),
      requirements: profile.requirements.map((q) => ({ code: q.code, label: q.label, kind: q.kind, modalityCode: q.modalityCode, employerNatures: q.employerNatures, source: label(q.source)! })),
      data: { ...data, contractTypeId: dto.contractTypeId ?? null, staffCategoryCode: cat?.code ?? null, apsCategoryCode: aps?.code ?? null,
        replacedEndDate: replaced?.endDate ? replaced.endDate.toISOString().slice(0, 10) : null,
        replacedName: data.replacedName ?? (replaced ? `${replaced.employee.firstName} ${replaced.employee.lastName}` : null) },
    });
    const errors = [...c.result.blockers, ...review.errors];
    return {
      classification: c.result,
      review: { ...review, errors, formalizable: review.formalizable && c.result.formalizable, blockedMessage: c.result.blockedMessage },
      employerNature: nature,
      instruments: profile.instruments.filter((x) => applies(x.employerNatures)).map((x) => ({ code: x.code, name: x.name, status: x.status, documentType: x.documentType, signatureMode: x.signatureMode, source: label(x.source) })),
      data,
    };
  }

  // --- Registros incompletos (borradores) --------------------------------------------------
  async drafts(q: { employeeId?: string; legalEntityId?: string }) {
    const allowed = await this.scope.current();
    return this.prisma.contractHiringDraft.findMany({
      where: { status: 'BORRADOR', ...(q.employeeId ? { employeeId: q.employeeId } : {}), ...(q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}), ...(allowed ? { legalEntityId: { in: allowed } } : {}) },
      include: { employee: { select: { id: true, firstName: true, lastName: true, documentNumber: true } }, legalEntity: { select: { name: true } }, laborRegime: { select: { name: true, code: true } }, contractType: { select: { name: true, code: true } } },
      orderBy: { updatedAt: 'desc' },
    });
  }

  private async ownDraft(id: string) {
    const d = await this.prisma.contractHiringDraft.findUnique({ where: { id } });
    if (!d) throw new NotFoundException('Registro de contratación no encontrado');
    await this.scope.assert([d.legalEntityId]);
    return d;
  }

  async draft(id: string) {
    const d = await this.ownDraft(id);
    return { ...d, current: await this.review({ legalEntityId: d.legalEntityId, laborRegimeId: d.laborRegimeId, employeeId: d.employeeId, contractTypeId: d.contractTypeId, data: d.data as Record<string, unknown> }) };
  }

  async createDraft(dto: HiringReviewDto, user: AuthenticatedUser) {
    const r = await this.review(dto);
    // No se registra una contratación imposible (Honorarios, régimen inactivo, empleador no habilitado).
    if (r.classification.blockers.length) throw new BadRequestException(r.classification.blockers.join('; '));
    const actor = user?.email ?? 'sistema';
    return this.prisma.$transaction(async (tx) => {
      const d = await tx.contractHiringDraft.create({ data: { legalEntityId: dto.legalEntityId, laborRegimeId: dto.laborRegimeId, employeeId: dto.employeeId, contractTypeId: dto.contractTypeId ?? null,
        data: r.data as object, review: r.review as object, createdBy: actor, updatedBy: actor } });
      await recordMaintainerAudit(tx, { entity: 'ContractHiringDraft', entityId: d.id, employeeId: d.employeeId, action: 'ALTA', performedBy: actor, after: { laborRegimeId: d.laborRegimeId, contractTypeId: d.contractTypeId, data: r.data } });
      return { ...d, current: r };
    });
  }

  async updateDraft(id: string, dto: HiringDraftUpdateDto, user: AuthenticatedUser) {
    const d = await this.ownDraft(id);
    if (d.status !== 'BORRADOR') throw new ConflictException('El registro está descartado');
    const r = await this.review({ legalEntityId: d.legalEntityId, laborRegimeId: d.laborRegimeId, employeeId: d.employeeId, contractTypeId: dto.contractTypeId !== undefined ? dto.contractTypeId : d.contractTypeId, data: dto.data ?? (d.data as Record<string, unknown>) });
    const actor = user?.email ?? 'sistema';
    return this.prisma.$transaction(async (tx) => {
      const u = await tx.contractHiringDraft.update({ where: { id }, data: { contractTypeId: dto.contractTypeId !== undefined ? dto.contractTypeId : d.contractTypeId, data: r.data as object, review: r.review as object, updatedBy: actor } });
      await recordMaintainerAudit(tx, { entity: 'ContractHiringDraft', entityId: id, employeeId: d.employeeId, action: 'MODIFICACION', performedBy: actor, before: { contractTypeId: d.contractTypeId, data: d.data }, after: { contractTypeId: u.contractTypeId, data: r.data } });
      return { ...u, current: r };
    });
  }

  async discardDraft(id: string, dto: DraftDiscardDto, user: AuthenticatedUser) {
    const d = await this.ownDraft(id);
    if (d.status !== 'BORRADOR') throw new ConflictException('El registro ya está descartado');
    if (!dto.reason?.trim()) throw new BadRequestException('Indique el motivo del descarte');
    const actor = user?.email ?? 'sistema';
    return this.prisma.$transaction(async (tx) => {
      const u = await tx.contractHiringDraft.update({ where: { id }, data: { status: 'DESCARTADO', updatedBy: actor } });
      await recordMaintainerAudit(tx, { entity: 'ContractHiringDraft', entityId: id, employeeId: d.employeeId, action: 'ANULACION', performedBy: actor, reason: dto.reason.trim() });
      return u;
    });
  }

  // --- MREG-06: dotación por empleador y régimen, con vigencia -------------------------------
  async staffingBudgets(q: { legalEntityId?: string; laborRegimeId?: string }) {
    if (q.legalEntityId) await this.scope.assert([q.legalEntityId]);
    return this.prisma.regimeStaffingBudget.findMany({
      where: { ...(q.legalEntityId ? { legalEntityId: q.legalEntityId } : await this.scope.where('legalEntityId')), ...(q.laborRegimeId ? { laborRegimeId: q.laborRegimeId } : {}) },
      include: { legalEntity: { select: { name: true } }, laborRegime: { select: { name: true, code: true } } }, orderBy: [{ legalEntityId: 'asc' }, { validFrom: 'desc' }],
    });
  }

  async createStaffingBudget(dto: StaffingBudgetDto, user: AuthenticatedUser) {
    await this.scope.assert([dto.legalEntityId]);
    const DAYRE = /^\d{4}-\d{2}-\d{2}$/;
    if (!DAYRE.test(dto.validFrom) || (dto.validTo && !DAYRE.test(dto.validTo))) throw new BadRequestException('Fechas de vigencia inválidas (AAAA-MM-DD)');
    if (dto.validTo && dto.validTo < dto.validFrom) throw new BadRequestException('La vigencia termina antes de comenzar');
    const profile = await this.prisma.contractRegimeProfile.findUnique({ where: { laborRegimeId: dto.laborRegimeId }, select: { modalities: { where: { staffingShareMaxPct: { not: null } }, select: { id: true } } } });
    if (!profile?.modalities.length) throw new BadRequestException('El régimen no tiene topes de dotación configurados');
    const from = new Date(`${dto.validFrom}T00:00:00.000Z`), to = dto.validTo ? new Date(`${dto.validTo}T00:00:00.000Z`) : null;
    // Vigencias sin traslapo: cada período tiene una sola dotación (para cambiarla se cierra la anterior).
    const overlap = await this.prisma.regimeStaffingBudget.findFirst({ where: { legalEntityId: dto.legalEntityId, laborRegimeId: dto.laborRegimeId, ...(to ? { validFrom: { lte: to } } : {}), OR: [{ validTo: null }, { validTo: { gte: from } }] } });
    if (overlap) throw new ConflictException(`Ya existe una dotación vigente desde ${overlap.validFrom.toISOString().slice(0, 10)}: cierre su vigencia antes de registrar otra`);
    const actor = user?.email ?? 'sistema';
    return this.prisma.$transaction(async (tx) => {
      const b = await tx.regimeStaffingBudget.create({ data: { legalEntityId: dto.legalEntityId, laborRegimeId: dto.laborRegimeId, validFrom: from, validTo: to, totalWeeklyHours: dto.totalWeeklyHours, instrumentReference: dto.instrumentReference.trim(), notes: dto.notes?.trim() || null, createdBy: actor, updatedBy: actor } });
      await recordMaintainerAudit(tx, { entity: 'RegimeStaffingBudget', entityId: b.id, action: 'ALTA', performedBy: actor, after: { ...dto } });
      return b;
    });
  }

  async closeStaffingBudget(id: string, dto: StaffingCloseDto, user: AuthenticatedUser) {
    const b = await this.prisma.regimeStaffingBudget.findUnique({ where: { id } });
    if (!b) throw new NotFoundException('Dotación no encontrada');
    await this.scope.assert([b.legalEntityId]);
    const to = new Date(`${dto.validTo}T00:00:00.000Z`);
    if (Number.isNaN(to.getTime()) || to < b.validFrom) throw new BadRequestException('El término debe ser posterior al inicio de la vigencia');
    if (!dto.reason?.trim()) throw new BadRequestException('Indique el motivo');
    const actor = user?.email ?? 'sistema';
    return this.prisma.$transaction(async (tx) => {
      const u = await tx.regimeStaffingBudget.update({ where: { id }, data: { validTo: to, updatedBy: actor } });
      await recordMaintainerAudit(tx, { entity: 'RegimeStaffingBudget', entityId: id, action: 'MODIFICACION', performedBy: actor, reason: dto.reason.trim(), before: { validTo: b.validTo }, after: { validTo: dto.validTo } });
      return u;
    });
  }

  /**
   * Requisitos legales obligatorios en el backend: un régimen con requisitos de ingreso solo se formaliza desde un
   * registro de contratación cuya revisión esté completa (requisitos acreditados, sin errores). Hoy los regímenes con
   * requisitos están PREPARADOS (bloqueados antes); esta regla rige cuando una migración revisada los habilite.
   */
  async assertRequirementsMet(i: { legalEntityId: string; laborRegimeId: string; employeeId: string; contractTypeId: string; hiringDraftId?: string | null }) {
    const count = await this.prisma.contractRegimeRequirement.count({ where: { profile: { laborRegimeId: i.laborRegimeId } } });
    if (!count) return;
    if (!i.hiringDraftId) throw new BadRequestException('Este régimen exige requisitos de ingreso: formalice desde el registro de contratación con sus requisitos acreditados');
    const d = await this.prisma.contractHiringDraft.findUnique({ where: { id: i.hiringDraftId } });
    if (!d || d.status !== 'BORRADOR' || d.legalEntityId !== i.legalEntityId || d.laborRegimeId !== i.laborRegimeId || d.employeeId !== i.employeeId || d.contractTypeId !== i.contractTypeId) {
      throw new BadRequestException('El registro de contratación no corresponde a este contrato');
    }
    const r = await this.review({ legalEntityId: d.legalEntityId, laborRegimeId: d.laborRegimeId, employeeId: d.employeeId, contractTypeId: d.contractTypeId, data: d.data as Record<string, unknown> });
    const blocking = r.review?.findings.filter((f) => f.blocking) ?? [];
    if (blocking.length) throw new BadRequestException(`Requisitos pendientes para formalizar: ${blocking.map((f) => f.text).join('; ')}`);
  }

  async sources() {
    return this.prisma.regimeLegalSource.findMany({ orderBy: [{ norm: 'asc' }, { code: 'asc' }] });
  }

  async hiringCheck(dto: HiringCheckDto) {
    await this.scope.assert([dto.legalEntityId]);
    const c = await this.classify(dto);
    let person: unknown = null;
    if (dto.employeeId) {
      await assertPersonVisible(this.prisma, this.scope, dto.employeeId);
      const scope = await this.scope.current();
      const e = await this.prisma.employee.findUnique({ where: { id: dto.employeeId }, select: { id: true, firstName: true, lastName: true, documentNumber: true } });
      // Trayectoria contractual de la MISMA persona (identidad única), solo en las empresas del alcance.
      const contracts = await this.prisma.contract.findMany({
        where: { employeeId: dto.employeeId, ...(scope ? { legalEntityId: { in: scope } } : {}) },
        select: { id: true, contractNumber: true, startDate: true, endDate: true, isActive: true, legalEntity: { select: { name: true } }, laborRegime: { select: { id: true, name: true } }, staffCategory: { select: { id: true, name: true } } },
        orderBy: { startDate: 'desc' },
      });
      person = { ...e, contracts: contracts.map((k) => ({ ...k, validity: contractValidity(k) })) };
    }
    return { profile: c.profile, regime: c.regime, ...c.result, person };
  }
}

@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('contract-regimes')
export class ContractRegimesController {
  constructor(private readonly service: ContractRegimesService) {}

  @Get() profiles() { return this.service.profiles(); }
  @Get('employers') employers() { return this.service.employers(); }
  @Get('employers/:legalEntityId') employer(@Param('legalEntityId') id: string) { return this.service.employerRegimes(id); }
  @Put('employers/:legalEntityId') @Roles('ADMIN') setEmployer(@Param('legalEntityId') id: string, @Body() dto: EmployerRegimesDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.setEmployerRegimes(id, dto, user);
  }
  @Post('hiring-check') hiringCheck(@Body() dto: HiringCheckDto) { return this.service.hiringCheck(dto); }
  @Get('sources') sources() { return this.service.sources(); }
  @Get('staffing') staffing(@Query('legalEntityId') legalEntityId?: string, @Query('laborRegimeId') laborRegimeId?: string) { return this.service.staffingBudgets({ legalEntityId, laborRegimeId }); }
  @Post('staffing') createStaffing(@Body() dto: StaffingBudgetDto, @CurrentUser() user: AuthenticatedUser) { return this.service.createStaffingBudget(dto, user); }
  @Patch('staffing/:id/close') closeStaffing(@Param('id') id: string, @Body() dto: StaffingCloseDto, @CurrentUser() user: AuthenticatedUser) { return this.service.closeStaffingBudget(id, dto, user); }
  @Post('review') @ProtectOwnRemuneration({ from: 'body', key: 'employeeId' }) review(@Body() dto: HiringReviewDto) { return this.service.review(dto); }
  @Get('drafts') drafts(@Query('employeeId') employeeId?: string, @Query('legalEntityId') legalEntityId?: string) { return this.service.drafts({ employeeId, legalEntityId }); }
  @Get('drafts/:id') draft(@Param('id') id: string) { return this.service.draft(id); }
  @Post('drafts') @ProtectOwnRemuneration({ from: 'body', key: 'employeeId' })
  createDraft(@Body() dto: HiringReviewDto, @CurrentUser() user: AuthenticatedUser) { return this.service.createDraft(dto, user); }
  @Patch('drafts/:id') @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'contractHiringDraft' })
  updateDraft(@Param('id') id: string, @Body() dto: HiringDraftUpdateDto, @CurrentUser() user: AuthenticatedUser) { return this.service.updateDraft(id, dto, user); }
  @Delete('drafts/:id') @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'contractHiringDraft' })
  discardDraft(@Param('id') id: string, @Body() dto: DraftDiscardDto, @CurrentUser() user: AuthenticatedUser) { return this.service.discardDraft(id, dto, user); }
}
