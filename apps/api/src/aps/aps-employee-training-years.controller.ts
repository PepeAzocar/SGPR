import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { IsString, MinLength } from 'class-validator';
import { ApsEmployeeTrainingYearsService } from './aps-employee-training-years.service.js';
import { CreateApsEmployeeTrainingYearDto } from './dto/create-aps-employee-training-year.dto.js';
import { UpdateApsEmployeeTrainingYearDto } from './dto/update-aps-employee-training-year.dto.js';
import { CreateEmployeeApsTrainingDto } from './dto/create-employee-aps-training.dto.js';
import { UpdateEmployeeApsTrainingDto } from './dto/update-employee-aps-training.dto.js';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { ProtectOwnRemuneration } from '../common/identity/own-remuneration.guard.js';
import { StrictBody } from '../common/validators/strict-body.pipe.js';

export class VoidReasonDto {
  @IsString()
  @MinLength(10)
  reason: string;
}

// Control de Capacitación APS — maestro: control anual por funcionario; detalle: cada curso tomado ese año.
// APS-01 (F1-02): permisos explícitos aps.* (sin roles legados amplios); (F1-01) cuerpo estricto; (F1-04) sin borrado físico.
@StrictBody()
@Controller('aps-employee-training-years')
export class ApsEmployeeTrainingYearsController {
  constructor(private readonly service: ApsEmployeeTrainingYearsService) {}

  @Post() @Permissions('aps.manage')
  @ProtectOwnRemuneration({ from: 'body', key: 'employeeId' })
  create(@Body() dto: CreateApsEmployeeTrainingYearDto) {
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
  update(@Param('id') id: string, @Body() dto: UpdateApsEmployeeTrainingYearDto) {
    return this.service.update(id, dto);
  }

  @Post(':id/void') @Permissions('aps.manage')
  remove(@Param('id') id: string, @Body() dto: VoidReasonDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.remove(id, dto.reason, user.email);
  }

  @Delete(':id') @Permissions('aps.manage')
  removeLegacy() {
    return this.service.physicalDeleteRejected();
  }

  @Post(':id/trainings') @Permissions('aps.manage')
  @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'apsEmployeeTrainingYear' })
  addTraining(@Param('id') id: string, @Body() dto: CreateEmployeeApsTrainingDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.addTraining(id, dto, user.email);
  }

  @Patch(':id/trainings/:trainingId') @Permissions('aps.manage')
  @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'apsEmployeeTrainingYear' })
  updateTraining(@Param('id') id: string, @Param('trainingId') trainingId: string, @Body() dto: UpdateEmployeeApsTrainingDto) {
    return this.service.updateTraining(id, trainingId, dto);
  }

  @Post(':id/trainings/:trainingId/void') @Permissions('aps.manage')
  removeTraining(@Param('id') id: string, @Param('trainingId') trainingId: string, @Body() dto: VoidReasonDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.removeTraining(id, trainingId, dto.reason, user.email);
  }

  @Delete(':id/trainings/:trainingId') @Permissions('aps.manage')
  removeTrainingLegacy() {
    return this.service.physicalDeleteRejected();
  }
}
