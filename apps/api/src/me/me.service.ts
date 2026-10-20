import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { CreateMyLeaveDto } from './dto/create-my-leave.dto.js';

const payslipInclude = { employee: true, contract: true, payrollRun: true, payrollPeriod: true, employment: true, details: { include: { concept: true }, orderBy: { sequence: 'asc' as const } } };

@Injectable()
export class MeService {
  constructor(private prisma: PrismaService) {}

  private requireEmployee(employeeId: string | null): string {
    if (!employeeId) throw new NotFoundException('El usuario no está asociado a un colaborador');
    return employeeId;
  }

  profile(employeeId: string | null) {
    return this.prisma.employee.findUniqueOrThrow({ where: { id: this.requireEmployee(employeeId) } });
  }

  payslips(employeeId: string | null) {
    return this.prisma.payrollResult.findMany({
      where: { employeeId: this.requireEmployee(employeeId), isCurrent: true },
      include: { payrollPeriod: true },
      orderBy: [{ payrollPeriod: { year: 'desc' } }, { payrollPeriod: { month: 'desc' } }, { resultSequence: 'desc' }],
    });
  }

  async payslip(employeeId: string | null, id: string) {
    const result = await this.prisma.payrollResult.findFirst({
      where: { id, employeeId: this.requireEmployee(employeeId), isCurrent: true },
      include: payslipInclude,
    });
    if (!result) throw new NotFoundException('Liquidación no encontrada');
    return result;
  }

  requests(employeeId: string | null) {
    return this.prisma.leave.findMany({
      where: { employeeId: this.requireEmployee(employeeId) },
      orderBy: [{ createdAt: 'desc' }],
    });
  }

  createRequest(employeeId: string | null, dto: CreateMyLeaveDto) {
    const id = this.requireEmployee(employeeId);
    const start = new Date(dto.startDate);
    const end = new Date(dto.endDate);
    if (end < start) throw new BadRequestException('La fecha de término no puede ser anterior a la fecha de inicio');
    const days = Math.floor((Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()) - Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate())) / 86400000) + 1;
    return this.prisma.leave.create({
      data: { employeeId: id, type: dto.type, status: 'PENDING', startDate: start, endDate: end, days, reason: dto.reason?.trim() || null },
    });
  }
}
