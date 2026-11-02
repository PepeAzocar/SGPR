import { Body, Controller, Get, Param, Post, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { EconomicControlService } from './economic-control.service.js';
import { ContributionTypeVersionDto, CreateContributionTypeDto, DeactivateContributionTypeDto, EconomicControlQuery, ReasonDto, RecoveryTermDto } from './dto/medical-leave.dto.js';

/**
 * LM-8 — Gestión de Personas → Licencias Médicas → Control Económico y Reembolsos.
 * Consulta: medical_leaves.economic.view; catálogo: .catalog; cierre de casos y plazos: .approve.
 */
@Controller('medical-leave-economics')
export class EconomicControlController {
  constructor(private readonly service: EconomicControlService) {}

  @Get('dashboard') @Permissions('medical_leaves.economic.view')
  dashboard(@Query() q: EconomicControlQuery, @CurrentUser() user: AuthenticatedUser) { return this.service.dashboard(q, user); }

  @Get('projections') @Permissions('medical_leaves.economic.view')
  projections(@Query() q: EconomicControlQuery, @CurrentUser() user: AuthenticatedUser) { return this.service.projections(q, user); }

  @Get('reports') @Permissions('medical_leaves.economic.view')
  async report(@Query() q: EconomicControlQuery, @CurrentUser() user: AuthenticatedUser, @Res({ passthrough: true }) res: Response) {
    if (q.format === 'xlsx' || q.format === 'csv') {
      const f = await this.service.export(q, user, q.format);
      res.set({ 'Content-Type': f.type, 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${f.name}"` });
      return new StreamableFile(f.body);
    }
    return this.service.report(q, user);
  }

  @Get('leaves/:id') @Permissions('medical_leaves.economic.view')
  leave(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.service.leaveDetail(id, user); }

  @Post('leaves/:id/close') @Permissions('medical_leaves.economic.approve')
  closeLeave(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthenticatedUser) { return this.service.closeLeave(id, dto.reason, user); }

  @Post('leaves/:id/reopen') @Permissions('medical_leaves.economic.approve')
  reopenLeave(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthenticatedUser) { return this.service.reopenLeave(id, dto.reason, user); }

  @Get('catalog') @Permissions('medical_leaves.economic.view')
  catalog() { return this.service.catalog(); }

  @Post('catalog') @Permissions('medical_leaves.economic.catalog')
  createType(@Body() dto: CreateContributionTypeDto, @CurrentUser() user: AuthenticatedUser) { return this.service.createType(dto, user); }

  @Post('catalog/:code/versions') @Permissions('medical_leaves.economic.catalog')
  newVersion(@Param('code') code: string, @Body() dto: ContributionTypeVersionDto, @CurrentUser() user: AuthenticatedUser) { return this.service.newVersion(code, dto, user); }

  @Post('catalog/:code/deactivate') @Permissions('medical_leaves.economic.catalog')
  deactivate(@Param('code') code: string, @Body() dto: DeactivateContributionTypeDto, @CurrentUser() user: AuthenticatedUser) { return this.service.deactivate(code, dto, user); }

  @Get('terms') @Permissions('medical_leaves.economic.view')
  terms() { return this.service.terms(); }

  @Post('terms') @Permissions('medical_leaves.economic.approve')
  createTerm(@Body() dto: RecoveryTermDto, @CurrentUser() user: AuthenticatedUser) { return this.service.createTerm(dto, user); }
}
