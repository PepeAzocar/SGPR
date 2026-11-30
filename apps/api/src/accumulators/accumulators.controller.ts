import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsNumber, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { AccumulatorsService } from './accumulators.service.js';

const CATEGORIES = ['HABERES', 'DESCUENTOS', 'BASE', 'TOTAL', 'APORTES', 'INFORMATIVO'];
class CreateAccumulatorDto {
  @IsOptional() @IsIn(['LOCAL', 'CONFIGURABLE']) kind?: 'LOCAL' | 'CONFIGURABLE';
  @IsString() @MaxLength(40) code: string;
  @IsString() @MaxLength(150) name: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() @MaxLength(300) purpose?: string;
  @IsIn(CATEGORIES) category: string;
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @IsString() laborRegimeId?: string;
  @IsOptional() @IsString() targetGroupId?: string;
}
class UpdateAccumulatorDto {
  @IsOptional() @IsString() @MaxLength(150) name?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() @MaxLength(300) purpose?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsString() laborRegimeId?: string | null;
  @IsOptional() @IsString() targetGroupId?: string | null;
}
class MemberDto {
  @IsIn(['CONCEPTO', 'MARCA', 'TIPO', 'CUADRANTE', 'ACUMULADOR']) selector: string;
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
  @IsOptional() @IsIn(['PRE', 'POST', 'FINAL']) stage?: string;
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
class CopyDto {
  @IsString() @MaxLength(40) code: string;
  @IsString() @MaxLength(150) name: string;
  @IsOptional() @IsString() legalEntityId?: string;
  @IsString() effectiveFrom: string;
}
class ReasonDto { @IsString() @MaxLength(500) reason: string }
class InactivateDto { @IsString() effectiveTo: string; @IsString() @MaxLength(500) reason: string }
class SimLineDto { @IsString() conceptCode: string; @IsNumber() amount: number; @IsOptional() @IsString() contractId?: string }
class SimulateDto {
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => SimLineDto) lines?: SimLineDto[];
  @IsOptional() @IsString() payrollResultId?: string;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => MemberDto) members?: MemberDto[];
  @IsOptional() @IsIn(['PRE', 'POST', 'FINAL']) stage?: string;
  @IsOptional() @IsIn(['PESO', 'NINGUNO']) rounding?: string;
}

/**
 * ACUM-01: mantenedor de acumuladores (Nómina → Acumuladores). Consulta y mantenimiento: roles legados ADMIN y
 * RRHH o permisos RBAC del área Nómina (payroll.view / payroll.manage), con alcance por empresa en el servicio.
 * Aprobación y rechazo: permiso explícito payroll.accumulators.approve (sin atajo del rol ADMIN legado) y
 * segregación por persona respecto de quien preparó o envió la versión.
 */
@Roles('ADMIN', 'RRHH')
@Controller('accumulators')
export class AccumulatorsController {
  constructor(private readonly service: AccumulatorsService) {}

  @Get() list() { return this.service.list(); }
  @Get('dependencies') dependencies() { return this.service.dependencies(); }
  @Get(':id') get(@Param('id') id: string) { return this.service.get(id); }
  @Get(':id/history') history(@Param('id') id: string) { return this.service.history(id); }
  @Post() create(@Body() dto: CreateAccumulatorDto, @CurrentUser() u: AuthenticatedUser) { return this.service.create(dto, u?.email); }
  @Patch(':id') update(@Param('id') id: string, @Body() dto: UpdateAccumulatorDto, @CurrentUser() u: AuthenticatedUser) { return this.service.update(id, dto, u?.email); }
  @Post(':id/copy') copy(@Param('id') id: string, @Body() dto: CopyDto, @CurrentUser() u: AuthenticatedUser) { return this.service.copy(id, dto, u?.email); }
  @Post(':id/validate') validate(@Param('id') id: string, @Body() dto: VersionDto) { return this.service.preview(id, dto); }
  @Post(':id/versions') createVersion(@Param('id') id: string, @Body() dto: VersionDto, @CurrentUser() u: AuthenticatedUser) { return this.service.createVersion(id, dto, u?.email); }
  @Post(':id/associate') associate(@Param('id') id: string, @Body() dto: AssociateDto, @CurrentUser() u: AuthenticatedUser) { return this.service.associateConcept(id, dto, u?.email); }
  @Post(':id/inactivate') inactivate(@Param('id') id: string, @Body() dto: InactivateDto, @CurrentUser() u: AuthenticatedUser) { return this.service.inactivate(id, dto, u?.email); }
  @Patch('versions/:versionId') updateVersion(@Param('versionId') id: string, @Body() dto: VersionDto, @CurrentUser() u: AuthenticatedUser) { return this.service.updateVersion(id, dto, u?.email); }
  @Post('versions/:versionId/submit') submit(@Param('versionId') id: string, @CurrentUser() u: AuthenticatedUser) { return this.service.submit(id, u?.email); }
  @Roles() @Permissions('payroll.accumulators.approve')
  @Post('versions/:versionId/approve') approve(@Param('versionId') id: string, @CurrentUser() u: AuthenticatedUser) { return this.service.approve(id, u?.email); }
  @Roles() @Permissions('payroll.accumulators.approve')
  @Post('versions/:versionId/reject') reject(@Param('versionId') id: string, @Body() dto: ReasonDto, @CurrentUser() u: AuthenticatedUser) { return this.service.reject(id, dto.reason, u?.email); }
  @Post('versions/:versionId/activate') activate(@Param('versionId') id: string, @CurrentUser() u: AuthenticatedUser) { return this.service.activate(id, u?.email); }
  @Post('versions/:versionId/simulate') simulate(@Param('versionId') id: string, @Body() dto: SimulateDto, @CurrentUser() u: AuthenticatedUser) { return this.service.simulate(id, dto, u?.email); }
}
