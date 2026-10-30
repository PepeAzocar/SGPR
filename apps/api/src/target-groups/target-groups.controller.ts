import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { UseGuards } from '@nestjs/common';
import { IsBoolean, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { TargetGroupsService } from './target-groups.service.js';
import type { CriterionNode } from './criteria.js';

class CreateGroupDto {
  @IsString() @MaxLength(40) code: string;
  @IsString() @MaxLength(150) name: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
}
class UpdateGroupDto {
  @IsOptional() @IsString() @MaxLength(150) name?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class GroupVersionDto {
  @IsString() effectiveFrom: string;
  @IsOptional() @IsString() effectiveTo?: string | null;
  @IsObject() include: CriterionNode;
  @IsOptional() @IsObject() exclude?: CriterionNode | null;
  @IsOptional() @IsString() @MaxLength(500) notes?: string | null;
}
class PreviewDto {
  @IsOptional() @IsString() versionId?: string;
  @IsOptional() @IsObject() include?: CriterionNode;
  @IsOptional() @IsObject() exclude?: CriterionNode | null;
  @IsString() on: string;
  @IsOptional() @IsString() from?: string;
  @IsOptional() @IsString() to?: string;
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @IsString() payrollPeriodId?: string;
}
class DeactivateDto { @IsOptional() @IsString() effectiveTo?: string }

/** Motor parametrizable: mantenedor de grupos objetivo (criterios sobre Clases de Datos). */
@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('target-groups')
export class TargetGroupsController {
  constructor(private readonly service: TargetGroupsService) {}

  @Get() list() { return this.service.list(); }
  @Get('catalog') catalog() { return this.service.catalog(); }
  @Post('preview') preview(@Body() dto: PreviewDto) { return this.service.preview(dto); }
  @Get(':id') get(@Param('id') id: string) { return this.service.get(id); }
  @Post() create(@Body() dto: CreateGroupDto, @CurrentUser() u: AuthenticatedUser) { return this.service.create(dto, u?.email); }
  @Patch(':id') update(@Param('id') id: string, @Body() dto: UpdateGroupDto) { return this.service.update(id, dto); }
  @Post(':id/versions') createVersion(@Param('id') id: string, @Body() dto: GroupVersionDto, @CurrentUser() u: AuthenticatedUser) { return this.service.createVersion(id, dto, u?.email); }
  @Patch('versions/:versionId') updateVersion(@Param('versionId') id: string, @Body() dto: GroupVersionDto) { return this.service.updateVersion(id, dto); }
  @Post('versions/:versionId/activate') activate(@Param('versionId') id: string, @CurrentUser() u: AuthenticatedUser) { return this.service.activate(id, u?.email); }
  @Post('versions/:versionId/deactivate') deactivate(@Param('versionId') id: string, @Body() dto: DeactivateDto, @CurrentUser() u: AuthenticatedUser) { return this.service.deactivate(id, dto.effectiveTo, u?.email); }
}
