import { Body, Controller, Get, Module, Param, Patch, Post, Query } from '@nestjs/common';
import { AnyPermissions, Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PayrollAccountingService, type ConceptRuleDto, type FinancialAccountDto, type MappingDto, type TransitAccountDto } from './payroll-accounting.service.js';

/** CONTAB-01 — consulta: cualquier permiso contable o de nómina; mantención y preasientos: permisos específicos. */
const READ = ['accounting.view', 'accounting.transit.manage', 'accounting.mapping.manage', 'accounting.journal.prepare', 'accounting.journal.review', 'accounting.journal.validate', 'payroll.view', 'payroll.manage'];
type U = AuthenticatedUser;

@AnyPermissions(...READ)
@Controller('payroll-accounting')
export class PayrollAccountingController {
  constructor(private readonly s: PayrollAccountingService) {}

  // Cuentas en tránsito (sin eliminación física: se desactivan)
  @Get('transit-accounts') listTransit(@Query() q: { q?: string; status?: string; on?: string; accountClass?: string }) { return this.s.listTransit(q); }
  @Get('transit-accounts/:id') transit(@Param('id') id: string) { return this.s.transitDetail(id); }
  @Post('transit-accounts') @Permissions('accounting.transit.manage') createTransit(@Body() d: TransitAccountDto, @CurrentUser() u: U) { return this.s.createTransit(d, u); }
  @Patch('transit-accounts/:id') @Permissions('accounting.transit.manage') updateTransit(@Param('id') id: string, @Body() d: TransitAccountDto, @CurrentUser() u: U) { return this.s.updateTransit(id, d, u); }
  @Post('transit-accounts/:id/deactivate') @Permissions('accounting.transit.manage') deactivateTransit(@Param('id') id: string, @Body() d: { reason?: string }, @CurrentUser() u: U) { return this.s.updateTransit(id, { status: 'INACTIVE', reason: d?.reason }, u); }

  // Cuentas financieras por empleador y mapeo
  @Get('financial-accounts') listFinancial(@Query() q: { legalEntityId?: string; status?: string; q?: string }) { return this.s.listFinancial(q); }
  @Post('financial-accounts') @Permissions('accounting.mapping.manage') createFinancial(@Body() d: FinancialAccountDto, @CurrentUser() u: U) { return this.s.createFinancial(d, u); }
  @Patch('financial-accounts/:id') @Permissions('accounting.mapping.manage') updateFinancial(@Param('id') id: string, @Body() d: FinancialAccountDto, @CurrentUser() u: U) { return this.s.updateFinancial(id, d, u); }
  @Get('mappings') listMappings(@Query() q: { legalEntityId?: string; transitAccountId?: string; status?: string }) { return this.s.listMappings(q); }
  @Get('mapping-status') mappingStatus(@Query('legalEntityId') le: string, @Query('on') on?: string) { return this.s.mappingStatus(le, on); }
  @Post('mappings') @Permissions('accounting.mapping.manage') createMapping(@Body() d: MappingDto, @CurrentUser() u: U) { return this.s.createMapping(d, u); }
  @Patch('mappings/:id') @Permissions('accounting.mapping.manage') updateMapping(@Param('id') id: string, @Body() d: MappingDto, @CurrentUser() u: U) { return this.s.updateMapping(id, d, u); }

  // Asociación contable de conceptos
  @Get('concepts') concepts(@Query('on') on?: string) { return this.s.conceptStatus(on); }
  @Get('concepts/:conceptId/rules') conceptRules(@Param('conceptId') id: string) { return this.s.conceptRules(id); }
  @Post('concept-rules') @Permissions('accounting.transit.manage') createRule(@Body() d: ConceptRuleDto, @CurrentUser() u: U) { return this.s.createRule(d, u); }
  @Patch('concept-rules/:id') @Permissions('accounting.transit.manage') updateRule(@Param('id') id: string, @Body() d: ConceptRuleDto, @CurrentUser() u: U) { return this.s.updateRule(id, d, u); }

  // Preasientos (sin contabilización definitiva)
  @Get('processes') processes(@Query('legalEntityId') le?: string) { return this.s.processes(le); }
  @Get('processes/:id/preview') preview(@Param('id') id: string) { return this.s.preview(id); }
  @Post('processes/:id/journal') @Permissions('accounting.journal.prepare') generate(@Param('id') id: string, @CurrentUser() u: U) { return this.s.generate(id, u); }
  @Get('journals') journals(@Query() q: { legalEntityId?: string; processId?: string; all?: string }) { return this.s.listJournals(q); }
  @Get('journals/:id') journal(@Param('id') id: string) { return this.s.journal(id); }
  @Post('journals/:id/review') @Permissions('accounting.journal.review') review(@Param('id') id: string, @CurrentUser() u: U) { return this.s.review(id, u); }
  @Post('journals/:id/reverse') @Permissions('accounting.journal.prepare') reverse(@Param('id') id: string, @Body() d: { reason?: string }, @CurrentUser() u: U) { return this.s.reverse(id, u, d?.reason); }
  @Post('journals/:id/validate') @Permissions('accounting.journal.validate') validate(@Param('id') id: string, @CurrentUser() u: U) { return this.s.validate(id, u); }

  @Get('history/:entity/:id') history(@Param('entity') e: string, @Param('id') id: string) { return this.s.history(e, id); }
}

@Module({ controllers: [PayrollAccountingController], providers: [PayrollAccountingService] })
export class PayrollAccountingModule {}
