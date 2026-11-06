import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { MeService } from './me.service.js';
import { CreateMyLeaveDto } from './dto/create-my-leave.dto.js';

@Controller('me')
export class MeController {
  constructor(private service: MeService) {}

  /**
   * Empresas que el usuario puede seleccionar en el encabezado: las de su alcance (UserLegalEntityScope);
   * sin alcance registrado (o ADMIN), todas, igual que el alcance de GPR-GD/FE. No exige people.view
   * y no amplía permisos: solo identifica empresas, el acceso a datos lo valida cada módulo.
   */
  @Get('companies')
  companies(@CurrentUser() user: AuthenticatedUser) { return this.service.companies(user); }

  @Get('profile')
  profile(@CurrentUser() user: AuthenticatedUser) { return this.service.profile(user.employeeId); }

  @Get('payslips')
  payslips(@CurrentUser() user: AuthenticatedUser) { return this.service.payslips(user.employeeId); }

  @Get('payslips/:id')
  payslip(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) { return this.service.payslip(user.employeeId, id); }

  @Get('requests')
  requests(@CurrentUser() user: AuthenticatedUser) { return this.service.requests(user.employeeId); }

  @Post('requests')
  createRequest(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateMyLeaveDto) {
    return this.service.createRequest(user.employeeId, dto);
  }
}
