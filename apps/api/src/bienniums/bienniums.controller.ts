import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { BienniumsService } from './bienniums.service.js';
import { AddExperienceDocumentDto, ApproveExperienceRecordDto, CertifyExperienceRecordDto, CreateBienniumPolicyDto, CreateExperienceRecordDto, ReasonDto, RejectExperienceRecordDto, UpdateBienniumPolicyDto, UpdateExperienceRecordDto } from './dto/experience.dto.js';

@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('employee-experience')
export class BienniumsController {
  constructor(private readonly service: BienniumsService) {}

  @Get('policies')
  policies() {
    return this.service.policies();
  }

  @Post('policies')
  @Roles('ADMIN')
  createPolicy(@Body() dto: CreateBienniumPolicyDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.createPolicy(dto, user?.email ?? null);
  }

  @Patch('policies/:id')
  @Roles('ADMIN')
  updatePolicy(@Param('id') id: string, @Body() dto: UpdateBienniumPolicyDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.updatePolicy(id, dto, user?.email ?? null);
  }

  @Get()
  overview(@Query('employeeId') employeeId: string, @Query('asOf') asOf?: string) {
    return this.service.overview(employeeId, asOf);
  }

  @Post()
  create(@Body() dto: CreateExperienceRecordDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.create(dto, user?.email ?? null);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateExperienceRecordDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.update(id, dto, user?.email ?? null);
  }

  @Post(':id/documents')
  addDocument(@Param('id') id: string, @Body() dto: AddExperienceDocumentDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.addDocument(id, dto, user?.email ?? null);
  }

  @Get(':id/history')
  history(@Param('id') id: string) {
    return this.service.history(id);
  }

  // APS-01 (F1-02/F1-03): certificar y aprobar experiencia son controles con permiso explícito (sin atajo ADMIN/RRHH).
  @Post(':id/certify') @Permissions('people.experience.certify')
  certify(@Param('id') id: string, @Body() dto: CertifyExperienceRecordDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.certify(id, dto?.reason, user?.email ?? null);
  }

  @Post(':id/reject')
  reject(@Param('id') id: string, @Body() dto: RejectExperienceRecordDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.reject(id, dto, user?.email ?? null);
  }

  @Post(':id/approve') @Permissions('people.experience.approve')
  approve(@Param('id') id: string, @Body() dto: ApproveExperienceRecordDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.approve(id, dto, user?.email ?? null);
  }

  @Post(':id/delete')
  remove(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.remove(id, dto.reason, user?.email ?? null);
  }
}
