import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { todayDay } from '../contracts/agreement-validity.js';
import { evaluateGates, resolveCalendar, type ProcessGates } from './gates.js';

type GateName = keyof ProcessGates;

/**
 * Puertas de nómina (B3): única fuente de verdad sobre qué operación está habilitada
 * para un proceso en el día de hoy (America/Santiago), combinando estado
 * administrativo y ventanas del calendario. La base de datos protege además la
 * unicidad, las transiciones y los resultados de procesos cerrados o pagados.
 */
@Injectable()
export class PayrollGateService {
  constructor(private prisma: PrismaService) {}

  today(): string {
    return todayDay();
  }

  async calendarFor(payrollPeriodId: string, legalEntityId: string, laborRegimeId: string) {
    const calendars = await this.prisma.payrollCalendar.findMany({ where: { payrollPeriodId } });
    return resolveCalendar(calendars, legalEntityId, laborRegimeId);
  }

  /** Puertas de un proceso ya cargado (con su regular, si es corrección). */
  async gatesOf(process: {
    type: 'REGULAR' | 'CORRECTION';
    status: Parameters<typeof evaluateGates>[0]['status'];
    activeRunId: string | null;
    paymentLockedAt: Date | null;
    payrollPeriodId: string;
    legalEntityId: string;
    laborRegimeId: string;
    regularProcess?: { status: Parameters<typeof evaluateGates>[0]['status'] } | null;
  }, today = this.today()) {
    const calendar = await this.calendarFor(process.payrollPeriodId, process.legalEntityId, process.laborRegimeId);
    return { calendar, gates: evaluateGates(process, calendar, today, process.regularProcess ?? undefined), today };
  }

  findRegular(legalEntityId: string, payrollPeriodId: string, laborRegimeId: string) {
    return this.prisma.payrollProcess.findFirst({ where: { legalEntityId, payrollPeriodId, laborRegimeId, type: 'REGULAR' } });
  }

  /** Lanza 400 con los motivos si la puerta está cerrada. */
  assertGate(gates: ProcessGates, gate: GateName, label: string) {
    if (!gates[gate].allowed) throw new BadRequestException(`${label} no habilitado: ${gates[gate].reasons.join('; ')}`);
  }

  /**
   * Integración de novedades (imputaciones, solicitudes) para el contrato y período:
   * exige el proceso regular de su empleador y régimen con la puerta de integración abierta.
   */
  async assertIntegration(contract: { legalEntityId: string; laborRegimeId: string }, payrollPeriodId: string) {
    const process = await this.findRegular(contract.legalEntityId, payrollPeriodId, contract.laborRegimeId);
    if (!process) {
      throw new BadRequestException('Integración no habilitada: no existe proceso de nómina regular para el empleador, período y régimen del contrato');
    }
    const { gates } = await this.gatesOf(process);
    this.assertGate(gates, 'integration', 'Integración de novedades');
    return process;
  }
}
