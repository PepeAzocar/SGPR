import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { ApsTrainingActivitiesService } from './aps-training-activities.service.js';
import { CreateApsTrainingActivityDto } from './dto/create-aps-training-activity.dto.js';
import { UpdateApsTrainingActivityDto } from './dto/update-aps-training-activity.dto.js';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { StrictBody } from '../common/validators/strict-body.pipe.js';

// APS-01 (F1-02): permisos aps.*; la validación técnica (estado VALIDADA) solo la registra el Responsable Técnico
// mediante Carrera APS (trigger aps_activity_guard); una actividad validada no se modifica ni se elimina.
@StrictBody()
@Controller('aps-training-activities')
export class ApsTrainingActivitiesController {
  constructor(private readonly service: ApsTrainingActivitiesService) {}

  @Post() @Permissions('aps.manage')
  create(@Body() dto: CreateApsTrainingActivityDto) {
    return this.service.create(dto);
  }

  @Get() @Permissions('aps.view')
  findAll() {
    return this.service.findAll();
  }

  @Get(':id') @Permissions('aps.view')
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  @Patch(':id') @Permissions('aps.manage')
  update(@Param('id') id: string, @Body() dto: UpdateApsTrainingActivityDto) {
    return this.service.update(id, dto);
  }

  @Delete(':id') @Permissions('aps.manage')
  remove(@Param('id') id: string) {
    return this.service.remove(id);
  }
}
