import { EmployerScoped, PROCESS } from '../common/security/employer-scope.js';
import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { PayrollCalendarService } from './payroll-calendar.service.js';
import { PayrollProcessesService } from './payroll-processes.service.js';
import {
  CloseProcessDto,
  CreateCorrectionDto,
  CreatePayrollCalendarDto,
  CreateRegularProcessDto,
  GenerateProcessesDto,
  TransitionProcessDto,
  UpdatePayrollCalendarDto,
} from './dto/payroll-calendar.dto.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';

@UseGuards(RolesGuard)
@Controller('payroll-calendars')
export class PayrollCalendarController {
  constructor(private readonly service: PayrollCalendarService) {}

  @Roles('ADMIN', 'RRHH')
  @Get()
  findAll(@Query('payrollPeriodId') payrollPeriodId?: string) {
    return this.service.findAll(payrollPeriodId || undefined);
  }

  @Roles('ADMIN', 'RRHH')
  @Get(':id')
  @EmployerScoped({ from: 'param', key: 'id', path: ['payrollCalendar.legalEntityId'], common: true })
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  @Roles('ADMIN')
  @Post()
  @EmployerScoped({ from: 'body', key: 'legalEntityId', common: true })
  create(@Body() dto: CreatePayrollCalendarDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.create(dto, user.email);
  }

  @Roles('ADMIN')
  @Patch(':id')
  @EmployerScoped({ from: 'param', key: 'id', path: ['payrollCalendar.legalEntityId'], common: true })
  update(@Param('id') id: string, @Body() dto: UpdatePayrollCalendarDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.update(id, dto, user.email);
  }

  @Roles('ADMIN')
  @Delete(':id')
  @EmployerScoped({ from: 'param', key: 'id', path: ['payrollCalendar.legalEntityId'], common: true })
  remove(@Param('id') id: string) {
    return this.service.remove(id);
  }
}

@UseGuards(RolesGuard)
@Controller('payroll-processes')
export class PayrollProcessesController {
  constructor(private readonly service: PayrollProcessesService) {}

  @Roles('ADMIN', 'RRHH')
  @Get()
  findAll(@Query('payrollPeriodId') payrollPeriodId?: string) {
    return this.service.findAll({ payrollPeriodId });
  }

  @Roles('ADMIN', 'RRHH')
  @Get(':id')
  @EmployerScoped(PROCESS())
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  @Roles('ADMIN')
  @Post()
  @EmployerScoped({ from: 'body', key: 'legalEntityId' })
  create(@Body() dto: CreateRegularProcessDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.createRegular(dto, user.email);
  }

  @Roles('ADMIN')
  @Post('generate')
  generate(@Body() dto: GenerateProcessesDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.generateForPeriod(dto.payrollPeriodId, user.email);
  }

  @Roles('ADMIN', 'RRHH')
  @Post(':id/transition')
  @EmployerScoped(PROCESS())
  transition(@Param('id') id: string, @Body() dto: TransitionProcessDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.transition(id, dto, user.email);
  }

  @Roles('ADMIN')
  @Post(':id/close')
  @EmployerScoped(PROCESS())
  close(@Param('id') id: string, @Body() dto: CloseProcessDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.close(id, user.email, dto.reason);
  }

  @Roles('ADMIN')
  @Post(':id/corrections')
  @EmployerScoped(PROCESS())
  createCorrection(@Param('id') id: string, @Body() dto: CreateCorrectionDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.createCorrection(id, dto.description, user.email);
  }
}
