import { EmployerScoped, PROCESS } from '../common/security/employer-scope.js';
import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { PayrollResultsService } from './payroll-results.service.js';
import { PayrollAuditService } from './payroll-audit.service.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';

@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('payroll-results')
export class PayrollResultsController {
  constructor(
    private readonly payrollResultsService: PayrollResultsService,
    private readonly audit: PayrollAuditService,
  ) {}

  @Get()
  findAll(
    @Query('employeeId') employeeId?: string,
    @Query('payrollPeriodId') payrollPeriodId?: string,
    @Query('current') current?: string,
  ) {
    return this.payrollResultsService.findAll({
      employeeId,
      payrollPeriodId,
      current: current === undefined ? undefined : current !== 'false',
    });
  }

  /** Recibo de liquidación (legal, legible; sin antecedentes bancarios completos). */
  @Get(':id/receipt')
  @EmployerScoped({ from: 'param', key: 'id', path: ['payrollResult.contractId', 'contract.legalEntityId'] })
  receipt(@Param('id') id: string) {
    return this.payrollResultsService.receipt(id);
  }

  /** «Detalle del cálculo»: anexo de trazabilidad hacia Clases de Datos, algoritmos y parámetros. */
  @Get(':id/calculation-detail')
  @EmployerScoped({ from: 'param', key: 'id', path: ['payrollResult.contractId', 'contract.legalEntityId'] })
  calculationDetail(@Param('id') id: string) {
    return this.payrollResultsService.calculationDetail(id);
  }

  /** Auditoría del cálculo (CALC-002): conceptos explicados, operación verificada y conciliación. */
  @EmployerScoped({ from: 'param', key: 'id', path: ['payrollResult.contractId', 'contract.legalEntityId'] })
  @Get(':id/audit')
  auditResult(@Param('id') id: string) {
    return this.audit.audit(id);
  }

  @Get(':id')
  @EmployerScoped({ from: 'param', key: 'id', path: ['payrollResult.contractId', 'contract.legalEntityId'] })
  findOne(@Param('id') id: string) {
    return this.payrollResultsService.findOne(id);
  }
}
