import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { HrSupplementalService } from './hr-supplemental.service.js';
import { CancelHrSupplementalRecordDto, CreateHrSupplementalRecordDto, TerminateHrSupplementalRecordDto } from './dto/create-hr-supplemental-record.dto.js';

@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('hr-supplemental-records')
export class HrSupplementalController {
  constructor(private readonly service: HrSupplementalService) {}

  @Get('items')
  items() {
    return this.service.items();
  }

  @Get()
  findAll(@Query('employeeId') employeeId?: string, @Query('legalEntityId') legalEntityId?: string, @Query('itemCode') itemCode?: string) {
    return this.service.findAll({ employeeId, legalEntityId, itemCode });
  }

  @Post()
  create(@Body() dto: CreateHrSupplementalRecordDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.create(dto, user?.email ?? null);
  }

  /** MOV-01: término (baja funcional con Fecha Efectiva); la anulación sigue siendo para errores. */
  @Post(':id/terminate')
  terminate(@Param('id') id: string, @Body() dto: TerminateHrSupplementalRecordDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.terminate(id, dto.validTo, dto.reason, user?.email ?? null);
  }

  @Post(':id/cancel')
  cancel(@Param('id') id: string, @Body() dto: CancelHrSupplementalRecordDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.cancel(id, dto.reason, user?.email ?? null);
  }
}
