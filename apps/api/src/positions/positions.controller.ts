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

@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('positions')
export class PositionsController {
  constructor(private readonly positionsService: PositionsService, private readonly docs: PositionDocumentsService) {}

  @Post()
  @Roles('ADMIN')
  async create(@Body() dto: CreatePositionDto, @CurrentUser() user: AuthenticatedUser) {
    // DOC-01: identidad histórica de quien registra la versión.
    const r = await this.positionsService.create(dto, user.email, user);
    await this.docs.stampRegistrant((r as { id: string }).id, user);
    return r;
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
    const r = await this.positionsService.update(id, dto, user.email, user);
    await this.docs.stampRegistrant(id, user);
    return r;
  }

  @Delete(':id')
  @Roles('ADMIN')
  remove(@Param('id') id: string) {
    return this.positionsService.remove(id);
  }
}
