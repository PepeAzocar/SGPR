import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { EmployeePhonesService } from './employee-phones.service.js';
import { CreateEmployeePhoneDto, UpdateEmployeePhoneDto } from './dto/employee-phone.dto.js';
import { CreateCodeNameCatalogDto, UpdateCodeNameCatalogDto } from '../common/dto/code-name-catalog.dto.js';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';

/** Mantenedor de teléfonos / contactos telefónicos de la Persona (fecha efectiva). */
@Controller('employees/:employeeId/phones')
export class EmployeePhonesController {
  constructor(private readonly service: EmployeePhonesService) {}

  @Get() @Permissions('people.view')
  list(@Param('employeeId') employeeId: string, @Query('at') at?: string) {
    return this.service.list(employeeId, at);
  }

  @Post() @Permissions('people.manage')
  create(@Param('employeeId') employeeId: string, @Body() dto: CreateEmployeePhoneDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.create(employeeId, dto, user.email);
  }

  @Patch(':id/annul') @Permissions('people.manage')
  annul(@Param('employeeId') employeeId: string, @Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.annul(employeeId, id, user.email);
  }

  @Patch(':id') @Permissions('people.manage')
  update(
    @Param('employeeId') employeeId: string,
    @Param('id') id: string,
    @Body() dto: UpdateEmployeePhoneDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.update(employeeId, id, dto, user.email);
  }
}

@Controller('phone-types')
export class PhoneTypesController {
  constructor(private readonly service: EmployeePhonesService) {}

  @Get() @Permissions('people.view') list() { return this.service.listTypes(); }
  @Post() @Permissions('utilities.manage') create(@Body() dto: CreateCodeNameCatalogDto) { return this.service.createType(dto); }
  @Patch(':id') @Permissions('utilities.manage') update(@Param('id') id: string, @Body() dto: UpdateCodeNameCatalogDto) { return this.service.updateType(id, dto); }
  @Delete(':id') @Permissions('utilities.manage') remove(@Param('id') id: string) { return this.service.removeType(id); }
}
