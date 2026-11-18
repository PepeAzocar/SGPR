import { BadRequestException, Body, Controller, Get, Injectable, NotFoundException, Param, Post, Put, UseGuards } from '@nestjs/common';
import { ArrayMaxSize, IsArray, IsOptional, IsString, MaxLength } from 'class-validator';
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

export class HiringCheckDto {
  @IsString({ message: 'Seleccione el empleador' }) legalEntityId: string;
  @IsString({ message: 'Seleccione el régimen laboral' }) laborRegimeId: string;
  @IsOptional() @IsString() employeeId?: string;
  @IsOptional() @IsString() staffCategoryId?: string;
  @IsOptional() @IsString() contractTypeId?: string;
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
        fields: { where: { isActive: true }, orderBy: { sequence: 'asc' } },
        instruments: { orderBy: { sequence: 'asc' } },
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
      fields: p.fields, instruments: p.instruments,
    }));
  }

  /** Empleadores del alcance del operador con sus regímenes configurados (segregación por empleador). */
  async employers() {
    const les = await this.prisma.legalEntity.findMany({
      where: await this.scope.where('id'), select: { id: true, code: true, name: true, status: true, laborRegimesAllowed: { select: { laborRegimeId: true } } }, orderBy: { name: 'asc' },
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
      db.contractRegimeProfile.findUnique({ where: { laborRegimeId: i.laborRegimeId }, select: { code: true, name: true, hiringStatus: true, blockedMessage: true } }),
      this.employerRegimeIds(i.legalEntityId, db),
      db.legalEntity.findUnique({ where: { id: i.legalEntityId }, select: { name: true } }),
      i.staffCategoryId ? db.staffCategory.findUnique({ where: { id: i.staffCategoryId }, select: { laborRegimeId: true, isActive: true, code: true } }) : null,
      i.contractTypeId ? db.contractType.findUnique({ where: { id: i.contractTypeId }, select: { laborRegimeId: true, isActive: true, code: true } }) : null,
    ]);
    if (!le) return { profile, regime, result: { formalizable: false, preparatory: false, blockers: ['Empleador inexistente'], blockedMessage: null } };
    return { profile, regime, result: classifyHiring({ regime: regime ? { ...regime, engineRegime: regime.engineRegime ?? null } : null, profile, employerRegimeIds, employerName: le.name, staffCategory, contractType }) };
  }

  /** Exigido por el alta (y el cambio de régimen o empleador) de contratos: nunca se formaliza un régimen preparado. */
  async assertFormalizable(i: { legalEntityId: string; laborRegimeId: string }) {
    const { result } = await this.classify(i);
    if (!result.formalizable) throw new BadRequestException([...result.blockers, ...(result.blockedMessage ? [result.blockedMessage] : [])].join('; '));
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
}
