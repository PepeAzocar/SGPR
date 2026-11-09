import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { EmployeeBankAccount, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { closingDayFor } from '../integration/closing-day.js';
import { lockAggregate } from '../payroll-data/payroll-data-loader.service.js';
import { withoutSameDayReplaced } from '../payroll-data/payroll-data-sources.service.js';
import { dayOfDate } from '../common/utils/date-only.js';
import { CreateEmployeeBankAccountDto } from './dto/create-employee-bank-account.dto.js';
import { UpdateEmployeeBankAccountDto } from './dto/update-employee-bank-account.dto.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';
import { protectAccount, revealRow } from '../common/security/bank-crypto.js';

const include = { bank: true, accountType: true, paymentMethod: true, employeeEvent: true };
type Tx = Prisma.TransactionClient;

/** Datos bancarios propiamente tales (los que un pago ya autorizado copia en su instrucción). */
const BANK_FIELDS = ['bankId', 'accountTypeId', 'paymentMethodId', 'accountNumber', 'accountHolderName', 'accountHolderRut', 'currencyCode'] as const;
const EDITABLE = [...BANK_FIELDS, 'effectiveFrom', 'effectiveTo', 'isPrimary', 'notes'] as const;
type Editable = (typeof EDITABLE)[number];

const mask = (n: string) => `••••${n.slice(-4)}`;
const range = (a: { effectiveFrom: Date; effectiveTo: Date | null }) => `[${dayOfDate(a.effectiveFrom)} a ${a.effectiveTo ? dayOfDate(a.effectiveTo) : 'vigente'}]`;

/** Valores para la bitácora: fechas como día y número de cuenta enmascarado. */
function snapshot(a: Partial<Record<Editable, unknown>> & { status?: string }, fields: readonly string[] = [...EDITABLE, 'status']) {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = (a as Record<string, unknown>)[f];
    if (v === undefined) continue;
    out[f] = v instanceof Date ? dayOfDate(v) : f === 'accountNumber' && typeof v === 'string' ? mask(v) : v;
  }
  return out;
}

const same = (a: unknown, b: unknown) => (a instanceof Date || b instanceof Date ? (a as Date | null)?.getTime?.() === (b as Date | null)?.getTime?.() : a === b);

@Injectable()
export class EmployeeBankAccountsService {
  constructor(
    private prisma: PrismaService,
    private outbox: IntegrationOutboxService,
  ) {}

  /** Evento de integración (B5) en la misma transacción que el cambio. */
  private emit(tx: Tx, row: { id: string; employeeId: string; effectiveFrom: Date; effectiveTo: Date | null; updatedAt?: Date }, operation: 'CREATE' | 'UPDATE' | 'DELETE', from?: Date) {
    return this.outbox.record(tx, {
      aggregateId: row.employeeId, sourceType: 'BANK_ACCOUNT', sourceTable: 'EmployeeBankAccount', sourceId: row.id, operation,
      effectiveFrom: from && from < row.effectiveFrom ? from : row.effectiveFrom, effectiveTo: row.effectiveTo, version: row.updatedAt ?? null,
    });
  }

  private audit(tx: Tx, account: { id: string; employeeId: string }, changeType: 'ACCOUNT_CHANGE' | 'CLOSED_BY_NEW_ACCOUNT' | 'CORRECTION', newValues: Record<string, unknown>, previousValues: Record<string, unknown> | null, user: string | null, reason: string | null) {
    return tx.employeeBankAccountChange.create({
      data: {
        bankAccountId: account.id, employeeId: account.employeeId, changeType, reason,
        previousValues: (previousValues ?? undefined) as Prisma.InputJsonValue | undefined, newValues: newValues as Prisma.InputJsonValue, changedBy: user,
      },
    });
  }

  /**
   * Una sola cuenta principal vigente por día: el registro propuesto no puede traslaparse
   * con otra cuenta principal del colaborador (vigentes o historia). Los registros
   * reemplazados al registrarse (vigencia [D a D] cerrada por otro posterior desde D) no
   * cuentan, igual que en la integración.
   */
  private async assertNoPrimaryOverlap(tx: Tx, employeeId: string, c: { id: string; isPrimary: boolean; status: string; effectiveFrom: Date; effectiveTo: Date | null; createdAt: Date }) {
    if (!c.isPrimary || !['ACTIVE', 'FINISHED'].includes(c.status)) return;
    const others = await tx.employeeBankAccount.findMany({ where: { employeeId, isPrimary: true, status: { in: ['ACTIVE', 'FINISHED'] }, id: { not: c.id } } });
    const kept = withoutSameDayReplaced([...others, c]);
    if (!kept.some((r) => r.id === c.id)) return;
    const to = (d: Date | null) => (d ? d.getTime() : Number.POSITIVE_INFINITY);
    const clash = kept.filter((o) => o.id !== c.id && o.effectiveFrom.getTime() <= to(c.effectiveTo) && c.effectiveFrom.getTime() <= to(o.effectiveTo));
    if (clash.length) {
      const o = clash[0] as EmployeeBankAccount;
      throw new ConflictException(`La vigencia ${range(c)} se traslapa con la cuenta principal ${mask(o.accountNumber)} ${range(o)}: no puede haber dos cuentas principales vigentes el mismo día`);
    }
  }

  async create(dto: CreateEmployeeBankAccountDto, user: string | null = null) {
    const isPrimary = dto.isPrimary ?? true;
    if (dto.effectiveTo && dto.effectiveTo < dto.effectiveFrom) throw new BadRequestException('La fecha «Hasta» no puede ser anterior a «Desde»');
    try {
      return await this.prisma.$transaction(async (tx) => {
        await lockAggregate(tx, 'EMPLOYEE', dto.employeeId);
        // Cambio real de cuenta: no se sobrescribe la anterior, se cierra el día previo al
        // inicio de la nueva. Si la nueva no rige después de la vigente, no es un cambio de
        // cuenta sino una corrección: se hace con «Editar».
        const closed: Array<{ p: EmployeeBankAccount; to: Date }> = [];
        if (isPrimary) {
          const previous = await tx.employeeBankAccount.findMany({ where: { employeeId: dto.employeeId, isPrimary: true, status: 'ACTIVE', effectiveTo: null } });
          for (const p of previous) {
            if (dto.effectiveFrom <= p.effectiveFrom) {
              throw new ConflictException(`La nueva cuenta principal debe regir después del ${dayOfDate(p.effectiveFrom)} (inicio de la cuenta vigente ${mask(p.accountNumber)}). Si la fecha o los datos de la cuenta vigente son incorrectos, corríjalos con «Editar».`);
            }
            const to = closingDayFor(p.effectiveFrom, dto.effectiveFrom);
            await tx.employeeBankAccount.update({ where: { id: p.id }, data: { status: 'FINISHED', effectiveTo: to } });
            await this.audit(tx, p, 'CLOSED_BY_NEW_ACCOUNT', { status: 'FINISHED', effectiveTo: dayOfDate(to) }, { status: p.status, effectiveTo: null }, user, 'Cierre por registro de una nueva cuenta principal');
            await this.emit(tx, { ...p, effectiveTo: to }, 'UPDATE');
            closed.push({ p, to });
          }
        }
        const status = dto.effectiveTo ? 'FINISHED' : 'ACTIVE';
        await this.assertNoPrimaryOverlap(tx, dto.employeeId, { id: '__new', isPrimary, status, effectiveFrom: dto.effectiveFrom, effectiveTo: dto.effectiveTo ?? null, createdAt: new Date() });
        // DP-02: con GPR_BANK_ENCRYPTION=on el número se guarda cifrado; aquí se trabaja con el número completo.
        const created = revealRow(await tx.employeeBankAccount.create({ data: { ...dto, ...protectAccount(dto.accountNumber), effectiveTo: dto.effectiveTo ?? null, status, isPrimary }, include }));
        await this.audit(tx, created, 'ACCOUNT_CHANGE', snapshot(created), null, user, dto.notes ?? null);
        await this.emit(tx, created, 'CREATE');
        return created;
      });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  async findAll(employeeId?: string) {
    const rows = await this.prisma.employeeBankAccount.findMany({
      where: employeeId ? { employeeId } : undefined,
      include,
      orderBy: { effectiveFrom: 'desc' },
    });
    return rows.map(revealRow);
  }

  /** Bitácora del registro bancario de un colaborador (más reciente primero). */
  changes(employeeId: string) {
    return this.prisma.employeeBankAccountChange.findMany({ where: { employeeId }, orderBy: { changedAt: 'desc' } });
  }

  async findOne(id: string) {
    const account = await this.prisma.employeeBankAccount.findUnique({ where: { id }, include });
    if (!account) throw new NotFoundException('Cuenta bancaria no encontrada');
    return revealRow(account);
  }

  /**
   * «Editar»: corrección administrativa con motivo, validada antes de guardar y registrada
   * en la bitácora con los valores anteriores y nuevos. Una cuenta ya usada en pagos
   * autorizados, enviados o pagados conserva sus datos bancarios (el cambio es una cuenta
   * nueva) y su vigencia sigue cubriendo los días en que se autorizaron esos pagos.
   */
  async update(id: string, dto: UpdateEmployeeBankAccountDto, user: string | null = null) {
    const { reason, ...fields } = dto;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const pre = await tx.employeeBankAccount.findUnique({ where: { id }, select: { employeeId: true } });
        if (!pre) throw new NotFoundException('Cuenta bancaria no encontrada');
        await lockAggregate(tx, 'EMPLOYEE', pre.employeeId);
        const current = revealRow((await tx.employeeBankAccount.findUnique({ where: { id } }))!);
        const next = { ...current };
        const changed: Editable[] = [];
        for (const f of EDITABLE) {
          const v = (fields as Record<string, unknown>)[f];
          if (v === undefined) continue;
          if (!same(v, current[f])) { (next as Record<string, unknown>)[f] = v; changed.push(f); }
        }
        if (!changed.length) throw new BadRequestException('No hay cambios que guardar');
        if (next.effectiveTo && next.effectiveTo < next.effectiveFrom) throw new BadRequestException('La fecha «Hasta» no puede ser anterior a «Desde»');
        if (current.status !== 'PENDING') next.status = next.effectiveTo ? 'FINISHED' : 'ACTIVE';

        const used = await tx.paymentInstruction.findMany({ where: { bankAccountId: id, status: { not: 'REJECTED' } }, select: { createdAt: true } });
        if (used.length) {
          const bankChanged = changed.filter((f) => (BANK_FIELDS as readonly string[]).includes(f));
          if (bankChanged.length || (changed.includes('isPrimary') && !next.isPrimary)) {
            throw new ConflictException(`La cuenta se usó en ${used.length} pago(s) autorizado(s) o pagado(s): sus datos bancarios no se corrigen. Si la cuenta cambió, registre la nueva cuenta.`);
          }
          const days = used.map((u) => dayOfDate(u.createdAt)).sort();
          const first = days[0], last = days[days.length - 1];
          if (dayOfDate(next.effectiveFrom) > first || (next.effectiveTo && dayOfDate(next.effectiveTo) < last)) {
            throw new ConflictException(`La vigencia debe seguir cubriendo los días en que se autorizaron pagos con esta cuenta (${first} a ${last})`);
          }
        }
        await this.assertNoPrimaryOverlap(tx, current.employeeId, next);

        const data = { ...Object.fromEntries(changed.map((f) => [f, next[f]])), ...(changed.includes('accountNumber') ? protectAccount(next.accountNumber) : {}), status: next.status };
        const updated = revealRow(await tx.employeeBankAccount.update({ where: { id }, data, include }));
        const touched = [...changed, ...(next.status !== current.status ? ['status'] : [])];
        await this.audit(tx, current, 'CORRECTION', snapshot(updated, touched), snapshot(current, touched), user, reason);
        // El evento abarca la vigencia anterior y la nueva (lo que deja de regir también se reintegra).
        const widestTo = current.effectiveTo && updated.effectiveTo ? (current.effectiveTo > updated.effectiveTo ? current.effectiveTo : updated.effectiveTo) : null;
        await this.emit(tx, { ...updated, effectiveTo: widestTo }, 'UPDATE', current.effectiveFrom);
        return updated;
      });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  /** Solo un registro sin historia (sin bitácora, pagos ni integración a Nómina) se elimina. */
  async remove(id: string) {
    const current = await this.findOne(id);
    const [changes, payments, integrated] = await Promise.all([
      this.prisma.employeeBankAccountChange.count({ where: { bankAccountId: id } }),
      this.prisma.paymentInstruction.count({ where: { bankAccountId: id } }),
      this.prisma.payrollDataRecord.count({ where: { refId: id } }),
    ]);
    if (changes || payments || integrated) {
      throw new ConflictException('La cuenta tiene historia (bitácora, pagos o antecedentes de Nómina) y no se elimina: corrija su vigencia con «Editar»');
    }
    return this.prisma.$transaction(async (tx) => {
      await this.emit(tx, current, 'DELETE');
      return revealRow(await tx.employeeBankAccount.delete({ where: { id } }));
    });
  }
}
