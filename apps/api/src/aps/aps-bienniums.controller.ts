import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApsBienniumsService } from './aps-bienniums.service.js';
import { CreateApsBienniumDto } from './dto/create-aps-biennium.dto.js';
import { UpdateApsBienniumDto } from './dto/update-aps-biennium.dto.js';
import { CreateApsRecognizedServiceDto } from './dto/create-aps-recognized-service.dto.js';
import { UpdateApsRecognizedServiceDto } from './dto/update-aps-recognized-service.dto.js';
import { CreateApsServiceExclusionDto } from './dto/create-aps-service-exclusion.dto.js';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { StrictBody } from '../common/validators/strict-body.pipe.js';
import { VoidReasonDto } from './aps-employee-training-years.controller.js';

// Control Bienal (Gestión de Personas) — maestro: bienio; detalle: servicios
// reconocidos; sub-detalle: exclusiones de cada servicio.
// APS-01 (F1-02/F1-04): permisos aps.*, cuerpo estricto y anulación lógica. DEPRECADO como fuente (D-15).
@StrictBody()
@Controller('aps-bienniums')
export class ApsBienniumsController {
  constructor(private readonly service: ApsBienniumsService) {}

  @Post() @Permissions('aps.manage')
  create(@Body() dto: CreateApsBienniumDto) {
    return this.service.create(dto);
  }

  @Get() @Permissions('aps.view')
  findAll(@Query('employeeId') employeeId?: string) {
    return this.service.findAll(employeeId);
  }

  @Get(':id') @Permissions('aps.view')
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  @Patch(':id') @Permissions('aps.manage')
  update(@Param('id') id: string, @Body() dto: UpdateApsBienniumDto) {
    return this.service.update(id, dto);
  }

  @Post(':id/void') @Permissions('aps.manage')
  remove(@Param('id') id: string, @Body() dto: VoidReasonDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.remove(id, dto.reason, user.email);
  }

  @Post(':id/services') @Permissions('aps.manage')
  addService(@Param('id') id: string, @Body() dto: CreateApsRecognizedServiceDto) {
    return this.service.addService(id, dto);
  }

  @Patch(':id/services/:serviceId') @Permissions('aps.manage')
  updateService(
    @Param('id') id: string,
    @Param('serviceId') serviceId: string,
    @Body() dto: UpdateApsRecognizedServiceDto,
  ) {
    return this.service.updateService(id, serviceId, dto);
  }

  @Post(':id/services/:serviceId/void') @Permissions('aps.manage')
  removeService(@Param('id') id: string, @Param('serviceId') serviceId: string, @Body() dto: VoidReasonDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.removeService(id, serviceId, dto.reason, user.email);
  }

  @Post(':id/services/:serviceId/exclusions') @Permissions('aps.manage')
  addExclusion(
    @Param('id') id: string,
    @Param('serviceId') serviceId: string,
    @Body() dto: CreateApsServiceExclusionDto,
  ) {
    return this.service.addExclusion(id, serviceId, dto);
  }

  @Post(':id/services/:serviceId/exclusions/:exclusionId/void') @Permissions('aps.manage')
  removeExclusion(@Param('id') id: string, @Param('serviceId') serviceId: string, @Param('exclusionId') exclusionId: string, @Body() dto: VoidReasonDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.removeExclusion(id, serviceId, exclusionId, dto.reason, user.email);
  }

  @Delete(':id') @Permissions('aps.manage')
  legacyDelete() {
    throw new BadRequestException('APS-01: los antecedentes APS no se eliminan físicamente; use la anulación con motivo (POST …/void)');
  }
}
