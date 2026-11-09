import { ForbiddenException } from '@nestjs/common';
import { revealNullable } from '../common/security/bank-crypto.js';
import { IdentityService } from '../common/identity/identity.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { DataClassReader } from '../payroll-data/data-class-reader.service.js';
import { todayDay } from '../contracts/agreement-validity.js';
import { assertNoBlockedResults } from './blocks.js';

export interface ReconcileLine {
  instructionId: string;
  status: 'PAID' | 'REJECTED';
  paidAmount?: string | number;
  bankReference?: string;
}

/**
 * Pagos de nómina (B7). La autorización bloquea el proceso (paymentLockedAt): desde
 * ahí sus liquidaciones no cambian (PostgreSQL, B3). Cada liquidación vigente con
 * líquido positivo genera UNA instrucción por exactamente su líquido autorizado
 * (verificado en la base); la cuenta es la de pago vigente en las Clases de Datos
 * (BAN.CUENTA_PAGO). Sin cuenta —p. ej. incidencia bancaria abierta— el colaborador
 * queda excluido e informado, nunca se elige una cuenta arbitraria.
 */
@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: EmployerScopeService,
    private readonly identity: IdentityService,
    private readonly reader: DataClassReader,
  ) {}

  /** SEG-CRIT: quien cerró la nómina (cualquiera de sus cuentas, por RUN) no autoriza ni reemite su pago. */
  private async assertNotCloser(process: { id?: string; closedBy: string | null }, user: string) {
    // El registro puede traer anotaciones (p. ej. «correo (ejecutado por …)»): se extraen los correos y se
    // contrastan también con la bitácora del cierre (PayrollProcessEvent → CLOSED).
    const events = process.id ? await this.prisma.payrollProcessEvent.findMany({ where: { processId: process.id, toStatus: 'CLOSED' }, select: { createdBy: true } }) : [];
    const texts = [process.closedBy, ...events.map((e) => e.createdBy)].filter((t): t is string => !!t);
    const emails = [...new Set(texts.flatMap((t) => t.match(/[^\s()<>,;]+@[^\s()<>,;]+/g) ?? []))];
    for (const email of emails) {
      if (await this.identity.same({ email: user }, { email })) throw new ForbiddenException('Segregación de funciones: quien cerró la nómina no puede autorizar su pago; debe hacerlo otra persona');
    }
  }

  async authorize(processId: string, user: string) {
    const process = await this.prisma.payrollProcess.findUnique({ where: { id: processId } });
    if (!process) throw new NotFoundException('Proceso de nómina no encontrado');
    await this.assertNotCloser(process, user);
    const allowed = process.type === 'REGULAR' ? ['CALCULATED', 'CLOSED'] : ['APPROVED', 'CLOSED'];
    if (!allowed.includes(process.status)) {
      throw new ConflictException(process.type === 'REGULAR' ? 'Solo se autorizan pagos de una nómina regular calculada o cerrada' : 'Solo se autorizan pagos de una corrección aprobada o cerrada');
    }
    if (process.paymentLockedAt) throw new ConflictException('El proceso ya tiene pagos autorizados');
    if (process.activeRunId) throw new ConflictException('Hay una ejecución de cálculo en curso para el proceso');
    await assertNoBlockedResults(this.prisma, processId, 'Autorización de pagos');

    const results = await this.prisma.payrollResult.findMany({
      where: { processId, isCurrent: true, status: { in: ['CALCULATED', 'FINAL'] }, netAmount: { gt: 0 }, paymentInstructions: { none: {} } },
      orderBy: { employeeId: 'asc' },
    });
    if (!results.length) throw new BadRequestException('No hay liquidaciones con líquido positivo por pagar en el proceso');
    const day = todayDay();
    const payable: Array<{ result: (typeof results)[number]; account: NonNullable<Awaited<ReturnType<PaymentsService['account']>>> }> = [];
    const excluded: Array<{ employeeId: string; payrollResultId: string; amount: string; reason: string }> = [];
    for (const r of results) {
      const account = await this.account(r.employeeId, day);
      if (!account) {
        const issue = await this.prisma.integrationException.findFirst({ where: { employeeId: r.employeeId, itemCode: 'BAN.CUENTA_PAGO', status: 'OPEN' } });
        excluded.push({ employeeId: r.employeeId, payrollResultId: r.id, amount: r.netAmount.toString(), reason: issue ? `Incidencia bancaria abierta: ${issue.message}` : 'Sin cuenta de pago vigente en las Clases de Datos' });
        continue;
      }
      payable.push({ result: r, account });
    }
    if (!payable.length) throw new BadRequestException(`Ninguna liquidación tiene cuenta de pago vigente: ${excluded.map((e) => e.reason).join('; ')}`);

    const total = payable.reduce((s, p) => s.plus(p.result.netAmount), new Prisma.Decimal(0));
    const batch = await this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<Array<{ status: string; activeRunId: string | null; paymentLockedAt: Date | null }>>`
        SELECT "status"::text AS "status", "activeRunId", "paymentLockedAt" FROM "PayrollProcess" WHERE "id" = ${processId} FOR UPDATE`;
      if (locked.status !== process.status || locked.activeRunId || locked.paymentLockedAt) throw new ConflictException('El proceso cambió de estado; vuelva a intentarlo');
      await tx.payrollProcess.update({ where: { id: processId }, data: { paymentLockedAt: new Date(), paymentLockedBy: user } });
      const last = await tx.paymentBatch.findFirst({ where: { processId }, orderBy: { batchNumber: 'desc' }, select: { batchNumber: true } });
      const b = await tx.paymentBatch.create({
        data: { processId, batchNumber: (last?.batchNumber ?? 0) + 1, totalAmount: total, instructionCount: payable.length, authorizedBy: user, excluded: excluded.length ? excluded : undefined },
      });
      await tx.paymentInstruction.createMany({
        data: payable.map(({ result, account }) => ({
          batchId: b.id, payrollResultId: result.id, employeeId: result.employeeId, amount: result.netAmount,
          bankAccountId: account.id, bankId: account.bankId, bankCode: account.bank.code, accountTypeName: account.accountType.name,
          accountNumber: account.accountNumber, holderName: account.accountHolderName, holderRut: account.accountHolderRut,
        })),
      });
      return b;
    });
    return { ...batch, excluded };
  }

  /** Cuenta de pago vigente según las Clases de Datos (BAN.CUENTA_PAGO) y su detalle. */
  private async account(employeeId: string, day: string) {
    const reading = await this.reader.value('BAN.CUENTA_PAGO', { employeeId }, day);
    if (!reading || reading.value.kind !== 'ref') return null;
    // DP-02: número completo para validar y copiar en la instrucción (descifra si está cifrado).
    return revealNullable(await this.prisma.employeeBankAccount.findUnique({ where: { id: reading.value.value }, include: { bank: true, accountType: true } }));
  }

  async list(processId: string) {
    return this.prisma.paymentBatch.findMany({ where: { processId }, include: { instructions: { orderBy: { employeeId: 'asc' } } }, orderBy: { batchNumber: 'asc' } });
  }

  private async batch(batchId: string) {
    const b = await this.prisma.paymentBatch.findUnique({ where: { id: batchId }, include: { instructions: { orderBy: { id: 'asc' } } } });
    if (!b) throw new NotFoundException('Lote de pago no encontrado');
    return b;
  }

  /** Contenido determinista del archivo bancario (formato genérico separado por ';'). */
  private render(b: Awaited<ReturnType<PaymentsService['batch']>>) {
    const rows = b.instructions.map((i, n) => [n + 1, i.holderRut, i.holderName, i.bankCode, i.accountTypeName, i.accountNumber, i.amount.toFixed(0), i.id].join(';'));
    const total = b.instructions.reduce((s, i) => s.plus(i.amount), new Prisma.Decimal(0));
    const header = ['H', b.processId, b.batchNumber, b.instructions.length, total.toFixed(0)].join(';');
    return { content: [header, ...rows, ['T', b.instructions.length, total.toFixed(0)].join(';')].join('\n') + '\n', total };
  }

  /** Genera (o reproduce idéntico) el archivo bancario del lote; el lote pasa a ENVIADO. */
  async file(batchId: string, user: string) {
    const b = await this.batch(batchId);
    const { content, total } = this.render(b);
    if (!total.equals(b.totalAmount)) throw new ConflictException('El total del archivo no coincide con el total autorizado');
    const hash = createHash('sha256').update(content).digest('hex');
    if (b.fileHash && b.fileHash !== hash) throw new ConflictException('El archivo regenerado no coincide con el emitido');
    const fileName = `pago_${b.processId}_lote${b.batchNumber}.csv`;
    if (!b.fileHash) {
      await this.prisma.$transaction(async (tx) => {
        await tx.paymentBatch.update({ where: { id: batchId }, data: { status: 'SENT', fileName, fileHash: hash, fileGeneratedAt: new Date(), fileGeneratedBy: user } });
        await tx.paymentInstruction.updateMany({ where: { batchId, status: 'AUTHORIZED' }, data: { status: 'SENT' } });
      });
    }
    return { batchId, fileName, hash, total: total.toFixed(0), count: b.instructions.length, content };
  }

  /** Conciliación con la respuesta del banco: pagado, rechazado o discrepancia de monto. */
  async reconcile(batchId: string, lines: ReconcileLine[]) {
    const b = await this.batch(batchId);
    if (b.status === 'AUTHORIZED') throw new ConflictException('El lote aún no se ha enviado al banco');
    const byId = new Map(b.instructions.map((i) => [i.id, i]));
    const outcome: Array<{ instructionId: string; status: string; detail?: string }> = [];
    await this.prisma.$transaction(async (tx) => {
      for (const l of lines) {
        const i = byId.get(l.instructionId);
        if (!i) { outcome.push({ instructionId: l.instructionId, status: 'NOT_IN_BATCH' }); continue; }
        if (i.status !== 'SENT') { outcome.push({ instructionId: i.id, status: i.status, detail: 'Ya conciliada' }); continue; }
        const paid = l.paidAmount === undefined ? null : new Prisma.Decimal(l.paidAmount);
        const status = l.status === 'REJECTED' ? 'REJECTED' : paid && paid.equals(i.amount) ? 'PAID' : 'DISCREPANCY';
        await tx.paymentInstruction.update({ where: { id: i.id }, data: { status, confirmedAmount: paid, bankReference: l.bankReference ?? null, confirmedAt: new Date() } });
        outcome.push({ instructionId: i.id, status, ...(status === 'DISCREPANCY' ? { detail: `Autorizado ${i.amount.toFixed(0)}, informado ${paid?.toFixed(0) ?? 'sin monto'}` } : {}) });
      }
      const pending = await tx.paymentInstruction.count({ where: { batchId, status: { in: ['AUTHORIZED', 'SENT'] } } });
      if (!pending) await tx.paymentBatch.update({ where: { id: batchId }, data: { status: 'RECONCILED', reconciledAt: new Date() } });
    });
    const after = await this.batch(batchId);
    return { batchId, status: after.status, lines: outcome };
  }

  /**
   * C4: reemisión controlada de instrucciones RECHAZADAS de un lote. Cada rechazo se
   * reemite una sola vez, en un lote nuevo del mismo proceso, por el mismo líquido
   * autorizado y a la cuenta de pago vigente HOY en las Clases de Datos (p. ej. la
   * cuenta corregida tras el rechazo). PostgreSQL impide dos instrucciones vigentes por
   * liquidación: nunca se duplica un pago.
   */
  async reissue(batchId: string, user: string, instructionIds?: string[]) {
    const b = await this.batch(batchId);
    const owner = await this.prisma.payrollProcess.findUnique({ where: { id: b.processId }, select: { id: true, closedBy: true } });
    if (owner) await this.assertNotCloser(owner, user);
    const rejected = await this.prisma.paymentInstruction.findMany({
      where: { batchId, status: 'REJECTED', reissuedBy: null, ...(instructionIds?.length ? { id: { in: instructionIds } } : {}) },
      include: { payrollResult: { select: { id: true, isCurrent: true, isBlocked: true, netAmount: true } } },
    });
    if (!rejected.length) throw new BadRequestException('No hay instrucciones rechazadas pendientes de reemisión en el lote');
    const day = todayDay();
    const plan: Array<{ prev: (typeof rejected)[number]; account: NonNullable<Awaited<ReturnType<PaymentsService['account']>>> }> = [];
    const skipped: Array<{ instructionId: string; reason: string }> = [];
    for (const prev of rejected) {
      if (!prev.payrollResult.isCurrent || prev.payrollResult.isBlocked) { skipped.push({ instructionId: prev.id, reason: 'La liquidación ya no está vigente o está bloqueada' }); continue; }
      const account = await this.account(prev.employeeId, day);
      if (!account) { skipped.push({ instructionId: prev.id, reason: 'Sin cuenta de pago vigente en las Clases de Datos' }); continue; }
      plan.push({ prev, account });
    }
    if (!plan.length) throw new BadRequestException(`Ninguna instrucción puede reemitirse: ${skipped.map((x) => x.reason).join('; ')}`);
    const total = plan.reduce((s, p) => s.plus(p.prev.amount), new Prisma.Decimal(0));
    const created = await this.prisma.$transaction(async (tx) => {
      const last = await tx.paymentBatch.findFirst({ where: { processId: b.processId }, orderBy: { batchNumber: 'desc' }, select: { batchNumber: true } });
      const nb = await tx.paymentBatch.create({
        data: { processId: b.processId, batchNumber: (last?.batchNumber ?? 0) + 1, totalAmount: total, instructionCount: plan.length, authorizedBy: user, excluded: skipped.length ? skipped : undefined },
      });
      await tx.paymentInstruction.createMany({
        data: plan.map(({ prev, account }) => ({
          batchId: nb.id, payrollResultId: prev.payrollResultId, employeeId: prev.employeeId, amount: prev.amount, reissueOfId: prev.id,
          bankAccountId: account.id, bankId: account.bankId, bankCode: account.bank.code, accountTypeName: account.accountType.name,
          accountNumber: account.accountNumber, holderName: account.accountHolderName, holderRut: account.accountHolderRut,
        })),
      });
      return nb;
    });
    return { ...created, reissued: plan.map((p) => p.prev.id), skipped };
  }

  async receivables(employeeId?: string) {
    const allowed = await this.scope.current();
    return this.prisma.payrollReceivable.findMany({ where: { ...(employeeId ? { employeeId } : {}), ...(allowed ? { correctionProcess: { legalEntityId: { in: allowed } } } : {}) }, orderBy: { createdAt: 'desc' } });
  }
}
