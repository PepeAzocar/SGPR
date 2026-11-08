import { EmployerScoped, PROCESS } from '../common/security/employer-scope.js';
import { Controller, Get, Param, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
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

  /** LIQ-OFICIAL: PDF oficial emitido (el mismo que ven y descargan los portales del colaborador). */
  @EmployerScoped({ from: 'param', key: 'id', path: ['payrollResult.contractId', 'contract.legalEntityId'] })
  @Get(':id/official-pdf')
  async officialPdf(@Param('id') id: string, @Query('inline') inline: string | undefined, @Res() res: Response) {
    const f = await this.payrollResultsService.officialPdf(id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${inline === '1' ? 'inline' : 'attachment'}; filename="${encodeURIComponent(f.fileName)}"`);
    res.setHeader('X-Document-Number', f.number); res.setHeader('X-Document-Sha256', f.sha256);
    res.end(f.buffer);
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
