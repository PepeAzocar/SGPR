import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { PositionsService } from './positions.service.js';
import { CreatePositionDto } from './dto/create-position.dto.js';
import { UpdatePositionDto } from './dto/update-position.dto.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { todayCivil } from '../common/time/time.js';
import { PositionDocumentsService } from './position-documents.service.js';
import { PositionOriginService } from './position-origin.service.js';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('positions')
export class PositionsController {
  constructor(private readonly positionsService: PositionsService, private readonly docs: PositionDocumentsService, private readonly origin: PositionOriginService) {}

  @Post()
  @Roles('ADMIN')
  async create(@Body() dto: CreatePositionDto, @CurrentUser() user: AuthenticatedUser) {
    // DOC-02: el operador registra lo autorizado: el documento de origen es obligatorio desde el borrador.
    const unit = dto.departmentId ? await this.positionsService.unitEntity(dto.departmentId) : null;
    if (!unit) throw new BadRequestException('La unidad organizacional no existe');
    const effective = (dto.effectiveDate ?? dto.effectiveFrom)?.slice(0, 10);
    const { origin, tipo } = await this.origin.assertUsable(dto.originDocumentId, { legalEntityId: unit, positionId: null, movimiento: 'CREACION', effectiveDate: effective }, user);
    const { originDocumentId: _o, ...data } = dto;
    // DOC-01: identidad histórica de quien registra la versión.
    const r = await this.positionsService.create({ ...data, effectiveDate: origin.fechaEfectiva.toISOString().slice(0, 10) }, user.email, user);
    await this.docs.stampRegistrant((r as { id: string }).id, user);
    const link = await this.origin.linkLatest((r as { id: string }).id, origin.id, tipo, user);
    return { ...r, originDocument: { id: origin.id, numero: origin.numero, linked: !!link } };
  }

  @Get()
  findAll(@Query() q: { legalEntityId?: string; departmentId?: string; status?: string; q?: string; on?: string }, @CurrentUser() user: AuthenticatedUser) {
    return this.positionsService.findAll(q, user);
  }

  /** POS-02: capacidad autorizada, ocupación (contratos vigentes) y disponibilidad a una fecha. */
  @Get(':id/capacity')
  async capacity(@Param('id') id: string, @Query('on') on: string | undefined, @CurrentUser() user: AuthenticatedUser) {
    await this.positionsService.findOne(id, user);
    return (await this.positionsService.occupancy([id], on ?? todayCivil())).get(id);
  }

  /** POS-03: datos estructurales que la posición aporta al contrato, capacidad y advertencias. */
  @Get(':id/hiring-context')
  hiringContext(@Param('id') id: string, @Query('on') on: string | undefined, @Query('laborRegimeId') laborRegimeId: string | undefined, @CurrentUser() user: AuthenticatedUser) {
    return this.positionsService.hiringContext(id, on ?? todayCivil(), laborRegimeId, user);
  }

  @Get(':id')
  findOne(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.positionsService.findOne(id, user);
  }

  @Patch(':id')
  @Roles('ADMIN')
  async update(@Param('id') id: string, @Body() dto: UpdatePositionDto, @CurrentUser() user: AuthenticatedUser) {
    const cur = await this.positionsService.versionState(id);
    if (!cur) throw new NotFoundException('Posición no encontrada');
    if (cur.latest && ['PENDIENTE_REVISION', 'PENDIENTE_APROBACION'].includes(cur.latest.approvalStatus)) throw new ConflictException(`La versión ${cur.latest.version} está en revisión o aprobación: debe concluir (o ser rechazada) antes de registrar una nueva versión`);
    const movimiento = dto.status === 'INACTIVE' && cur.status === 'ACTIVE' ? 'SUPRESION' : 'MODIFICACION';
    const { origin, tipo } = await this.origin.assertUsable(dto.originDocumentId, { legalEntityId: cur.legalEntityId ?? '', positionId: id, movimiento, effectiveDate: dto.effectiveDate ?? null }, user);
    const eff = origin.fechaEfectiva.toISOString().slice(0, 10);
    if (movimiento === 'SUPRESION') {
      const chk = await this.origin.suppressionCheck(id, eff, user);
      if (!chk.canSuppress) throw new ConflictException(`La supresión no procede a ${eff}: ${chk.blockers.join('; ')}`);
    }
    const { originDocumentId: _o, ...data } = dto;
    const r = await this.positionsService.update(id, { ...data, effectiveDate: eff }, user.email, user);
    await this.docs.stampRegistrant(id, user);
    const link = await this.origin.linkLatest(id, origin.id, tipo, user);
    return { ...r, originDocument: { id: origin.id, numero: origin.numero, linked: !!link } };
  }

  @Delete(':id')
  @Roles('ADMIN')
  remove(@Param('id') id: string) {
    return this.positionsService.remove(id);
  }
}
