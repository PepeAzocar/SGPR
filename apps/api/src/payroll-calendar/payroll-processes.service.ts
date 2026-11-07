import { EmployerScopeService } from '../common/security/employer-scope.js';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';
import { PayrollGateService } from './payroll-gate.service.js';
import { canTransition, dayOf, STATUS_LABELS, type ProcessStatus } from './gates.js';
import { assertNoBlockedResults } from '../payroll-run/blocks.js';
import { CreateRegularProcessDto, TransitionProcessDto } from './dto/payroll-calendar.dto.js';

const include = {
  payrollPeriod: { select: { id: true, code: true, month: true, year: true, referenceDate: true } },
  legalEntity: { select: { id: true, code: true, name: true } },
  laborRegime: { select: { id: true, code: true, name: true, engineRegime: true } },
  regularProcess: { select: { id: true, status: true } },
  // Solo liquidaciones vigentes (las reemplazadas por un recálculo quedan en la bitácora de ejecuciones).
  _count: { select: { results: { where: { isCurrent: true } }, corrections: true } },
};
type Tx = Prisma.TransactionClient;

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    rethrowAsHttpError(err);
  }
}

/**
 * Procesos de nómina (B3): uno REGULAR por empleador + período + régimen y
 * correcciones numeradas. Las transiciones respetan la máquina de estados (también
 * aplicada por el trigger PayrollProcess_guard) y quedan en la bitácora.
 */
@Injectable()
export class PayrollProcessesService {
  constructor(
    private prisma: PrismaService,
    private gate: PayrollGateService,
    private scope: EmployerScopeService,
  ) {}

  private async event(tx: Tx, processId: string, fromStatus: ProcessStatus | null, toStatus: ProcessStatus, user: string, reason?: string) {
    await tx.payrollProcessEvent.create({ data: { processId, fromStatus, toStatus, createdBy: user, reason } });
  }

  /** Proceso con su calendario efectivo, sus puertas y las operaciones habilitadas hoy. */
  private async present<T extends Parameters<PayrollGateService['gatesOf']>[0] & { id: string; type: 'REGULAR' | 'CORRECTION'; status: ProcessStatus }>(p: T) {
    const { calendar, gates, today } = await this.gate.gatesOf(p);
    const operations = {
      openIntegration: p.type === 'REGULAR' && canTransition('REGULAR', p.status, 'INTEGRATION_OPEN'),
      openCalculation: p.type === 'REGULAR' && canTransition('REGULAR', p.status, 'CALCULATION_OPEN'),
      calculate: gates.regularCalculation.allowed,
      close: p.type === 'REGULAR' && gates.close.allowed,
      createCorrection: p.type === 'REGULAR' && gates.correction.allowed,
      cancel: p.type === 'CORRECTION' && canTransition('CORRECTION', p.status, 'CANCELLED'),
    };
    return {
      ...p,
      statusLabel: STATUS_LABELS[p.status],
      today,
      calendar: calendar && {
        id: calendar.id,
        scope: calendar.legalEntityId || calendar.laborRegimeId ? 'ESPECIFICA' : 'COMUN',
        integration: { from: dayOf(calendar.integrationFrom), to: dayOf(calendar.integrationTo) },
        regular: { from: dayOf(calendar.regularFrom), to: dayOf(calendar.regularTo) },
        correction: { from: dayOf(calendar.correctionFrom), to: dayOf(calendar.correctionTo) },
      },
      gates,
      operations,
    };
  }

  async findAll(filters: { payrollPeriodId?: string }) {
    const rows = await this.prisma.payrollProcess.findMany({
      where: { payrollPeriodId: filters.payrollPeriodId || undefined, ...(await this.scope.where('legalEntityId')) },
      include,
      orderBy: [{ payrollPeriod: { year: 'desc' } }, { payrollPeriod: { month: 'desc' } }, { legalEntityId: 'asc' }, { laborRegimeId: 'asc' }, { type: 'asc' }, { correctionNumber: 'asc' }],
    });
    return Promise.all(rows.map((r) => this.present(r)));
  }

  async findOne(id: string) {
    const row = await this.prisma.payrollProcess.findUnique({
      where: { id },
      include: { ...include, events: { orderBy: { createdAt: 'asc' } } },
    });
    if (!row) throw new NotFoundException('Proceso de nómina no encontrado');
    return this.present(row);
  }

  async createRegular(dto: CreateRegularProcessDto, user: string) {
    const [period, entity, regime] = await Promise.all([
      this.prisma.payrollPeriod.findUnique({ where: { id: dto.payrollPeriodId } }),
      this.prisma.legalEntity.findUnique({ where: { id: dto.legalEntityId } }),
      this.prisma.laborRegime.findUnique({ where: { id: dto.laborRegimeId } }),
    ]);
    if (!period || !entity || !regime) throw new BadRequestException('Período, empleador o régimen jurídico inexistente');
    if (await this.gate.findRegular(dto.legalEntityId, dto.payrollPeriodId, dto.laborRegimeId)) {
      throw new ConflictException(`Ya existe la nómina regular ${period.code} de ${entity.name} para el régimen ${regime.name}`);
    }
    const created = await guarded(() =>
      this.prisma.$transaction(async (tx) => {
        const p = await tx.payrollProcess.create({
          data: { ...dto, type: 'REGULAR', status: 'PLANNED', createdBy: user },
        });
        await this.event(tx, p.id, null, 'PLANNED', user, 'Creación del proceso regular');
        return p;
      }),
    );
    return this.findOne(created.id);
  }

  /** Crea los procesos regulares faltantes para cada empleador y régimen con contratos vigentes en el período. */
  async generateForPeriod(payrollPeriodId: string, user: string) {
    const period = await this.prisma.payrollPeriod.findUnique({ where: { id: payrollPeriodId } });
    if (!period) throw new BadRequestException('Período de nómina inexistente');
    const start = new Date(Date.UTC(period.year, period.month - 1, 1));
    const end = new Date(Date.UTC(period.year, period.month, 0));
    const combos = await this.prisma.contract.findMany({
      where: { isActive: true, startDate: { lte: end }, OR: [{ endDate: null }, { endDate: { gte: start } }] },
      distinct: ['legalEntityId', 'laborRegimeId'],
      select: { legalEntityId: true, laborRegimeId: true },
    });
    const created: string[] = [];
    const allowed = await this.scope.current();
    for (const c of combos) {
      if (allowed && !allowed.includes(c.legalEntityId)) continue;
      if (await this.gate.findRegular(c.legalEntityId, payrollPeriodId, c.laborRegimeId)) continue;
      created.push((await this.createRegular({ payrollPeriodId, ...c }, user)).id);
    }
    return { combinations: combos.length, created: created.length, ids: created };
  }

  async transition(id: string, dto: TransitionProcessDto, user: string) {
    const p = await this.prisma.payrollProcess.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Proceso de nómina no encontrado');
    if (p.type === 'CORRECTION' && dto.to === 'APPROVED') {
      throw new ConflictException('La aprobación de una corrección se realiza por su circuito de aprobación (Continuar corrección → Revisar y cerrar)');
    }
    if (!canTransition(p.type, p.status, dto.to)) {
      throw new ConflictException(`Transición no permitida para un proceso ${p.type === 'REGULAR' ? 'regular' : 'de corrección'}: ${STATUS_LABELS[p.status]} → ${STATUS_LABELS[dto.to]}`);
    }
    await guarded(() =>
      this.prisma.$transaction(async (tx) => {
        await tx.payrollProcess.update({ where: { id }, data: { status: dto.to } });
        await this.event(tx, id, p.status, dto.to, user, dto.reason);
      }),
    );
    return this.findOne(id);
  }

  /**
   * Cierre definitivo de la nómina regular: exige la puerta de cierre, marca sus
   * liquidaciones como FINAL y deja el proceso en CLOSED (terminal en la base de datos).
   */
  async close(id: string, user: string, reason?: string) {
    const p = await this.prisma.payrollProcess.findUnique({ where: { id }, include: { regularProcess: { select: { status: true } } } });
    if (!p) throw new NotFoundException('Proceso de nómina no encontrado');
    if (p.type !== 'REGULAR') throw new BadRequestException('Las correcciones se cierran en su propio flujo (B7)');
    const { gates } = await this.gate.gatesOf(p);
    this.gate.assertGate(gates, 'close', 'Cierre definitivo');
    await assertNoBlockedResults(this.prisma, id, 'Cierre definitivo');
    await guarded(() =>
      this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ status: string; activeRunId: string | null }>>`SELECT "status", "activeRunId" FROM "PayrollProcess" WHERE "id" = ${id} FOR UPDATE`;
        if (locked[0]?.status !== 'CALCULATED' || locked[0]?.activeRunId) throw new ConflictException('El proceso cambió de estado; vuelva a intentarlo');
        await tx.payrollResult.updateMany({ where: { processId: id, isCurrent: true, status: 'CALCULATED' }, data: { status: 'FINAL' } });
        await tx.payrollProcess.update({ where: { id }, data: { status: 'CLOSED', closedAt: new Date(), closedBy: user } });
        await this.event(tx, id, 'CALCULATED', 'CLOSED', user, reason ?? 'Cierre definitivo de la nómina regular');
      }),
    );
    return this.findOne(id);
  }

  /** Nueva corrección (borrador) sobre una nómina regular cerrada, dentro de la ventana de corrección. */
  async createCorrection(regularId: string, description: string, user: string) {
    const regular = await this.prisma.payrollProcess.findUnique({ where: { id: regularId } });
    if (!regular) throw new NotFoundException('Proceso de nómina no encontrado');
    if (regular.type !== 'REGULAR') throw new BadRequestException('Las correcciones se crean sobre un proceso regular');
    const { gates } = await this.gate.gatesOf(regular);
    this.gate.assertGate(gates, 'correction', 'Nómina de corrección');
    if (!description?.trim()) throw new BadRequestException('Debe registrar el motivo de la corrección');
    // COR-01: a lo más una corrección abierta por nómina regular (se continúa, no se duplica).
    const open = await this.prisma.payrollProcess.findFirst({ where: { regularProcessId: regularId, type: 'CORRECTION', status: { in: ['DRAFT', 'CALCULATED', 'APPROVED'] } }, select: { id: true, correctionNumber: true } });
    if (open) throw new ConflictException(`Ya existe la corrección N° ${open.correctionNumber} abierta para esta nómina: continúela en lugar de crear otra`);
    const created = await guarded(() =>
      this.prisma.$transaction(async (tx) => {
        const last = await tx.payrollProcess.findFirst({
          where: { regularProcessId: regularId, type: 'CORRECTION' },
          orderBy: { correctionNumber: 'desc' },
          select: { correctionNumber: true },
        });
        const p = await tx.payrollProcess.create({
          data: {
            legalEntityId: regular.legalEntityId, payrollPeriodId: regular.payrollPeriodId, laborRegimeId: regular.laborRegimeId,
            type: 'CORRECTION', correctionNumber: (last?.correctionNumber ?? 0) + 1, regularProcessId: regularId,
            status: 'DRAFT', description: description.trim(), createdBy: user,
          },
        });
        await this.event(tx, p.id, null, 'DRAFT', user, description);
        return p;
      }),
    );
    return this.findOne(created.id);
  }
}
