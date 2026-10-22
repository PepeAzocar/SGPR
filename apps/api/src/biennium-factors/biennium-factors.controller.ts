import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { Allow, IsArray, IsInt, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { BienniumFactorsService } from './biennium-factors.service.js';

class FactorDto {
  @IsInt() bienniumNumber: number;
  /** Texto o número: el servicio lo valida como decimal de 3 enteros y 4 decimales. */
  @Allow()
  factor: number | string;
}

class FactorTableDto {
  @IsString() laborRegimeId: string;
  @IsString() effectiveFrom: string;
  @IsOptional() @IsString() effectiveTo?: string | null;
  @IsOptional() @IsString() @MaxLength(300) source?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => FactorDto) factors: FactorDto[];
}

@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('biennium-factor-tables')
export class BienniumFactorsController {
  constructor(private readonly service: BienniumFactorsService) {}

  @Get('regimes')
  regimes() {
    return this.service.regimes();
  }

  @Get()
  findAll(@Query('laborRegimeId') laborRegimeId?: string) {
    return this.service.findAll(laborRegimeId);
  }

  @Roles('ADMIN')
  @Post()
  create(@Body() dto: FactorTableDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.create(dto, user?.email ?? null);
  }

  @Roles('ADMIN')
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: FactorTableDto) {
    return this.service.update(id, dto);
  }

  @Roles('ADMIN')
  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.service.remove(id);
  }

  @Roles('ADMIN')
  @Post(':id/activate')
  activate(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.activate(id, user?.email ?? null);
  }

  @Roles('ADMIN')
  @Post(':id/deactivate')
  deactivate(@Param('id') id: string) {
    return this.service.deactivate(id);
  }
}
