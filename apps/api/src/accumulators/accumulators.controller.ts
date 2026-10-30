import { Body, Controller, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsNumber, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { AccumulatorsService } from './accumulators.service.js';

class CreateAccumulatorDto {
  @IsString() @MaxLength(40) code: string;
  @IsString() @MaxLength(150) name: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsIn(['HABERES', 'DESCUENTOS', 'BASE', 'TOTAL', 'APORTES', 'INFORMATIVO']) category: string;
}
class UpdateAccumulatorDto {
  @IsOptional() @IsString() @MaxLength(150) name?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class MemberDto {
  @IsIn(['CONCEPTO', 'MARCA', 'TIPO', 'ACUMULADOR']) selector: string;
  @IsString() @MaxLength(60) value: string;
  @IsOptional() @IsBoolean() include?: boolean;
  @IsOptional() @IsIn([1, -1]) sign?: number;
  @IsOptional() @IsNumber() factor?: number;
  @IsOptional() @IsString() @MaxLength(300) notes?: string;
}
class VersionDto {
  @IsString() effectiveFrom: string;
  @IsOptional() @IsString() effectiveTo?: string | null;
  @IsOptional() @IsIn(['PESO', 'NINGUNO']) rounding?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => MemberDto) members: MemberDto[];
}
class AssociateDto {
  @IsString() conceptCode: string;
  @IsString() effectiveFrom: string;
  @IsOptional() @IsIn([1, -1]) sign?: number;
  @IsOptional() @IsNumber() factor?: number;
  @IsOptional() @IsBoolean() activate?: boolean;
}

/** Motor parametrizable: mantenedor de acumuladores. */
@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('accumulators')
export class AccumulatorsController {
  constructor(private readonly service: AccumulatorsService) {}

  @Get() list() { return this.service.list(); }
  @Get('dependencies') dependencies() { return this.service.dependencies(); }
  @Get(':id') get(@Param('id') id: string) { return this.service.get(id); }
  @Post() create(@Body() dto: CreateAccumulatorDto, @CurrentUser() u: AuthenticatedUser) { return this.service.create(dto, u?.email); }
  @Patch(':id') update(@Param('id') id: string, @Body() dto: UpdateAccumulatorDto) { return this.service.update(id, dto); }
  @Post(':id/versions') createVersion(@Param('id') id: string, @Body() dto: VersionDto, @CurrentUser() u: AuthenticatedUser) { return this.service.createVersion(id, dto, u?.email); }
  @Post(':id/associate') associate(@Param('id') id: string, @Body() dto: AssociateDto, @CurrentUser() u: AuthenticatedUser) { return this.service.associateConcept(id, dto, u?.email); }
  @Patch('versions/:versionId') updateVersion(@Param('versionId') id: string, @Body() dto: VersionDto) { return this.service.updateVersion(id, dto); }
  @Post('versions/:versionId/activate') activate(@Param('versionId') id: string, @CurrentUser() u: AuthenticatedUser) { return this.service.activate(id, u?.email); }
}
