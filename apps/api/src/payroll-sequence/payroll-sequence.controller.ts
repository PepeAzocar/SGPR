import { EmployerScopeService, EmployerScoped, PROCESS } from '../common/security/employer-scope.js';
import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PayrollSequenceService } from './payroll-sequence.service.js';
import { ActivatePlanDto, ComparePlanDto, CreatePlanDto, EffectiveQuery, InsertStepDto, MoveStepDto, ReasonDto } from './dto/payroll-sequence.dto.js';

/**
 * SEQ-001 — Define Cálculo Nómina → Secuencia de ejecución. Misma separación de funciones que las
 * fórmulas: RRHH prepara borradores (insertar, mover, simular); solo ADMIN activa o descarta.
 */
@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('payroll-sequence')
export class PayrollSequenceController {
  constructor(private readonly service: PayrollSequenceService, private readonly scope: EmployerScopeService) {}

  /** SEG-CRIT: la secuencia es común a todas las empresas del régimen: modificarla exige alcance global. */
  private global(label: string) { return this.scope.assertGlobal(label); }

  @Get('catalog')
  catalog(@Query('regime') regime?: string) { return this.service.catalog(regime); }

  @Get('plans')
  list(@Query('regime') regime?: string) { return this.service.list(regime); }

  @Get('effective')
  effective(@Query() q: EffectiveQuery) { return this.service.effective(q.regime ?? 'CODIGO_TRABAJO', q.on); }

  @Get('plans/:id')
  get(@Param('id') id: string) { return this.service.get(id); }

  @Get('plans/:id/simulate')
  simulate(@Param('id') id: string) { return this.service.simulate(id); }

  /** SEQ-002: simulación previa del cálculo y comparación de resultados (no graba liquidaciones). */
  @EmployerScoped(PROCESS('processId', 'body'))
  @Post('plans/:id/compare')
  compare(@Param('id') id: string, @Body() dto: ComparePlanDto, @CurrentUser() user: AuthenticatedUser) { return this.service.compare(id, dto, user); }

  @Post('plans')
  async create(@Body() dto: CreatePlanDto, @CurrentUser() user: AuthenticatedUser) { await this.global('Crear un plan de secuencia'); return this.service.create(dto, user); }

  @Post('plans/:id/steps')
  async insert(@Param('id') id: string, @Body() dto: InsertStepDto, @CurrentUser() user: AuthenticatedUser) { await this.global('Modificar la secuencia'); return this.service.insert(id, dto, user); }

  @Patch('plans/:id/steps/:code')
  async move(@Param('id') id: string, @Param('code') code: string, @Body() dto: MoveStepDto, @CurrentUser() user: AuthenticatedUser) { await this.global('Modificar la secuencia'); return this.service.move(id, code, dto, user); }

  @Delete('plans/:id/steps/:code')
  async remove(@Param('id') id: string, @Param('code') code: string, @CurrentUser() user: AuthenticatedUser) { await this.global('Modificar la secuencia'); return this.service.remove(id, code, user); }

  @Roles('ADMIN')
  @Post('plans/:id/activate')
  async activate(@Param('id') id: string, @Body() dto: ActivatePlanDto, @CurrentUser() user: AuthenticatedUser) { await this.global('Activar la secuencia'); return this.service.activate(id, dto, user); }

  @Roles('ADMIN')
  @Post('plans/:id/discard')
  async discard(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthenticatedUser) { await this.global('Descartar la secuencia'); return this.service.discard(id, dto.reason, user); }
}
