import { EmployerScopeService } from '../common/security/employer-scope.js';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { rethrowAsHttpError, rethrowDeleteConflict } from '../common/utils/prisma-error.util.js';
import { toDay } from '../common/effective-dating/effective-dating.js';
import { windowErrors, type WindowInput } from './gates.js';
import { CreatePayrollCalendarDto, UpdatePayrollCalendarDto } from './dto/payroll-calendar.dto.js';

const include = {
  payrollPeriod: { select: { id: true, code: true, month: true, year: true } },
  legalEntity: { select: { id: true, code: true, name: true } },
  laborRegime: { select: { id: true, code: true, name: true } },
};

const WINDOW_KEYS = ['integrationFrom', 'integrationTo', 'regularFrom', 'regularTo', 'correctionFrom', 'correctionTo'] as const;

/**
 * Programación mensual de nómina: ventanas de integración, cálculo regular y
 * corrección. Cambiar fechas nunca reabre un proceso cerrado: las puertas exigen
 * además el estado administrativo, y CLOSED es terminal en la base de datos.
 */
@Injectable()
export class PayrollCalendarService {
  constructor(private prisma: PrismaService, private scope: EmployerScopeService) {}

  private assertWindows(w: WindowInput) {
    const errors = windowErrors(w);
    if (errors.length) throw new BadRequestException(errors.join('; '));
  }

  async findAll(payrollPeriodId?: string) {
    const allowed = await this.scope.current();
    return this.prisma.payrollCalendar.findMany({
      where: { ...(payrollPeriodId ? { payrollPeriodId } : {}), ...(allowed ? { OR: [{ legalEntityId: null }, { legalEntityId: { in: allowed } }] } : {}) },
      include,
      orderBy: [{ payrollPeriod: { year: 'desc' } }, { payrollPeriod: { month: 'desc' } }, { legalEntityId: 'asc' }, { laborRegimeId: 'asc' }],
    });
  }

  async findOne(id: string) {
    const row = await this.prisma.payrollCalendar.findUnique({ where: { id }, include });
    if (!row) throw new NotFoundException('Programación de nómina no encontrada');
    return row;
  }

  async create(dto: CreatePayrollCalendarDto, user: string) {
    this.assertWindows(dto);
    const period = await this.prisma.payrollPeriod.findUnique({ where: { id: dto.payrollPeriodId } });
    if (!period) throw new BadRequestException('Período de nómina inexistente');
    const exists = await this.prisma.payrollCalendar.findFirst({
      where: { payrollPeriodId: dto.payrollPeriodId, legalEntityId: dto.legalEntityId ?? null, laborRegimeId: dto.laborRegimeId ?? null },
    });
    if (exists) throw new ConflictException('Ya existe una programación para ese período y ámbito; modifíquela en lugar de crear otra');
    try {
      return await this.prisma.payrollCalendar.create({
        data: {
          payrollPeriodId: dto.payrollPeriodId,
          legalEntityId: dto.legalEntityId ?? null,
          laborRegimeId: dto.laborRegimeId ?? null,
          ...Object.fromEntries(WINDOW_KEYS.map((k) => [k, toDay(dto[k])])),
          notes: dto.notes,
          createdBy: user,
        } as Parameters<typeof this.prisma.payrollCalendar.create>[0]['data'],
        include,
      });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  async update(id: string, dto: UpdatePayrollCalendarDto, user: string) {
    const current = await this.findOne(id);
    const next = Object.fromEntries(WINDOW_KEYS.map((k) => [k, dto[k] ?? current[k].toISOString().slice(0, 10)])) as unknown as WindowInput;
    this.assertWindows(next);
    try {
      return await this.prisma.payrollCalendar.update({
        where: { id },
        data: { ...Object.fromEntries(WINDOW_KEYS.map((k) => [k, toDay(next[k])])), notes: dto.notes, updatedBy: user },
        include,
      });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  async remove(id: string) {
    const row = await this.findOne(id);
    const started = await this.prisma.payrollProcess.count({ where: { payrollPeriodId: row.payrollPeriodId, status: { notIn: ['PLANNED', 'CANCELLED'] } } });
    if (started) throw new ConflictException('No se puede eliminar: el período tiene procesos de nómina iniciados; modifique las fechas en su lugar');
    try {
      return await this.prisma.payrollCalendar.delete({ where: { id } });
    } catch (err) {
      rethrowDeleteConflict(err, 'No se puede eliminar la programación');
    }
  }
}
