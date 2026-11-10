import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { PayrollConceptsService } from './payroll-concepts.service.js';
import { CreatePayrollConceptDto } from './dto/create-payroll-concept.dto.js';
import { UpdatePayrollConceptDto } from './dto/update-payroll-concept.dto.js';
import { DuplicatePayrollConceptDto } from './dto/duplicate-payroll-concept.dto.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';

@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('payroll-concepts')
export class PayrollConceptsController {
  constructor(private readonly payrollConceptsService: PayrollConceptsService) {}

  @Post()
  create(@Body() dto: CreatePayrollConceptDto, @CurrentUser() user: AuthenticatedUser) {
    return this.payrollConceptsService.create(dto, user.email);
  }

  @Get()
  findAll() {
    return this.payrollConceptsService.findAll();
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.payrollConceptsService.findOne(id);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdatePayrollConceptDto, @CurrentUser() user: AuthenticatedUser) {
    return this.payrollConceptsService.update(id, dto, user.email);
  }

  /** LM-7: validación documentada del tratamiento de un concepto configurable del motor (solo administrador). */
  @Post(':id/treatment-validation')
  @Roles('ADMIN')
  validateTreatment(@Param('id') id: string, @Body() body: { reference: string }, @CurrentUser() user: AuthenticatedUser) {
    return this.payrollConceptsService.validateTreatment(id, body?.reference, user.email);
  }

  /** CT-HAB-01: copia un concepto configurable (p. ej. un modelo F01-F10) como concepto nuevo, con su versión 1 en BORRADOR. */
  @Post(':id/duplicate')
  duplicate(@Param('id') id: string, @Body() dto: DuplicatePayrollConceptDto, @CurrentUser() user: AuthenticatedUser) {
    return this.payrollConceptsService.duplicate(id, dto, user.email);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.payrollConceptsService.remove(id);
  }
}
