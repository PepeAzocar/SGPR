import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { closingDayFor } from '../integration/closing-day.js';
import { CreateEmployeeBankAccountDto } from './dto/create-employee-bank-account.dto.js';
import { UpdateEmployeeBankAccountDto } from './dto/update-employee-bank-account.dto.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';

const include = { bank: true, accountType: true, paymentMethod: true, employeeEvent: true };

@Injectable()
export class EmployeeBankAccountsService {
  constructor(
    private prisma: PrismaService,
    private outbox: IntegrationOutboxService,
  ) {}

  /** Evento de integración (B5) en la misma transacción que el cambio. */
  private emit(tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0], row: { id: string; employeeId: string; effectiveFrom: Date; effectiveTo: Date | null; updatedAt?: Date }, operation: 'CREATE' | 'UPDATE' | 'DELETE', from?: Date) {
    return this.outbox.record(tx, {
      aggregateId: row.employeeId, sourceType: 'BANK_ACCOUNT', sourceTable: 'EmployeeBankAccount', sourceId: row.id, operation,
      effectiveFrom: from && from < row.effectiveFrom ? from : row.effectiveFrom, effectiveTo: row.effectiveTo, version: row.updatedAt ?? null,
    });
  }

  async create(dto: CreateEmployeeBankAccountDto) {
    const isPrimary = dto.isPrimary ?? true;
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Igual que EmployeeAfp: no se sobrescribe la cuenta anterior, se
        // cierra su vigencia en la fecha en que empieza a regir la nueva.
        if (isPrimary) {
          const previous = await tx.employeeBankAccount.findMany({ where: { employeeId: dto.employeeId, isPrimary: true, status: 'ACTIVE', effectiveTo: null } });
          for (const p of previous) {
            await tx.employeeBankAccount.update({ where: { id: p.id }, data: { status: 'FINISHED', effectiveTo: closingDayFor(p.effectiveFrom, dto.effectiveFrom) } });
            await this.emit(tx, { ...p, effectiveTo: closingDayFor(p.effectiveFrom, dto.effectiveFrom) }, 'UPDATE');
          }
        }
        const created = await tx.employeeBankAccount.create({ data: { ...dto, isPrimary }, include });
        await this.emit(tx, created, 'CREATE');
        return created;
      });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  findAll(employeeId?: string) {
    return this.prisma.employeeBankAccount.findMany({
      where: employeeId ? { employeeId } : undefined,
      include,
      orderBy: { effectiveFrom: 'desc' },
    });
  }

  async findOne(id: string) {
    const account = await this.prisma.employeeBankAccount.findUnique({ where: { id }, include });
    if (!account) throw new NotFoundException('Cuenta bancaria no encontrada');
    return account;
  }

  async update(id: string, dto: UpdateEmployeeBankAccountDto) {
    const current = await this.findOne(id);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const updated = await tx.employeeBankAccount.update({ where: { id }, data: dto, include });
        await this.emit(tx, updated, 'UPDATE', current.effectiveFrom);
        return updated;
      });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  async remove(id: string) {
    const current = await this.findOne(id);
    return this.prisma.$transaction(async (tx) => {
      await this.emit(tx, current, 'DELETE');
      return tx.employeeBankAccount.delete({ where: { id } });
    });
  }
}
