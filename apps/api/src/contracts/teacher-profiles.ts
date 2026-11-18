import { BadRequestException, Body, Controller, Get, Injectable, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import { IsDate, IsIn, IsNumber, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { toDateOnly } from '../common/utils/date-only.js';
import { dayOf } from './agreement-validity.js';
import { ContractsService } from './contracts.service.js';
import { maxTeachingHours } from './regime-rules.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';

export const CAREER_STEPS = ['ACCESO', 'INICIAL', 'TEMPRANO', 'AVANZADO', 'EXPERTO_I', 'EXPERTO_II'];

export class CreateTeacherProfileDto {
  @IsDate({ message: 'Vigencia desde inválida' }) @Transform(({ value }) => toDateOnly(value)) effectiveFrom: Date;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Horas de docencia de aula inválidas' }) @Min(0) teachingHours: number;
  @IsOptional() @IsString() @MaxLength(20) establishmentCode?: string;
  @IsOptional() @IsString() @MaxLength(200) establishmentName?: string;
  @IsOptional() @IsIn(CAREER_STEPS, { message: `Tramo: ${CAREER_STEPS.join(', ')}` }) careerStep?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

/**
 * GPR-C01 — Atributos del contrato bajo el Estatuto Docente (Ley 19.070): docencia de aula,
 * establecimiento (RBD) y tramo del Sistema de Desarrollo Profesional Docente. La función
 * (docente, directiva, técnico-pedagógica) es el estamento del contrato. Versiones inmutables:
 * cada cambio crea una versión con su vigencia y cierra la anterior; no se registran vigencias
 * dentro de períodos de nómina iniciados o cerrados (sin modificaciones retroactivas).
 */
@Injectable()
export class TeacherProfilesService {
  constructor(private readonly prisma: PrismaService, private readonly contracts: ContractsService, private readonly outbox: IntegrationOutboxService, private readonly scope: EmployerScopeService) {}

  private async teacherContract(contractId: string) {
    const c = await this.prisma.contract.findUnique({ where: { id: contractId }, include: { laborRegime: { select: { code: true } }, staffCategory: { select: { code: true } } } });
    if (!c) throw new NotFoundException('Contrato no encontrado');
    await this.scope.assert([c.legalEntityId]);
    if (c.laborRegime.code !== 'LEY_19070') throw new BadRequestException('El perfil docente solo aplica a contratos del Estatuto Docente (Ley 19.070)');
    return c;
  }

  async current(contractId: string) {
    await this.teacherContract(contractId);
    const p = await this.prisma.teacherContractProfile.findFirst({ where: { contractId, status: 'ACTIVE' } });
    if (!p) throw new NotFoundException('El contrato aún no tiene perfil docente');
    return p;
  }

  async history(contractId: string) {
    await this.teacherContract(contractId);
    return this.prisma.teacherContractProfile.findMany({ where: { contractId }, orderBy: { version: 'desc' } });
  }

  async create(contractId: string, dto: CreateTeacherProfileDto, user: AuthenticatedUser) {
    const c = await this.teacherContract(contractId);
    const from = dayOf(dto.effectiveFrom);
    if (from < dayOf(c.startDate) || (c.endDate && from > dayOf(c.endDate))) throw new BadRequestException('La vigencia del perfil debe estar dentro de la vigencia del contrato');
    if (c.staffCategory.code === 'DOCENTE' && dto.teachingHours > maxTeachingHours(c.weeklyHours)) {
      throw new BadRequestException(`Docencia de aula máxima para ${c.weeklyHours} horas: ${maxTeachingHours(c.weeklyHours)} (28 h 30 min por 44 h, art. 69 del Estatuto Docente)`);
    }
    if (dto.teachingHours > c.weeklyHours) throw new BadRequestException('Las horas de docencia de aula no pueden exceder la jornada del contrato');
    const previous = await this.prisma.teacherContractProfile.findFirst({ where: { contractId, status: 'ACTIVE' } });
    if (previous && from <= dayOf(previous.effectiveFrom)) throw new BadRequestException(`La nueva versión debe regir después de la vigente (desde ${dayOf(previous.effectiveFrom)})`);
    // Períodos iniciados o cerrados desde la vigencia en adelante: la versión los alteraría retroactivamente.
    const reached = await this.contracts.reachedPeriods({ ...c, startDate: dto.effectiveFrom, endDate: c.endDate });
    if (reached.length) throw new BadRequestException(`La vigencia ${from} cae en un período de nómina iniciado o cerrado (${reached.join(', ')}): use una fecha posterior`);
    return this.prisma.$transaction(async (tx) => {
      if (previous) await tx.teacherContractProfile.update({ where: { id: previous.id }, data: { status: 'SUPERSEDED', effectiveTo: new Date(dto.effectiveFrom.getTime() - 86_400_000) } });
      // MREG-05: las horas de aula con su Fecha Efectiva llegan a la Clase de Datos (CTR.HORAS_AULA).
      await this.outbox.record(tx, { aggregateId: c.employeeId, sourceType: 'CONTRACT_PROFILE', sourceTable: 'TeacherContractProfile', sourceId: contractId, operation: previous ? 'UPDATE' : 'CREATE',
        effectiveFrom: dto.effectiveFrom, effectiveTo: c.endDate, payload: { fields: ['CTR.HORAS_AULA'], version: (previous?.version ?? 0) + 1 } });
      return tx.teacherContractProfile.create({
        data: { contractId, version: (previous?.version ?? 0) + 1, effectiveFrom: dto.effectiveFrom, teachingHours: dto.teachingHours, establishmentCode: dto.establishmentCode?.trim() || null,
          establishmentName: dto.establishmentName?.trim() || null, careerStep: dto.careerStep ?? null, notes: dto.notes?.trim() || null, createdBy: user?.email ?? null },
      });
    });
  }
}

@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('contracts/:contractId/teacher-profile')
export class TeacherProfilesController {
  constructor(private readonly service: TeacherProfilesService) {}

  @Get() current(@Param('contractId') id: string) { return this.service.current(id); }
  @Get('history') history(@Param('contractId') id: string) { return this.service.history(id); }
  @Post() create(@Param('contractId') id: string, @Body() dto: CreateTeacherProfileDto, @CurrentUser() user: AuthenticatedUser) { return this.service.create(id, dto, user); }
}
