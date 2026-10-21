import { Body, Controller, Get, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RegularPayrollService, type RunScope } from './regular-payroll.service.js';
import { CorrectionPayrollService } from './correction-payroll.service.js';
import { PaymentsService } from './payments.service.js';

export class CalculateProcessDto {
  @IsOptional() @IsIn(['GLOBAL', 'AREA', 'COST_CENTER', 'STAFF_CATEGORY', 'EMPLOYEE']) scope?: RunScope;
  @IsOptional() @IsString() scopeReferenceId?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(5000) @IsString({ each: true }) employeeIds?: string[];
  @IsOptional() @IsString() @MaxLength(255) description?: string;
}

export class CloseDto {
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}

export class ReconcileLineDto {
  @IsString() instructionId: string;
  @IsIn(['PAID', 'REJECTED']) status: 'PAID' | 'REJECTED';
  @IsOptional() @IsString() paidAmount?: string;
  @IsOptional() @IsString() @MaxLength(100) bankReference?: string;
}

export class ReconcileDto {
  @IsArray() @ArrayMaxSize(10000) @ValidateNested({ each: true }) @Type(() => ReconcileLineDto) lines: ReconcileLineDto[];
}

export class ReissueDto {
  @IsOptional() @IsArray() @ArrayMaxSize(10000) @IsString({ each: true }) instructionIds?: string[];
}

@UseGuards(RolesGuard)
@Controller()
export class PayrollRunController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly regular: RegularPayrollService,
    private readonly corrections: CorrectionPayrollService,
    private readonly payments: PaymentsService,
  ) {}

  /** B6/B7: cálculo del proceso — regular (con alcance) o diferencias de una corrección. */
  @Roles('ADMIN', 'RRHH')
  @Post('payroll-processes/:id/calculate')
  async calculate(@Param('id') id: string, @Body() dto: CalculateProcessDto, @CurrentUser() user: AuthenticatedUser) {
    const p = await this.prisma.payrollProcess.findUnique({ where: { id }, select: { type: true } });
    if (!p) throw new NotFoundException('Proceso de nómina no encontrado');
    return p.type === 'CORRECTION' ? this.corrections.calculate(id, dto, user.email) : this.regular.calculate(id, dto, user.email);
  }

  /** B7: cierre de una corrección aprobada (saldos por cobrar y retroactivas aplicadas). */
  @Roles('ADMIN')
  @Post('payroll-processes/:id/close-correction')
  closeCorrection(@Param('id') id: string, @Body() dto: CloseDto, @CurrentUser() user: AuthenticatedUser) {
    return this.corrections.close(id, user.email, dto.reason);
  }

  @Roles('ADMIN')
  @Post('payroll-processes/:id/payments/authorize')
  authorize(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.payments.authorize(id, user.email);
  }

  @Roles('ADMIN', 'RRHH')
  @Get('payroll-processes/:id/payments')
  batches(@Param('id') id: string) {
    return this.payments.list(id);
  }

  @Roles('ADMIN')
  @Post('payment-batches/:id/file')
  file(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.payments.file(id, user.email);
  }

  @Roles('ADMIN')
  @Post('payment-batches/:id/reconcile')
  reconcile(@Param('id') id: string, @Body() dto: ReconcileDto) {
    return this.payments.reconcile(id, dto.lines);
  }

  /** C4: reemisión controlada de instrucciones rechazadas del lote (todas o las indicadas). */
  @Roles('ADMIN')
  @Post('payment-batches/:id/reissue')
  reissue(@Param('id') id: string, @Body() dto: ReissueDto, @CurrentUser() user: AuthenticatedUser) {
    return this.payments.reissue(id, user.email, dto.instructionIds);
  }

  @Roles('ADMIN', 'RRHH')
  @Get('payroll-receivables')
  receivables(@Query('employeeId') employeeId?: string) {
    return this.payments.receivables(employeeId || undefined);
  }
}
