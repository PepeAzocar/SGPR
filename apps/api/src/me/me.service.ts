import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { CreateMyLeaveDto } from './dto/create-my-leave.dto.js';

const payslipInclude = { employee: true, contract: true, payrollRun: true, payrollPeriod: true, employment: true, details: { include: { concept: true }, orderBy: { sequence: 'asc' as const } } };

@Injectable()
export class MeService {
  constructor(private prisma: PrismaService) {}

  async companies(user: { userId: string; role: string }) {
    const scoped = user.role === 'ADMIN' ? [] : await this.prisma.userLegalEntityScope.findMany({ where: { userId: user.userId }, select: { legalEntityId: true } });
    const ids = scoped.map((s) => s.legalEntityId);
    const rows = await this.prisma.legalEntity.findMany({ where: ids.length ? { id: { in: ids } } : {}, select: { id: true, code: true, name: true, status: true }, orderBy: { name: 'asc' } });
    return rows.map((r) => ({ ...r, restricted: ids.length > 0 }));
  }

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
    // Las vacaciones se solicitan en el Portal del Colaborador, con control de saldo, circuito de
    // autorización y comprobante documental; esta vía antigua no valida saldo y se cierra para ellas.
    if (dto.type === 'VACATION') throw new BadRequestException('Las vacaciones se solicitan en el Portal del Colaborador (Mis vacaciones), con control de saldo y comprobante');
    const start = new Date(dto.startDate);
    const end = new Date(dto.endDate);
    if (end < start) throw new BadRequestException('La fecha de término no puede ser anterior a la fecha de inicio');
    const days = Math.floor((Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()) - Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate())) / 86400000) + 1;
    return this.prisma.leave.create({
      data: { employeeId: id, type: dto.type, status: 'PENDING', startDate: start, endDate: end, days, reason: dto.reason?.trim() || null },
    });
  }
}
