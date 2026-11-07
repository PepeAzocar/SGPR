import { EmployerScopeService } from '../common/security/employer-scope.js';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { RegularPayrollService } from '../payroll-run/regular-payroll.service.js';
import { PayrollGateService } from '../payroll-calendar/payroll-gate.service.js';
import { rethrowAsHttpError, rethrowDeleteConflict } from '../common/utils/prisma-error.util.js';

import { CreatePayrollPeriodDto } from './dto/create-payroll-period.dto.js';
import { UpdatePayrollPeriodDto } from './dto/update-payroll-period.dto.js';
import {
  CalculatePayrollDto,
  PayrollRunScopeDto,
  PayrollRunTypeDto,
} from './dto/calculate-payroll.dto.js';

const resultInclude = {
  employee: true,
  details: { include: { concept: true } },
  employment: true,
};

@Injectable()
export class PayrollPeriodsService {
  constructor(
    private prisma: PrismaService,
    private gate: PayrollGateService,
    private regular: RegularPayrollService,
    private scope: EmployerScopeService,
  ) {}

  create(dto: CreatePayrollPeriodDto) {
    return this.prisma.payrollPeriod.create({ data: dto });
  }
  findAll() {
    return this.prisma.payrollPeriod.findMany({
      orderBy: [{ year: 'desc' }, { month: 'desc' }],
    });
  }

  async findOne(id: string) {
    const allowed = await this.scope.current();
    const period = await this.prisma.payrollPeriod.findUnique({
      where: { id },
      include: {
        results: {
          where: { isCurrent: true, ...(allowed ? { contract: { legalEntityId: { in: allowed } } } : {}) },
          include: resultInclude,
          orderBy: { employee: { lastName: 'asc' } },
        },
      },
    });
    if (!period) throw new NotFoundException('Per铆odo no encontrado');
    return period;
  }

  async findRuns(id: string) {
    const period = await this.prisma.payrollPeriod.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!period) throw new NotFoundException('Per铆odo no encontrado');
    const allowed = await this.scope.current();
    return this.prisma.payrollRun.findMany({
      where: { payrollPeriodId: id, ...(allowed ? { process: { legalEntityId: { in: allowed } } } : {}) },
      include: {
        items: {
          include: { employee: true },
          orderBy: [{ status: 'asc' }, { employee: { lastName: 'asc' } }],
        },
      },
      orderBy: { runNumber: 'desc' },
    });
  }

  async update(id: string, dto: UpdatePayrollPeriodDto) {
    await this.findOne(id);
    try {
      return await this.prisma.payrollPeriod.update({ where: { id }, data: dto });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }
  async remove(id: string) {
    await this.findOne(id);
    try {
      return await this.prisma.payrollPeriod.delete({ where: { id } });
    } catch (err) {
      rethrowDeleteConflict(err, 'No se puede eliminar: el período tiene calendario, procesos, ejecuciones o liquidaciones asociadas');
    }
  }

  /**
   * B6: el cálculo es por proceso de nómina (empleador + período + régimen). Este
   * punto de entrada conserva la pantalla existente: calcula, con el alcance pedido,
   * cada proceso regular del período que tenga la puerta de cálculo abierta.
   */
  async calculate(
    id: string,
    dto: CalculatePayrollDto = { scope: PayrollRunScopeDto.GLOBAL, runType: PayrollRunTypeDto.REGULAR },
    user = 'sistema',
  ) {
    if ((dto.runType ?? 'REGULAR') !== 'REGULAR') {
      throw new BadRequestException('Este cálculo corresponde a la nómina regular; las correcciones se calculan en su proceso de corrección');
    }
    const period = await this.prisma.payrollPeriod.findUnique({ where: { id } });
    if (!period) throw new NotFoundException('Período no encontrado');
    // SEG-CIERRE: solo los procesos de las empresas del alcance del usuario.
    const processes = await this.prisma.payrollProcess.findMany({ where: { payrollPeriodId: id, type: 'REGULAR', ...(await this.scope.where('legalEntityId')) }, orderBy: { createdAt: 'asc' } });
    const closed: string[] = [];
    const runs: Array<Awaited<ReturnType<RegularPayrollService['calculate']>>> = [];
    for (const p of processes) {
      const { gates } = await this.gate.gatesOf(p);
      if (!gates.regularCalculation.allowed) { closed.push(...gates.regularCalculation.reasons); continue; }
      try {
        runs.push(await this.regular.calculate(p.id, { scope: dto.scope, scopeReferenceId: dto.scopeReferenceId, description: dto.description }, user));
      } catch (err) {
        if (err instanceof BadRequestException && /elegibles/.test(err.message)) continue;
        throw err;
      }
    }
    if (!runs.length) {
      throw new BadRequestException(closed.length ? `Cálculo no habilitado: ${[...new Set(closed)].join('; ')}` : 'No existen colaboradores elegibles para el alcance seleccionado');
    }
    const sum = (k: 'selected' | 'calculated' | 'inconsistent') => runs.reduce((n, r) => n + r[k], 0);
    return {
      runId: runs[0].runId, runNumber: runs[0].runNumber, runType: 'REGULAR', status: runs.every((r) => r.status === 'COMPLETED') ? 'COMPLETED' : 'COMPLETED_WITH_ERRORS',
      scope: dto.scope ?? 'GLOBAL', scopeLabel: runs[0].scopeLabel, selected: sum('selected'), calculated: sum('calculated'), inconsistent: sum('inconsistent'), runs,
    };
  }
}
