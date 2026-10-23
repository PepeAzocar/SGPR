import { BadRequestException, Body, ConflictException, Controller, Delete, Get, Injectable, NotFoundException, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsDate, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { toDateOnly } from '../common/utils/date-only.js';

const date = () => Transform(({ obj, key }) => toDateOnly((obj as Record<string, unknown>)[key]));
const KINDS = ['CCAF', 'LEY_16744'];
const STATUSES: Record<string, string[]> = { CCAF: ['AFILIADA', 'SIN_AFILIACION'], LEY_16744: ['MUTUAL', 'ISL', 'ADMINISTRACION_DELEGADA'] };

export class SocialAffiliationDto {
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @IsIn(KINDS, { message: 'Tipo: CCAF o LEY_16744' }) kind?: string;
  @IsOptional() @IsIn(Object.values(STATUSES).flat()) status?: string;
  @IsOptional() @IsString() ccafId?: string | null;
  @IsOptional() @IsString() mutualityId?: string | null;
  @IsOptional() @IsDate({ message: 'Vigencia desde inválida' }) @date() effectiveFrom?: Date;
  @IsOptional() @IsDate({ message: 'Vigencia hasta inválida' }) @date() effectiveTo?: Date | null;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

/**
 * LM-2 — Afiliación del empleador a CCAF y al seguro de la Ley 16.744, con vigencia.
 * Reutiliza los catálogos Ccaf y Mutuality. La falta de registro es un antecedente faltante
 * (no «sin afiliación»): la no afiliación a CCAF se declara expresamente. No se elimina.
 */
@Injectable()
export class SocialAffiliationsService {
  constructor(private readonly prisma: PrismaService) {}

  list(legalEntityId?: string) {
    return this.prisma.legalEntitySocialAffiliation.findMany({
      where: legalEntityId ? { legalEntityId } : {},
      include: { legalEntity: { select: { name: true } }, ccaf: { select: { tradeName: true, legalName: true } }, mutuality: { select: { tradeName: true, legalName: true } } },
      orderBy: [{ legalEntityId: 'asc' }, { kind: 'asc' }, { effectiveFrom: 'desc' }],
    });
  }

  private check(d: SocialAffiliationDto) {
    if (!d.legalEntityId || !d.kind || !d.status || !d.effectiveFrom) throw new BadRequestException('Indique empresa, tipo, situación y vigencia desde');
    if (!STATUSES[d.kind].includes(d.status)) throw new BadRequestException(`Situación inválida para ${d.kind}: ${STATUSES[d.kind].join(', ')}`);
    const ccafId = d.kind === 'CCAF' && d.status === 'AFILIADA' ? d.ccafId || null : null;
    const mutualityId = d.kind === 'LEY_16744' && d.status === 'MUTUAL' ? d.mutualityId || null : null;
    if (d.kind === 'CCAF' && d.status === 'AFILIADA' && !ccafId) throw new BadRequestException('Indique la CCAF');
    if (d.kind === 'LEY_16744' && d.status === 'MUTUAL' && !mutualityId) throw new BadRequestException('Indique la mutualidad');
    if (d.effectiveTo && d.effectiveTo < d.effectiveFrom) throw new BadRequestException('La vigencia hasta no puede ser anterior a la vigencia desde');
    return { legalEntityId: d.legalEntityId, kind: d.kind, status: d.status, ccafId, mutualityId, effectiveFrom: d.effectiveFrom, effectiveTo: d.effectiveTo ?? null, notes: d.notes?.trim() || null };
  }

  private async save(run: () => Promise<unknown>) {
    try { return await run(); } catch (err) {
      const msg = String((err as Error).message ?? '');
      if (msg.includes('LESA_no_overlap')) throw new ConflictException('La vigencia se superpone con otra afiliación del mismo tipo de la empresa: cierre la anterior');
      throw err;
    }
  }

  create(dto: SocialAffiliationDto, user: AuthenticatedUser) {
    const data = this.check(dto);
    return this.save(() => this.prisma.legalEntitySocialAffiliation.create({ data: { ...data, createdBy: user?.email ?? null, updatedBy: user?.email ?? null } }));
  }

  async update(id: string, dto: SocialAffiliationDto, user: AuthenticatedUser) {
    const cur = await this.prisma.legalEntitySocialAffiliation.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Afiliación no encontrada');
    const data = this.check({ ...cur, ...Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined)) } as SocialAffiliationDto);
    return this.save(() => this.prisma.legalEntitySocialAffiliation.update({ where: { id }, data: { ...data, updatedBy: user?.email ?? null } }));
  }
}

@UseGuards(RolesGuard)
@Controller('legal-entity-affiliations')
export class SocialAffiliationsController {
  constructor(private readonly service: SocialAffiliationsService) {}

  @Roles('ADMIN', 'RRHH') @Get()
  list(@Query('legalEntityId') legalEntityId?: string) { return this.service.list(legalEntityId); }

  @Roles('ADMIN') @Post()
  create(@Body() dto: SocialAffiliationDto, @CurrentUser() user: AuthenticatedUser) { return this.service.create(dto, user); }

  @Roles('ADMIN') @Patch(':id')
  update(@Param('id') id: string, @Body() dto: SocialAffiliationDto, @CurrentUser() user: AuthenticatedUser) { return this.service.update(id, dto, user); }

  @Roles('ADMIN') @Delete(':id')
  remove() { throw new BadRequestException('Las afiliaciones del empleador no se eliminan: cierre su vigencia'); }
}
