import { GoneException } from '@nestjs/common';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { EmployerScoped, PROCESS } from '../common/security/employer-scope.js';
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
import { CorrectionWizardService } from './correction-wizard.service.js';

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

/** Sin aprobación doble ni formato del banco: se reemplazó por Lotes bancarios. La consulta y conciliación histórica siguen disponibles. */
const LEGACY_PAYMENTS_CLOSED = 'Este flujo se cerró: los pagos se generan en Lotes bancarios, con dos aprobaciones';

@UseGuards(RolesGuard)
@Controller()
export class PayrollRunController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly regular: RegularPayrollService,
    private readonly corrections: CorrectionPayrollService,
    private readonly payments: PaymentsService,
    private readonly wizard: CorrectionWizardService,
  ) {}

  /** B6/B7: cálculo del proceso — regular (con alcance) o diferencias de una corrección. */
  @Roles('ADMIN', 'RRHH')
  @Post('payroll-processes/:id/calculate')
  @EmployerScoped(PROCESS())
  async calculate(@Param('id') id: string, @Body() dto: CalculateProcessDto, @CurrentUser() user: AuthenticatedUser) {
    const p = await this.prisma.payrollProcess.findUnique({ where: { id }, select: { type: true } });
    if (!p) throw new NotFoundException('Proceso de nómina no encontrado');
    return p.type === 'CORRECTION' ? this.corrections.calculate(id, dto, user.email) : this.regular.calculate(id, dto, user.email);
  }

  /** B7: cierre de una corrección aprobada (saldos por cobrar y retroactivas aplicadas). */
  @Roles('ADMIN')
  @Post('payroll-processes/:id/close-correction')
  @EmployerScoped(PROCESS())
  closeCorrection(@Param('id') id: string, @Body() dto: CloseDto, @CurrentUser() user: AuthenticatedUser) {
    // COR-01: el cierre exige el circuito de aprobación, la ventana y el permiso de cierre.
    return this.wizard.close(id, dto.reason, user);
  }

  @Permissions('payroll.payments.authorize')
  @Post('payroll-processes/:id/payments/authorize')
  @EmployerScoped(PROCESS())
  authorize(@Param('id') _id: string, @CurrentUser() _user: AuthenticatedUser) {
    throw new GoneException(LEGACY_PAYMENTS_CLOSED);
  }

  @Roles('ADMIN', 'RRHH')
  @Get('payroll-processes/:id/payments')
  @EmployerScoped(PROCESS())
  batches(@Param('id') id: string) {
    return this.payments.list(id);
  }

  @Permissions('payroll.payments.authorize')
  @Post('payment-batches/:id/file')
  @EmployerScoped({ from: 'param', key: 'id', path: ['paymentBatch.processId', 'payrollProcess.legalEntityId'] })
  file(@Param('id') _id: string, @CurrentUser() _user: AuthenticatedUser) {
    throw new GoneException(LEGACY_PAYMENTS_CLOSED);
  }

  @Permissions('payroll.payments.authorize')
  @Post('payment-batches/:id/reconcile')
  @EmployerScoped({ from: 'param', key: 'id', path: ['paymentBatch.processId', 'payrollProcess.legalEntityId'] })
  reconcile(@Param('id') id: string, @Body() dto: ReconcileDto) {
    return this.payments.reconcile(id, dto.lines);
  }

  /** C4: reemisión controlada de instrucciones rechazadas del lote (todas o las indicadas). */
  @Permissions('payroll.payments.authorize')
  @Post('payment-batches/:id/reissue')
  @EmployerScoped({ from: 'param', key: 'id', path: ['paymentBatch.processId', 'payrollProcess.legalEntityId'] })
  reissue(@Param('id') _id: string, @Body() _dto: ReissueDto, @CurrentUser() _user: AuthenticatedUser) {
    throw new GoneException(LEGACY_PAYMENTS_CLOSED);
  }

  @Roles('ADMIN', 'RRHH')
  @Get('payroll-receivables')
  receivables(@Query('employeeId') employeeId?: string) {
    return this.payments.receivables(employeeId || undefined);
  }
}
