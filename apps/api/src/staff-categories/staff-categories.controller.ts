import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { StaffCategoriesService } from './staff-categories.service.js';
import { CreateStaffCategoryDto } from './dto/create-staff-category.dto.js';
import { UpdateStaffCategoryDto } from './dto/update-staff-category.dto.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';

@UseGuards(RolesGuard)
@Controller('staff-categories')
export class StaffCategoriesController {
  constructor(private readonly staffCategoriesService: StaffCategoriesService) {}

  @Roles('ADMIN')
  @Post()
  create(@Body() dto: CreateStaffCategoryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.staffCategoriesService.create(dto, user.email);
  }

  @Roles('ADMIN', 'RRHH')
  @Get()
  findAll(@Query('laborRegimeId') laborRegimeId?: string) {
    return this.staffCategoriesService.findAll(laborRegimeId || undefined);
  }

  @Roles('ADMIN', 'RRHH')
  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.staffCategoriesService.findOne(id);
  }

  @Roles('ADMIN')
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateStaffCategoryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.staffCategoriesService.update(id, dto, user.email);
  }

  @Roles('ADMIN')
  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.staffCategoriesService.remove(id);
  }
}
