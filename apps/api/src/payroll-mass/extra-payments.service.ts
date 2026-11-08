import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { IdentityService } from '../common/identity/identity.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { hasEffectivePermission } from '../common/security/approval-permissions.js';
import { recordMaintainerAudit } from '../common/maintainer-audit/maintainer-audit.js';
import { TwoLevelApprovalService, type TwoLevelSubject } from '../common/two-level/two-level.service.js';
import { PayrollGateService } from '../payroll-calendar/payroll-gate.service.js';
import { IN_FLIGHT, PAID, type TransferStatus } from '../bank-payments/bank-rules.js';
import { ledger, sum, treatmentErrors } from './mass-rules.js';

const P = { request: 'payroll.extra.request', review: 'payroll.extra.review', approve: 'payroll.extra.approve', impute: 'payroll.extra.impute' };
const ENTITY = 'ExtraPayment';
type Num = string | number | Prisma.Decimal;
const D = (v: Num) => new Prisma.Decimal(v);
type Extra = Prisma.ExtraPaymentGetPayload<{ include: { beneficiaries: true } }>;
export interface ExtraDto { legalEntityId: string; conceptId: string; advanceConceptId?: string; accrualDate: string; imputationPeriodId: string; description: string; legalBasis: string; beneficiaries: Array<{ employeeId: string; accruedAmount: string; advanceAmount: string }> }
const ref = (u: AuthenticatedUser) => ({ userId: u.userId, email: u.email, employeeId: u.employeeId });

/**
 * Pagos fuera del ciclo (aguinaldos, bonos, anticipos). Se pagan por lote bancario sin tocar períodos cerrados y se
 * reflejan una sola vez en la nómina de imputación: haber devengado y descuento por lo efectivamente anticipado.
 */
@Injectable()
export class ExtraPaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly identity: IdentityService,
    private readonly scope: EmployerScopeService,
    private readonly approvals: TwoLevelApprovalService,
    private readonly gate: PayrollGateService,
  ) {}

  private require(u: AuthenticatedUser, code: string) { if (!hasEffectivePermission(u, code)) throw new ForbiddenException(`Requiere el permiso ${code}`); }

  async create(dto: ExtraDto, u: AuthenticatedUser) {
    this.require(u, P.request);
    await this.scope.assert([dto.legalEntityId]);
    if (!dto.beneficiaries?.length) throw new BadRequestException('Indique los beneficiarios');
    if ((dto.legalBasis ?? '').trim().length < 5) throw new BadRequestException('Indique la base legal o contractual');
    const needsAdvance = dto.beneficiaries.some((b) => D(b.advanceAmount).greaterThan(0));
    const [concept, advance, period] = await Promise.all([this.prisma.payrollConcept.findUnique({ where: { id: dto.conceptId } }), dto.advanceConceptId ? this.prisma.payrollConcept.findUnique({ where: { id: dto.advanceConceptId } }) : null, this.prisma.payrollPeriod.findUnique({ where: { id: dto.imputationPeriodId } })]);
    // La pareja haber/descuento nunca se asume: ambos conceptos deben tener su tratamiento validado.
    const errs = [...treatmentErrors(concept, 'EARNING', 'Haber'), ...(needsAdvance ? treatmentErrors(advance, 'DEDUCTION', 'Descuento de anticipo') : [])];
    if (!period) errs.push('Período de imputación no encontrado');
    if (errs.length) throw new BadRequestException(errs.join('; '));
    await this.identity.assertNotOwnEmployees(ref(u), dto.beneficiaries.map((b) => b.employeeId), 'no puede solicitar un pago del que usted es beneficiario');
    const day = new Date(`${dto.accrualDate}T00:00:00.000Z`);
    const lines: Array<{ id: string; employeeId: string; contractId: string; accruedAmount: Prisma.Decimal; advanceAmount: Prisma.Decimal }> = [];
    for (const b of dto.beneficiaries) {
      const accrued = D(b.accruedAmount), adv = D(b.advanceAmount);
      if (accrued.lessThanOrEqualTo(0) || adv.lessThan(0) || adv.greaterThan(accrued)) throw new BadRequestException('El anticipo debe estar entre cero y el monto devengado');
      const contract = await this.prisma.contract.findFirst({ where: { employeeId: b.employeeId, legalEntityId: dto.legalEntityId, startDate: { lte: day }, OR: [{ endDate: null }, { endDate: { gte: day } }] }, orderBy: { startDate: 'asc' }, select: { id: true } });
      if (!contract) throw new BadRequestException(`El colaborador ${b.employeeId} no tiene contrato vigente en la fecha de devengo`);
      lines.push({ id: randomUUID(), employeeId: b.employeeId, contractId: contract.id, accruedAmount: accrued, advanceAmount: adv });
    }
    const paymentId = randomUUID();
    await this.prisma.$transaction(async (tx) => {
      await tx.extraPayment.create({ data: { id: paymentId, legalEntityId: dto.legalEntityId, conceptId: dto.conceptId, advanceConceptId: dto.advanceConceptId ?? null, accrualDate: day, imputationPeriodId: dto.imputationPeriodId, description: dto.description.trim(), legalBasis: dto.legalBasis.trim(), createdBy: u.email, createdByUserId: u.userId } });
      await tx.extraPaymentBeneficiary.createMany({ data: lines.map((l) => ({ ...l, paymentId })) });
      await recordMaintainerAudit(tx, { entity: ENTITY, entityId: paymentId, action: 'CREAR', after: { beneficiarios: lines.length, devengado: sum(lines.map((l) => l.accruedAmount)).toString() }, performedBy: u.email });
    });
    return this.state(paymentId, u);
  }

  private async load(id: string): Promise<Extra> {
    const p = await this.prisma.extraPayment.findUnique({ where: { id }, include: { beneficiaries: true } });
    if (!p) throw new NotFoundException('Pago extraordinario no encontrado');
    await this.scope.assert([p.legalEntityId]);
    return p;
  }

  async list() {
    const rows = await this.prisma.extraPayment.findMany({ where: await this.scope.where('legalEntityId'), orderBy: { number: 'desc' }, take: 200, include: { beneficiaries: { select: { accruedAmount: true, advanceAmount: true } } } });
    return rows.map(({ beneficiaries, ...r }) => ({ ...r, count: beneficiaries.length, accrued: sum(beneficiaries.map((b) => b.accruedAmount)).toString(), advance: sum(beneficiaries.map((b) => b.advanceAmount)).toString() }));
  }

  private subject(p: Extra, level: 1 | 2): TwoLevelSubject {
    return { type: 'PAGO_EXTRA', id: p.id, cycle: p.cycle, level, permission: level === 1 ? P.review : P.approve, requesters: [{ userId: p.createdByUserId, email: p.createdBy }], employeeIds: p.beneficiaries.map((b) => b.employeeId) };
  }

  private async transfers(p: Extra) {
    return this.prisma.bankTransfer.findMany({ where: { sourceKey: { in: p.beneficiaries.map((b) => `EXTRA:${b.id}`) } } });
  }

  async state(id: string, u: AuthenticatedUser) {
    const p = await this.load(id);
    const [transfers, approvals, employees, concepts, audit, results] = await Promise.all([
      this.transfers(p), this.approvals.history('PAGO_EXTRA', id),
      this.prisma.employee.findMany({ where: { id: { in: p.beneficiaries.map((b) => b.employeeId) } }, select: { id: true, rut: true, firstName: true, lastName: true } }),
      this.prisma.payrollConcept.findMany({ where: { id: { in: [p.conceptId, ...(p.advanceConceptId ? [p.advanceConceptId] : [])] } }, select: { id: true, code: true, name: true } }),
      this.prisma.maintainerAudit.findMany({ where: { entity: ENTITY, entityId: id }, orderBy: { performedAt: 'asc' } }),
      this.prisma.payrollResult.findMany({ where: { payrollPeriodId: p.imputationPeriodId, employeeId: { in: p.beneficiaries.map((b) => b.employeeId) }, isCurrent: true, process: { type: 'REGULAR' }, details: { some: { sourceRecordId: { in: p.beneficiaries.flatMap((b) => b.earningInputId ?? []) } } } }, select: { employeeId: true, netAmount: true } }),
    ]);
    const level = p.status === 'PENDIENTE_N1' ? 1 : p.status === 'PENDIENTE_N2' ? 2 : null;
    const decideReasons = level ? await this.approvals.reasons(this.subject(p, level), u) : ['No está pendiente de aprobación'];
    return {
      ...p, concepts, approvals, audit,
      beneficiaries: p.beneficiaries.map((b) => {
        const e = employees.find((x) => x.id === b.employeeId), mine = transfers.filter((t) => t.sourceKey === `EXTRA:${b.id}`);
        return { id: b.id, employeeId: b.employeeId, rut: e?.rut ?? null, name: e ? `${e.firstName} ${e.lastName}`.trim() : b.employeeId, imputed: !!b.earningInputId, transferStatus: mine.at(-1)?.status ?? null,
          ...ledger({ accrued: b.accruedAmount, advanced: sum(mine.filter((t) => PAID.includes(t.status as TransferStatus)).map((t) => t.amount)), inProcess: sum(mine.filter((t) => IN_FLIGHT.includes(t.status as TransferStatus)).map((t) => t.amount)), finalNet: results.find((r) => r.employeeId === b.employeeId)?.netAmount ?? null }) };
      }),
      can: { submit: p.status === 'BORRADOR' && hasEffectivePermission(u, P.request), decide: !decideReasons.length, decideReasons, impute: p.status === 'APROBADO' && hasEffectivePermission(u, P.impute), cancel: ['BORRADOR', 'PENDIENTE_N1', 'PENDIENTE_N2', 'APROBADO'].includes(p.status) && hasEffectivePermission(u, P.request) },
    };
  }

  async submit(id: string, u: AuthenticatedUser) {
    this.require(u, P.request);
    const p = await this.load(id);
    if (p.status !== 'BORRADOR') throw new ConflictException('Solo se envía un borrador');
    await this.prisma.$transaction(async (tx) => { await tx.extraPayment.update({ where: { id }, data: { status: 'PENDIENTE_N1' } }); await recordMaintainerAudit(tx, { entity: ENTITY, entityId: id, action: 'ENVIAR', performedBy: u.email }); });
    return this.state(id, u);
  }

  async decide(id: string, dto: { decision: 'APROBAR' | 'RECHAZAR'; comment?: string }, u: AuthenticatedUser) {
    const p = await this.load(id);
    if (p.status !== 'PENDIENTE_N1' && p.status !== 'PENDIENTE_N2') throw new ConflictException('No está pendiente de aprobación');
    const level = p.status === 'PENDIENTE_N1' ? 1 : 2;
    const s = this.subject(p, level);
    await this.approvals.assert(s, u, dto.decision, dto.comment);
    await this.prisma.$transaction(async (tx) => {
      await this.approvals.record(tx, s, u, dto.decision, dto.comment);
      await tx.extraPayment.update({ where: { id }, data: { status: dto.decision === 'RECHAZAR' ? 'RECHAZADO' : level === 1 ? 'PENDIENTE_N2' : 'APROBADO' } });
      await recordMaintainerAudit(tx, { entity: ENTITY, entityId: id, action: `${dto.decision}_N${level}`, reason: dto.comment ?? null, performedBy: u.email });
    });
    return this.state(id, u);
  }

  async cancel(id: string, reason: string, u: AuthenticatedUser) {
    this.require(u, P.request);
    const p = await this.load(id);
    const live = (await this.transfers(p)).filter((t) => [...IN_FLIGHT, ...PAID, 'DISCREPANCIA'].includes(t.status as TransferStatus));
    if (live.length) throw new ConflictException('Tiene transferencias en curso o pagadas: no puede anularse');
    await this.prisma.$transaction(async (tx) => { await tx.extraPayment.update({ where: { id }, data: { status: 'ANULADO' } }); await recordMaintainerAudit(tx, { entity: ENTITY, entityId: id, action: 'ANULAR', reason, performedBy: u.email }); });
    return this.state(id, u);
  }

  /** Refleja devengo y anticipo pagado en la nómina abierta del período. Una sola vez; nunca en un período cerrado. */
  async impute(id: string, u: AuthenticatedUser) {
    this.require(u, P.impute);
    const p = await this.load(id);
    if (p.status !== 'APROBADO') throw new ConflictException('Solo se imputa un pago aprobado y no imputado');
    const transfers = await this.transfers(p);
    if (transfers.some((t) => IN_FLIGHT.includes(t.status as TransferStatus) || t.status === 'DISCREPANCIA')) throw new ConflictException('Hay transferencias sin resolver: concilie antes de imputar');
    const approval = (await this.approvals.history('PAGO_EXTRA', id)).filter((a) => a.cycle === p.cycle && a.level === 2 && a.decision === 'APROBADA')[0];
    if (!approval) throw new ConflictException('Falta la aprobación de nivel 2');
    if (await this.identity.same(ref(u), { userId: approval.userId, email: approval.userEmail })) throw new ForbiddenException('Segregación de funciones: imputa una persona distinta de quien aprobó');
    await this.identity.assertNotOwnEmployees(ref(u), p.beneficiaries.map((b) => b.employeeId), 'no puede imputar un pago del que usted es beneficiario');
    const period = await this.prisma.payrollPeriod.findUniqueOrThrow({ where: { id: p.imputationPeriodId } });
    const start = new Date(Date.UTC(period.year, period.month - 1, 1));
    const paid = new Map(p.beneficiaries.map((b) => [b.id, sum(transfers.filter((t) => t.sourceKey === `EXTRA:${b.id}` && PAID.includes(t.status as TransferStatus)).map((t) => t.amount))]));
    if ([...paid.values()].some((v) => v.greaterThan(0)) && !p.advanceConceptId) throw new ConflictException('Hay anticipos pagados sin concepto de descuento');
    for (const b of p.beneficiaries) {
      const c = await this.prisma.contract.findUniqueOrThrow({ where: { id: b.contractId }, select: { legalEntityId: true, laborRegimeId: true } });
      await this.gate.assertIntegration(c, p.imputationPeriodId); // Rechaza períodos cerrados o fuera de la ventana.
    }
    const common = (b: Extra['beneficiaries'][number]) => ({ payrollPeriodId: p.imputationPeriodId, employeeId: b.employeeId, contractId: b.contractId, effectiveFrom: start, source: 'EXTRAORDINARIO', status: 'APPROVED' as const, createdBy: u.email, approvedBy: approval.userEmail, approvedAt: approval.decidedAt, externalReference: `EXTRA:${p.id}` });
    await this.prisma.$transaction(async (tx) => {
      for (const b of p.beneficiaries) {
        const earningInputId = randomUUID();
        await tx.payrollInput.create({ data: { id: earningInputId, ...common(b), conceptId: p.conceptId, amount: b.accruedAmount, notes: `Pago extraordinario N° ${p.number}: devengado` } });
        let advanceInputId: string | null = null;
        const amount = paid.get(b.id)!;
        if (amount.greaterThan(0)) { advanceInputId = randomUUID(); await tx.payrollInput.create({ data: { id: advanceInputId, ...common(b), conceptId: p.advanceConceptId!, amount, notes: `Pago extraordinario N° ${p.number}: anticipo efectivamente pagado` } }); }
        await tx.extraPaymentBeneficiary.update({ where: { id: b.id }, data: { earningInputId, advanceInputId } });
      }
      await tx.extraPayment.update({ where: { id }, data: { status: 'IMPUTADO', imputedBy: u.email, imputedAt: new Date() } });
      await recordMaintainerAudit(tx, { entity: ENTITY, entityId: id, action: 'IMPUTAR', after: { periodo: `${period.year}-${period.month}`, anticipado: sum([...paid.values()]).toString() }, performedBy: u.email });
    });
    return this.state(id, u);
  }
}
