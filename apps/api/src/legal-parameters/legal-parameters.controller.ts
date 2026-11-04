import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { LegalParametersService } from './legal-parameters.service.js';
import { LegalParameterResolutionError, LegalParameterResolverService } from './legal-parameter-resolver.service.js';
import { getDefinition } from './catalog.js';
import { iuscMonthlyTable } from './iusc-monthly-table.js';
import { LegalParameterRuleError } from './rules.js';
import {
  AnnulLegalParameterDto,
  ApproveLegalParameterDto,
  ApproveManyDto,
  CreateDailySeriesDto,
  CreateLegalParameterVersionDto,
  LockLegalParametersDto,
  SetTaxBracketsDto,
  SetValidityEndDto,
  UpdateLegalParameterDraftDto,
  VerifyLegalParameterDto,
} from './dto/legal-parameter.dto.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { toDay } from '../common/effective-dating/effective-dating.js';

@UseGuards(RolesGuard)
@Controller('legal-parameters')
export class LegalParametersController {
  constructor(
    private readonly service: LegalParametersService,
    private readonly resolver: LegalParameterResolverService,
  ) {}

  @Roles('ADMIN', 'RRHH')
  @Get('catalog')
  catalog(@Query('asOf') asOf?: string) {
    return this.service.catalog(asOf);
  }

  /** Valor que usaría un cálculo para la fecha (solo versiones aprobadas y vigentes). */
  @Roles('ADMIN', 'RRHH')
  @Get('resolve')
  async resolve(@Query('code') code: string, @Query('date') date: string, @Query('scopeRef') scopeRef?: string) {
    if (!code || !date) throw new BadRequestException('Indique code y date');
    try {
      const on = toDay(date);
      return getDefinition(code)?.valueType === 'TABLE' ? await this.resolver.resolveTaxTable(on) : await this.resolver.resolveNumber(code, on, scopeRef);
    } catch (err) {
      if (err instanceof LegalParameterResolutionError) throw new BadRequestException(err.message);
      throw err;
    }
  }

  /** Tabla mensual del Impuesto Único en pesos (generada con la UTM del mes y la tabla normativa). */
  @Roles('ADMIN', 'RRHH')
  @Get('iusc/monthly-table')
  async iuscMonthlyTable(@Query('period') period: string) {
    try {
      return await iuscMonthlyTable(this.resolver, period);
    } catch (err) {
      if (err instanceof LegalParameterRuleError || err instanceof LegalParameterResolutionError) throw new BadRequestException(err.message);
      throw err;
    }
  }

  @Roles('ADMIN', 'RRHH')
  @Get()
  findAll(@Query('code') code?: string, @Query('scopeKey') scopeKey?: string, @Query('status') status?: string) {
    return this.service.findAll({ code, scopeKey, status });
  }

  @Roles('ADMIN', 'RRHH')
  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  @Roles('ADMIN')
  @Post()
  create(@Body() dto: CreateLegalParameterVersionDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.createVersion(dto, user.email);
  }

  /** Alta simple: valor + vigencia desde (+ ámbito); fuente del catálogo; queda aprobado. */
  @Roles('ADMIN')
  @Post('register')
  register(@Body() dto: CreateLegalParameterVersionDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.registerAndApprove(dto, user.email);
  }

  @Roles('ADMIN')
  @Post('daily-series')
  createDailySeries(@Body() dto: CreateDailySeriesDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.createDailySeries(dto, user.email);
  }

  @Roles('ADMIN')
  @Post('approve-many')
  approveMany(@Body() dto: ApproveManyDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.approveMany(dto.ids, user.email, dto.loadBatch);
  }

  @Roles('ADMIN')
  @Post('lock')
  lock(@Body() dto: LockLegalParametersDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.lockForDefinitiveUse(dto.ids, dto.through, user.email);
  }

  @Roles('ADMIN')
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateLegalParameterDraftDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.updateDraft(id, dto, user.email);
  }

  @Roles('ADMIN')
  @Put(':id/tax-brackets')
  setTaxBrackets(@Param('id') id: string, @Body() dto: SetTaxBracketsDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.setTaxBrackets(id, dto, user.email);
  }

  @Roles('ADMIN')
  @Post(':id/verify')
  verify(@Param('id') id: string, @Body() dto: VerifyLegalParameterDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.verify(id, user.email, dto);
  }

  @Roles('ADMIN')
  @Post(':id/approve')
  approve(@Param('id') id: string, @Body() dto: ApproveLegalParameterDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.approve(id, user.email, undefined, dto.loadBatch);
  }

  @Roles('ADMIN')
  @Post(':id/validity-end')
  setValidityEnd(@Param('id') id: string, @Body() dto: SetValidityEndDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.setValidityEnd(id, dto.effectiveTo ?? null, dto.reason, user.email);
  }

  @Roles('ADMIN', 'RRHH')
  @Get(':id/changes')
  changes(@Param('id') id: string) {
    return this.service.changes(id);
  }

  @Roles('ADMIN')
  @Post(':id/ratify')
  ratify(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.ratify(id, user.email);
  }

  @Roles('ADMIN')
  @Post(':id/annul')
  annul(@Param('id') id: string, @Body() dto: AnnulLegalParameterDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.annul(id, dto.reason, user.email);
  }

  @Roles('ADMIN')
  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.service.removeDraft(id);
  }
}
