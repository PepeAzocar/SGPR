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

@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('positions')
export class PositionsController {
  constructor(private readonly positionsService: PositionsService) {}

  @Post()
  @Roles('ADMIN')
  create(@Body() dto: CreatePositionDto, @CurrentUser() user: AuthenticatedUser) {
    return this.positionsService.create(dto, user.email, user);
  }

  @Get()
  findAll(@Query() q: { legalEntityId?: string; departmentId?: string; status?: string; q?: string; on?: string }, @CurrentUser() user: AuthenticatedUser) {
    return this.positionsService.findAll(q, user);
  }

  /** POS-02: capacidad autorizada, ocupación (contratos vigentes) y disponibilidad a una fecha. */
  @Get(':id/capacity')
  async capacity(@Param('id') id: string, @Query('on') on: string | undefined, @CurrentUser() user: AuthenticatedUser) {
    await this.positionsService.findOne(id, user);
    return (await this.positionsService.occupancy([id], on ?? new Date().toISOString().slice(0, 10))).get(id);
  }

  @Get(':id')
  findOne(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.positionsService.findOne(id, user);
  }

  @Patch(':id')
  @Roles('ADMIN')
  update(@Param('id') id: string, @Body() dto: UpdatePositionDto, @CurrentUser() user: AuthenticatedUser) {
    return this.positionsService.update(id, dto, user.email, user);
  }

  @Delete(':id')
  @Roles('ADMIN')
  remove(@Param('id') id: string) {
    return this.positionsService.remove(id);
  }
}
