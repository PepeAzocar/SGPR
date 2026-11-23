import { Body, Controller, Get, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsDate, IsOptional } from 'class-validator';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { StrictBody } from '../common/validators/strict-body.pipe.js';
import { ApsCareerService } from './aps-career.service.js';
import { ActDto, CreateCareerMatrixDto, ImportReferenceScaleDto, CreateSalaryScaleDto, DecisionCommentDto, DeterminationDto, ProfileDto, ProposeCategoryDto, ProposeLevelDto, RejectDto, ResolutionDto } from './aps-career.dto.js';

class AsOfQuery { @IsOptional() @IsDate() @Type(() => Date) asOf?: Date }
const kindOf = (k: string) => (k === 'escala' ? 'scale' : 'career') as 'career' | 'scale';

/**
 * APS-01 — Carrera funcionaria APS (Ley 19.378). Consulta: aps.view. Cada operación exige además, en el servicio, su
 * permiso específico (preparar, validar, aprobar N1/N2, controlar), la identidad por RUN y la segregación de funciones.
 */
@StrictBody()
@Controller('aps-career')
export class ApsCareerController {
  constructor(private readonly service: ApsCareerService) {}

  // Matrices: :kind = carrera | escala
  @Get('matrices/:kind') @Permissions('aps.view')
  list(@Param('kind') kind: string, @Query('legalEntityId') legalEntityId?: string) { return this.service.listMatrices(kindOf(kind), legalEntityId); }

  @Get('matrices/:kind/:id') @Permissions('aps.view')
  get(@Param('kind') kind: string, @Param('id') id: string) { return this.service.checks(kindOf(kind), id); }

  @Get('matrices/:kind/:id/impact') @Permissions('aps.view')
  impact(@Param('kind') kind: string, @Param('id') id: string) { return this.service.impact(kindOf(kind), id); }

  @Post('matrices/carrera') @Permissions('aps.view')
  createCareer(@Body() dto: CreateCareerMatrixDto, @CurrentUser() u: AuthenticatedUser) { return this.service.createCareerMatrix(dto, u); }

  // APS-03: plantillas referenciales (escalas de empleadores que no existen en GPR; siempre BORRADOR).
  @Get('reference-scales') @Permissions('aps.view')
  referenceScales() { return this.service.listReferenceScales(); }

  @Post('reference-scales/import') @Permissions('aps.view')
  importReference(@Body() dto: ImportReferenceScaleDto, @CurrentUser() u: AuthenticatedUser) { return this.service.importReferenceScale(dto, u); }

  @Post('matrices/escala') @Permissions('aps.view')
  createScale(@Body() dto: CreateSalaryScaleDto, @CurrentUser() u: AuthenticatedUser) { return this.service.createSalaryScale(dto, u); }

  @Post('matrices/:kind/:id/submit') @Permissions('aps.view')
  submit(@Param('kind') kind: string, @Param('id') id: string, @CurrentUser() u: AuthenticatedUser) { return this.service.submit(kindOf(kind), id, u); }

  @Post('matrices/:kind/:id/validate') @Permissions('aps.view')
  validate(@Param('kind') kind: string, @Param('id') id: string, @Body() dto: DecisionCommentDto, @CurrentUser() u: AuthenticatedUser) { return this.service.technicalValidate(kindOf(kind), id, dto, u); }

  @Post('matrices/:kind/:id/approve/:level') @Permissions('aps.view')
  approve(@Param('kind') kind: string, @Param('id') id: string, @Param('level', ParseIntPipe) level: number, @Body() dto: DecisionCommentDto, @CurrentUser() u: AuthenticatedUser) {
    return this.service.approveLevelOf(kindOf(kind), id, level === 2 ? 2 : 1, dto, u);
  }

  @Post('matrices/:kind/:id/activate') @Permissions('aps.view')
  activate(@Param('kind') kind: string, @Param('id') id: string, @Body() dto: ActDto, @CurrentUser() u: AuthenticatedUser) { return this.service.activate(kindOf(kind), id, dto, u); }

  // Capacitación
  @Post('activities/:id/validate') @Permissions('aps.view')
  validateActivity(@Param('id') id: string, @CurrentUser() u: AuthenticatedUser) { return this.service.validateActivity(id, u); }

  @Post('trainings/:id/validate') @Permissions('aps.view')
  validateTraining(@Param('id') id: string, @CurrentUser() u: AuthenticatedUser) { return this.service.validateTraining(id, u); }

  @Post('trainings/:id/calculate') @Permissions('aps.manage')
  calculateTraining(@Param('id') id: string, @CurrentUser() u: AuthenticatedUser) { return this.service.calculateTraining(id, u); }

  @Post('trainings/:id/recognize') @Permissions('aps.view')
  recognize(@Param('id') id: string, @Body() dto: ResolutionDto, @CurrentUser() u: AuthenticatedUser) { return this.service.recognizeTraining(id, dto, u); }

  @Post('trainings/:id/reject') @Permissions('aps.view')
  rejectTraining(@Param('id') id: string, @Body() dto: RejectDto, @CurrentUser() u: AuthenticatedUser) { return this.service.rejectTraining(id, dto.reason, u); }

  // Ficha, categoría, nivel y determinación por contrato
  @Get('contracts/:contractId') @Permissions('aps.view')
  ficha(@Param('contractId') contractId: string) { return this.service.ficha(contractId); }

  @Get('contracts/:contractId/level-evaluation') @Permissions('aps.view')
  evaluate(@Param('contractId') contractId: string, @Query() q: AsOfQuery) { return this.service.evaluateLevel(contractId, q.asOf ?? new Date()); }

  @Post('contracts/:contractId/profile') @Permissions('aps.manage')
  profile(@Param('contractId') contractId: string, @Body() dto: ProfileDto, @CurrentUser() u: AuthenticatedUser) { return this.service.createProfile(contractId, dto.facilityId, u); }

  @Post('contracts/:contractId/category') @Permissions('aps.manage')
  proposeCategory(@Param('contractId') contractId: string, @Body() dto: ProposeCategoryDto, @CurrentUser() u: AuthenticatedUser) { return this.service.proposeCategory(contractId, dto, u); }

  @Post('category-decisions/:id/validate') @Permissions('aps.view')
  validateCategory(@Param('id') id: string, @Body() dto: DecisionCommentDto, @CurrentUser() u: AuthenticatedUser) { return this.service.validateCategory(id, dto, u); }

  @Post('category-decisions/:id/approve') @Permissions('aps.view')
  approveCategory(@Param('id') id: string, @Body() dto: ResolutionDto, @CurrentUser() u: AuthenticatedUser) { return this.service.approveCategory(id, dto, u); }

  @Post('category-decisions/:id/reject') @Permissions('aps.view')
  rejectCategory(@Param('id') id: string, @Body() dto: RejectDto, @CurrentUser() u: AuthenticatedUser) { return this.service.rejectCategory(id, dto.reason, u); }

  @Post('contracts/:contractId/level') @Permissions('aps.view')
  proposeLevel(@Param('contractId') contractId: string, @Body() dto: ProposeLevelDto, @CurrentUser() u: AuthenticatedUser) { return this.service.proposeLevel(contractId, dto, u); }

  @Post('level-decisions/:id/approve') @Permissions('aps.view')
  approveLevel(@Param('id') id: string, @Body() dto: ResolutionDto, @CurrentUser() u: AuthenticatedUser) { return this.service.approveLevel(id, dto, u); }

  @Post('level-decisions/:id/reject') @Permissions('aps.view')
  rejectLevel(@Param('id') id: string, @Body() dto: RejectDto, @CurrentUser() u: AuthenticatedUser) { return this.service.rejectLevel(id, dto.reason, u); }

  @Post('contracts/:contractId/determinations') @Permissions('aps.view')
  determine(@Param('contractId') contractId: string, @Body() dto: DeterminationDto, @CurrentUser() u: AuthenticatedUser) { return this.service.calculateDetermination(contractId, dto, u); }

  @Post('determinations/:id/approve') @Permissions('aps.view')
  approveDetermination(@Param('id') id: string, @CurrentUser() u: AuthenticatedUser) { return this.service.approveDetermination(id, u); }

  @Post('determinations/:id/control') @Permissions('aps.view')
  controlDetermination(@Param('id') id: string, @CurrentUser() u: AuthenticatedUser) { return this.service.controlDetermination(id, u); }

  @Get('audit/:entity/:entityId') @Permissions('aps.view')
  audit(@Param('entity') entity: string, @Param('entityId') entityId: string) { return this.service.audits(entity, entityId); }
}
