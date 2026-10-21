import { ConflictException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service.js';

/**
 * C2: el cálculo definitivo (cierre del proceso y autorización de pagos) exige que
 * ninguna liquidación vigente esté bloqueada por antecedentes o parámetros legales
 * obligatorios faltantes. Informa los motivos para su regularización.
 */
export async function assertNoBlockedResults(prisma: PrismaService, processId: string, operation: string) {
  const blocked = await prisma.payrollResult.findMany({
    where: { processId, isCurrent: true, isBlocked: true },
    select: { employeeId: true, calculationBlocks: true },
  });
  if (!blocked.length) return;
  const reasons = [...new Set(blocked.flatMap((b) => (Array.isArray(b.calculationBlocks) ? (b.calculationBlocks as string[]) : [])))];
  throw new ConflictException(`${operation} no habilitado: ${blocked.length} liquidación(es) bloqueada(s) para el definitivo. Motivos: ${reasons.join(' | ')}`);
}
