import { EmployerScopeService } from '../common/security/employer-scope.js';
import { ForbiddenException } from '@nestjs/common';
import { IdentityService } from '../common/identity/identity.service.js';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreatePayrollInputDto } from './dto/create-payroll-input.dto.js';
import { UpdatePayrollInputDto } from './dto/update-payroll-input.dto.js';
import { PayrollGateService } from '../payroll-calendar/payroll-gate.service.js';

const include = { employee: true, contract: { include: { laborRegime: true } }, concept: true, payrollPeriod: true };
@Injectable()
export class PayrollInputsService {
  constructor(private prisma: PrismaService, private gate: PayrollGateService, private identity: IdentityService, private scope: EmployerScopeService) {}

  /** B3: toda novedad exige la puerta de integración del proceso regular de su contrato y período. */
  private async assertIntegration(row: { contractId: string; payrollPeriodId: string }) {
    const contract = await this.prisma.contract.findUnique({ where: { id: row.contractId }, select: { legalEntityId: true, laborRegimeId: true } });
    if (!contract) throw new BadRequestException('El contrato de la imputación no existe');
    await this.gate.assertIntegration(contract, row.payrollPeriodId);
  }

  private async validate(dto: CreatePayrollInputDto | UpdatePayrollInputDto, current?: any) {
    const contractId = dto.contractId ?? current?.contractId;
    const employeeId = dto.employeeId ?? current?.employeeId;
    const conceptId = dto.conceptId ?? current?.conceptId;
    const payrollPeriodId = dto.payrollPeriodId ?? current?.payrollPeriodId;
    const [contract, concept, period] = await Promise.all([
      this.prisma.contract.findUnique({ where: { id: contractId } }),
      this.prisma.payrollConcept.findUnique({ where: { id: conceptId }, include: { laborRegimes: true } }),
      this.prisma.payrollPeriod.findUnique({ where: { id: payrollPeriodId } }),
    ]);
    if (!contract || contract.employeeId !== employeeId) throw new BadRequestException('El contrato no corresponde al funcionario');
    if (!concept || !concept.isActive || !concept.allowsManualInput || concept.type !== 'EARNING') throw new BadRequestException('El haber no admite imputación manual');
    // CT-HAB-01: un modelo de la biblioteca solo se practica en el simulador (novedades en memoria), nunca con novedades reales.
    if (concept.isLibraryModel) throw new BadRequestException(`${concept.code} es un modelo de la biblioteca de formatos: no recibe novedades reales. Practique en el simulador con datos ficticios o use «Duplicar concepto»`);
    if (!period) throw new BadRequestException('Período de nómina no encontrado');
    if (concept.laborRegimes.length && !concept.laborRegimes.some((r) => r.laborRegimeId === contract.laborRegimeId && r.isActive)) throw new BadRequestException('El haber no está habilitado para el régimen del contrato');
    const value = (key: string) => (dto as any)[key] !== undefined ? (dto as any)[key] : current?.[key];
    if (concept.inputMode === 'HOURS_MINUTES' && value('hours') == null && value('minutes') == null) throw new BadRequestException('Debe informar horas o minutos');
    if (concept.inputMode === 'AMOUNT' && value('amount') == null) throw new BadRequestException('Debe informar el monto');
    if (concept.inputMode === 'QUANTITY' && value('quantity') == null) throw new BadRequestException('Debe informar la cantidad');
    if (concept.inputMode === 'LOGICAL' && value('logicalValue') == null) throw new BadRequestException('Debe informar Sí o No');
    // CT-HAB-01: reembolso documentado (p. ej. F09): la novedad identifica su documento de respaldo.
    if (concept.requiresDocument && !String(value('documentReference') ?? '').trim()) throw new BadRequestException('Este haber exige el documento de respaldo: informe el N° de boleta, factura o comprobante');
    if (concept.inputMode === 'DATE' && !value('dateValue')) throw new BadRequestException('Debe informar la fecha');
    if (concept.inputMode === 'EXTERNAL' && !value('externalReference')) throw new BadRequestException('Debe informar la referencia de mantenimiento/origen externo');
    await this.gate.assertIntegration(contract, period.id);
    return { contract, concept, period };
  }

  async create(dto: CreatePayrollInputDto, createdBy?: string) {
    await this.validate(dto);
    const { dateValue, ...data } = dto;
    return this.prisma.payrollInput.create({ data: { ...data, createdBy, dateValue: dateValue ? new Date(dateValue) : null, effectiveFrom: new Date(dto.effectiveFrom), effectiveTo: dto.effectiveTo ? new Date(dto.effectiveTo) : null }, include });
  }
  async findAll() {
    const allowed = await this.scope.current();
    return this.prisma.payrollInput.findMany({ where: allowed ? { contract: { legalEntityId: { in: allowed } } } : {}, include, orderBy: { createdAt: 'desc' } });
  }

  async update(id: string, dto: UpdatePayrollInputDto) {
    const row = await this.prisma.payrollInput.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Imputación no encontrada');
    if (row.status === 'CANCELLED') throw new BadRequestException('Una imputación anulada no puede editarse');
    await this.validate(dto, row);
    const data: any = { ...dto };
    if (dto.dateValue !== undefined) data.dateValue = dto.dateValue ? new Date(dto.dateValue) : null;
    if (dto.effectiveFrom !== undefined) data.effectiveFrom = new Date(dto.effectiveFrom);
    if (dto.effectiveTo !== undefined) data.effectiveTo = dto.effectiveTo ? new Date(dto.effectiveTo) : null;
    // Toda modificación de un registro aprobado obliga a una nueva aprobación.
    if (row.status === 'APPROVED') Object.assign(data, { status: 'DRAFT', approvedBy: null, approvedAt: null });
    return this.prisma.payrollInput.update({ where: { id }, data, include });
  }

  /** SEG-CIERRE: doble control por persona en la aprobación de novedades. */
  private async assertNotCreator(ids: string[], approver?: string) {
    if (!approver) return;
    const rows = await this.prisma.payrollInput.findMany({ where: { id: { in: ids } }, select: { createdBy: true } });
    for (const r of rows) if (r.createdBy && (await this.identity.same({ email: approver }, { email: r.createdBy }))) throw new ForbiddenException('Segregación de funciones: quien registró la novedad no puede aprobarla');
  }

  async approve(id: string, approvedBy?: string) {
    await this.assertNotCreator([id], approvedBy);
    const row = await this.prisma.payrollInput.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Imputación no encontrada');
    if (row.status === 'CANCELLED') throw new BadRequestException('Una imputación anulada no puede aprobarse');
    await this.assertIntegration(row);
    return this.prisma.payrollInput.update({ where: { id }, data: { status: 'APPROVED', approvedBy, approvedAt: new Date(), cancelledAt: null }, include });
  }
  async approveMany(ids: string[], approvedBy?: string) {
    await this.assertNotCreator(ids, approvedBy);
    if (!Array.isArray(ids) || !ids.length) throw new BadRequestException('Debe seleccionar al menos una imputación');
    for (const row of await this.prisma.payrollInput.findMany({ where: { id: { in: ids }, status: 'DRAFT' } })) await this.assertIntegration(row);
    await this.prisma.payrollInput.updateMany({ where: { id: { in: ids }, status: 'DRAFT' }, data: { status: 'APPROVED', approvedBy, approvedAt: new Date(), cancelledAt: null } });
    return this.prisma.payrollInput.findMany({ where: { id: { in: ids } }, include });
  }
  async cancel(id: string) {
    const row = await this.prisma.payrollInput.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Imputación no encontrada');
    await this.assertIntegration(row);
    return this.prisma.payrollInput.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date() }, include });
  }
  async remove(id: string) {
    const row = await this.prisma.payrollInput.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Imputación no encontrada');
    if (row.status === 'APPROVED') throw new BadRequestException('Una imputación aprobada debe anularse antes de eliminarse');
    await this.assertIntegration(row);
    await this.prisma.payrollInput.delete({ where: { id } });
    return { deleted: true, id };
  }
}
