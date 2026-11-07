import { IdentityService } from '../../common/identity/identity.service.js';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { DocumentManagementService } from '../../document-management/document-management.service.js';
import { annualityStartFor, capCheck, dailyMinutesFor, expiryFor, restMinutesFor } from '../engine/compensatory-engine.js';
import { type Day, dayOf, round2 } from '../engine/days.js';
import { todayDay, VacationService } from './vacation.service.js';
import { PortalAuditService } from './portal-audit.service.js';
import { PortalNotificationsService } from './notifications.service.js';
import type { Actor } from './absence-requests.service.js';

const OPEN_END = '9000-01-01';

/**
 * Descansos compensatorios por horas extraordinarias (art. 32 CT, Ley 21.561): pacto escrito, conversión
 * legal de horas a descanso, tope por anualidad contractual, plazo de uso y prevención de doble pago.
 * Reutiliza las solicitudes de horas extraordinarias ya existentes (WorkRequest, aprobadas por RR.HH.).
 */
@Injectable()
export class CompensatoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vac: VacationService,
    private readonly gd: DocumentManagementService,
    private readonly audit: PortalAuditService,
    private readonly notifications: PortalNotificationsService,
  ) {}

  async pacts(actor: Actor, employeeId?: string) {
    const scope = actor.role === 'ADMIN' ? null : await this.gd.scope({ userId: actor.userId, role: actor.role ?? 'EMPLOYEE' } as never);
    return this.prisma.compensatoryPact.findMany({ where: { ...(employeeId ? { employeeId } : {}), ...(scope ? { legalEntityId: { in: scope } } : {}) }, orderBy: { createdAt: 'desc' } });
  }

  async createPact(actor: Actor, dto: { employeeId: string; contractId: string; agreedAt: string; validFrom: string; validTo?: string | null; documentId: string }) {
    const contract = await this.prisma.contract.findUnique({ where: { id: dto.contractId }, include: { laborRegime: { select: { code: true } } } });
    if (!contract || contract.employeeId !== dto.employeeId) throw new BadRequestException('El contrato no corresponde al colaborador');
    if (contract.laborRegime.code !== 'CODIGO_TRABAJO') throw new BadRequestException('El pacto de compensación del art. 32 aplica a contratos del Código del Trabajo');
    await this.gd.assertScope({ userId: actor.userId, role: actor.role ?? 'EMPLOYEE' } as never, contract.legalEntityId);
    const doc = await this.prisma.employeeDocument.findUnique({ where: { id: dto.documentId }, include: { category: { select: { code: true } } } });
    if (!doc || doc.employeeId !== dto.employeeId || doc.legalEntityId !== contract.legalEntityId) throw new BadRequestException('El documento del pacto debe pertenecer al expediente del colaborador y a la misma empresa');
    if (doc.category.code !== 'PACTO_COMPENSACION_HE') throw new BadRequestException('El documento debe estar en la categoría «Pacto de compensación de horas extraordinarias»');
    if (doc.status === 'ANULADO' || doc.isSimulation) throw new BadRequestException('El documento del pacto está anulado o es una simulación');
    const agreedAt = VacationService.day(dto.agreedAt, 'Fecha del pacto');
    const validFrom = VacationService.day(dto.validFrom, 'Vigencia desde');
    const validTo = dto.validTo ? VacationService.day(dto.validTo, 'Vigencia hasta') : null;
    if (validFrom < agreedAt) throw new BadRequestException('El pacto no puede regir antes de su fecha de suscripción');
    const id = randomUUID();
    try {
      await this.prisma.compensatoryPact.create({ data: { id, employeeId: dto.employeeId, legalEntityId: contract.legalEntityId, contractId: contract.id, agreedAt: new Date(`${agreedAt}T00:00:00Z`), validFrom: new Date(`${validFrom}T00:00:00Z`), validTo: validTo ? new Date(`${validTo}T00:00:00Z`) : null, documentId: doc.id, createdBy: actor.email } });
    } catch (e) {
      if (String((e as Error).message).includes('dc_pacto_sin_superposicion')) throw new ConflictException('Ya existe un pacto vigente para ese contrato en el período');
      throw e;
    }
    await this.audit.record({ channel: 'ADMIN', actorUserId: actor.userId, actorEmail: actor.email, employeeId: dto.employeeId, legalEntityId: contract.legalEntityId, eventType: 'DC_PACTO_REGISTRADO', entity: 'dc_pacto', entityId: id, after: { contrato: contract.contractNumber, agreedAt, validFrom, validTo }, documentId: doc.id });
    return this.prisma.compensatoryPact.findUniqueOrThrow({ where: { id } });
  }

  async terminatePact(actor: Actor, id: string, reason: string) {
    if ((reason ?? '').trim().length < 5) throw new BadRequestException('Indica el motivo del término del pacto');
    const p = await this.prisma.compensatoryPact.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Pacto no encontrado');
    await this.gd.assertScope({ userId: actor.userId, role: actor.role ?? 'EMPLOYEE' } as never, p.legalEntityId);
    if (p.status !== 'VIGENTE') throw new ConflictException('El pacto ya está terminado');
    await this.prisma.compensatoryPact.update({ where: { id }, data: { status: 'TERMINADO', terminatedAt: new Date(), terminatedBy: actor.email, terminationReason: reason.trim() } });
    await this.audit.record({ channel: 'ADMIN', actorUserId: actor.userId, actorEmail: actor.email, employeeId: p.employeeId, legalEntityId: p.legalEntityId, eventType: 'DC_PACTO_TERMINADO', entity: 'dc_pacto', entityId: id, before: { status: 'VIGENTE' }, after: { status: 'TERMINADO' }, detail: { motivo: reason.trim() } });
    return { terminated: true };
  }

  /** Horas extraordinarias aprobadas por RR.HH., no traspasadas a Nómina y aún no compensadas. */
  async eligibleOvertime(employeeId: string) {
    return this.prisma.$queryRaw<Array<{ id: string; workDate: Date; minutes: number; reason: string | null }>>`
      SELECT w.id, w."workDate", w.minutes, w.reason FROM "WorkRequest" w
      WHERE w."employeeId" = ${employeeId} AND w.type = 'OVERTIME' AND w.status = 'APPROVED' AND w."payrollInputId" IS NULL
        AND EXISTS (SELECT 1 FROM "WorkRequestReviewAudit" a WHERE a."workRequestId" = w.id AND a.stage = 'HR' AND a.decision = 'APPROVED')
        AND NOT EXISTS (SELECT 1 FROM "dc_credito" c WHERE c."workRequestId" = w.id)
      ORDER BY w."workDate" ASC`;
  }

  /** Acredita descanso por una hora extraordinaria validada (una sola vez, con pacto vigente y dentro del tope anual). */
  async credit(actor: Actor, workRequestId: string) {
    const wr = (await this.prisma.$queryRaw<Array<{ id: string; employeeId: string; type: string; status: string; workDate: Date; minutes: number; payrollInputId: string | null }>>`
      SELECT id, "employeeId", type, status, "workDate", minutes, "payrollInputId" FROM "WorkRequest" WHERE id = ${workRequestId}`)[0];
    if (!wr) throw new NotFoundException('Solicitud de horas extraordinarias no encontrada');
    if (wr.type !== 'OVERTIME') throw new BadRequestException('Solo las horas extraordinarias se compensan con descanso');
    const hr = await this.prisma.$queryRaw<Array<{ decision: string }>>`SELECT decision FROM "WorkRequestReviewAudit" WHERE "workRequestId" = ${workRequestId} AND stage = 'HR' ORDER BY "createdAt" DESC LIMIT 1`;
    if (wr.status !== 'APPROVED' || hr[0]?.decision !== 'APPROVED') throw new BadRequestException('Las horas deben estar registradas y validadas (aprobación final de RR.HH.)');
    if (wr.payrollInputId) throw new ConflictException('Las horas ya fueron traspasadas a Nómina para su pago: no se compensan con descanso (doble compensación)');
    const workDate: Day = dayOf(wr.workDate);
    const contract = await this.prisma.contract.findFirst({ where: { employeeId: wr.employeeId, isActive: true, startDate: { lte: new Date(`${workDate}T23:59:59Z`) }, OR: [{ endDate: null }, { endDate: { gte: new Date(`${workDate}T00:00:00Z`) } }] }, orderBy: { startDate: 'desc' } });
    if (!contract) throw new BadRequestException('No hay contrato vigente a la fecha de las horas');
    await this.gd.assertScope({ userId: actor.userId, role: actor.role ?? 'EMPLOYEE' } as never, contract.legalEntityId);
    const pact = await this.prisma.compensatoryPact.findFirst({ where: { contractId: contract.id, status: 'VIGENTE', validFrom: { lte: new Date(`${workDate}T00:00:00Z`) }, OR: [{ validTo: null }, { validTo: { gte: new Date(`${workDate}T00:00:00Z`) } }] } });
    if (!pact) throw new BadRequestException('No existe un pacto escrito de compensación vigente a la fecha de las horas: corresponde pagarlas como extraordinarias');
    const { norms, used } = await this.vac.compensatoryNorms(workDate);
    const ctx = await this.vac.context(wr.employeeId, contract.legalEntityId, workDate);
    const daily = dailyMinutesFor(contract.weeklyHours);
    const rest = restMinutesFor(wr.minutes, norms.factor);
    const annualityStart = annualityStartFor(ctx.referenceDate, workDate);
    const existing = await this.prisma.compensatoryCredit.findMany({ where: { employeeId: wr.employeeId, contractId: contract.id } });
    const cap = capCheck(existing.map((c) => ({ id: c.id, workDate: dayOf(c.workDate), restMinutes: c.restMinutes, dailyMinutes: c.dailyMinutes, annualityStart: dayOf(c.annualityStart), expiresAt: c.expiresAt ? dayOf(c.expiresAt) : null })), annualityStart, rest, daily, norms);
    if (!cap.allowed) throw new ConflictException(`El crédito superaría el máximo de ${norms.maxDaysPerAnnuality} días hábiles de la anualidad (acreditados ${cap.creditedDays}, nuevo ${cap.newDays}). Estas horas deben pagarse como extraordinarias.`);
    const expiresAt = expiryFor(workDate, norms);
    const id = randomUUID();
    if (await this.prisma.compensatoryCredit.findUnique({ where: { workRequestId } })) throw new ConflictException('Estas horas extraordinarias ya fueron compensadas con descanso');
    await this.prisma.$transaction(async (tx) => {
      await tx.compensatoryCredit.create({ data: {
        id, employeeId: wr.employeeId, legalEntityId: contract.legalEntityId, contractId: contract.id, pactId: pact.id, workRequestId, workDate: new Date(`${workDate}T00:00:00Z`),
        overtimeMinutes: wr.minutes, restMinutes: rest, dailyMinutes: daily, annualityStart: new Date(`${annualityStart}T00:00:00Z`), expiresAt: expiresAt ? new Date(`${expiresAt}T00:00:00Z`) : null,
        normVersions: used.map((u) => ({ code: u.code, version: u.version, status: u.status })) as Prisma.InputJsonValue, createdBy: actor.email,
      } });
      await this.audit.record({ channel: 'ADMIN', actorUserId: actor.userId, actorEmail: actor.email, employeeId: wr.employeeId, legalEntityId: contract.legalEntityId, eventType: 'DC_CREDITO_REGISTRADO', entity: 'dc_credito', entityId: id, after: { horaExtra: workRequestId, minutosExtra: wr.minutes, minutosDescanso: rest, jornadaMinutos: daily, anualidad: annualityStart, vence: expiresAt, totalAnualidadDias: cap.total }, documentId: pact.documentId, detail: { normas: used } }, tx);
    });
    const owner = await this.prisma.user.findFirst({ where: { employeeId: wr.employeeId }, select: { id: true } });
    if (owner) await this.notifications.notify(this.prisma, { userId: owner.id, employeeId: wr.employeeId, kind: 'DESCANSO_ACREDITADO', title: 'Nuevo descanso compensatorio', body: `Se acreditaron ${round2(rest / 60)} horas de descanso por horas extraordinarias del ${workDate.split('-').reverse().join('-')}.${expiresAt ? ` Úsalas antes del ${expiresAt.split('-').reverse().join('-')}.` : ''}`, link: '/colaborador/descansos', email: true });
    return this.prisma.compensatoryCredit.findUniqueOrThrow({ where: { id } });
  }

  async detail(employeeId: string, legalEntityId?: string | null) {
    const ctx = await this.vac.context(employeeId, legalEntityId);
    const b = await this.vac.compensatoryBalance(ctx);
    const { used } = await this.vac.compensatoryNorms(todayDay());
    return { ...b, norms: used, contract: ctx.contract, legalEntity: ctx.legalEntity.name };
  }
}

/**
 * Doble control de los registros de saldo (propuesta de un usuario, aprobación de otro): saldo inicial,
 * ajustes, reconocimiento de años con empleadores anteriores, días otorgados por la empresa y feriado
 * colectivo. Nada se modifica: la aprobación crea registros inmutables.
 */
@Injectable()
export class VacationProposalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gd: DocumentManagementService,
    private readonly audit: PortalAuditService,
    private readonly identity: IdentityService,
  ) {}

  private scopeUser(actor: Actor) { return { userId: actor.userId, role: actor.role ?? 'EMPLOYEE' } as never; }

  async list(actor: Actor, status?: string) {
    const scope = await this.gd.scope(this.scopeUser(actor));
    return this.prisma.vacationProposal.findMany({ where: { ...(status ? { status } : {}), ...(scope ? { legalEntityId: { in: scope } } : {}) }, orderBy: { proposedAt: 'desc' }, take: 300 });
  }

  async propose(actor: Actor, dto: { kind: string; employeeId?: string; legalEntityId: string; reason: string; documentId?: string; days?: number; effectiveDate?: string; previousYears?: number; startDate?: string; endDate?: string }) {
    await this.gd.assertScope(this.scopeUser(actor), dto.legalEntityId);
    const reason = (dto.reason ?? '').trim();
    if (reason.length < 10) throw new BadRequestException('Indica el fundamento (al menos 10 caracteres)');
    let payload: Record<string, unknown>;
    if (['SALDO_INICIAL', 'AJUSTE_SALDO', 'OTORGAMIENTO_DIA_EMPRESA'].includes(dto.kind)) {
      if (!dto.employeeId) throw new BadRequestException('Indica el colaborador');
      const days = Number(dto.days);
      if (!Number.isFinite(days) || days === 0 || Math.abs(days) > 200 || Math.round(days * 100) !== days * 100) throw new BadRequestException('Días inválidos (distinto de cero, hasta dos decimales)');
      if (dto.kind !== 'AJUSTE_SALDO' && days < 0) throw new BadRequestException('El saldo inicial y los días otorgados deben ser positivos');
      payload = { days, effectiveDate: VacationService.day(dto.effectiveDate ?? todayDay(), 'Fecha efectiva') };
    } else if (dto.kind === 'RECONOCIMIENTO_ANIOS') {
      if (!dto.employeeId) throw new BadRequestException('Indica el colaborador');
      const years = Number(dto.previousYears);
      if (!Number.isFinite(years) || years <= 0 || years > 60) throw new BadRequestException('Años reconocidos inválidos');
      if (!dto.documentId) throw new BadRequestException('Adjunta el antecedente (documento del expediente) que acredita los años trabajados');
      payload = { previousYears: years };
    } else if (dto.kind === 'FERIADO_COLECTIVO') {
      payload = { startDate: VacationService.day(dto.startDate, 'Fecha inicial'), endDate: VacationService.day(dto.endDate, 'Fecha final') };
    } else throw new BadRequestException('Tipo de propuesta no válido');
    if (dto.employeeId) {
      const has = await this.prisma.contract.count({ where: { employeeId: dto.employeeId, legalEntityId: dto.legalEntityId } });
      if (!has) throw new BadRequestException('El colaborador no tiene contratos con esa empresa');
    }
    if (dto.documentId) {
      const doc = await this.prisma.employeeDocument.findUnique({ where: { id: dto.documentId } });
      if (!doc || (dto.employeeId && doc.employeeId !== dto.employeeId) || doc.status === 'ANULADO' || doc.isSimulation) throw new BadRequestException('El documento de respaldo no es válido para este colaborador');
    }
    const id = randomUUID();
    await this.prisma.vacationProposal.create({ data: { id, kind: dto.kind, employeeId: dto.employeeId ?? null, legalEntityId: dto.legalEntityId, payload: payload as Prisma.InputJsonValue, reason, documentId: dto.documentId ?? null, proposedBy: actor.email } });
    await this.audit.record({ channel: 'ADMIN', actorUserId: actor.userId, actorEmail: actor.email, employeeId: dto.employeeId ?? null, legalEntityId: dto.legalEntityId, eventType: 'VAC_PROPUESTA_CREADA', entity: 'vac_propuesta', entityId: id, after: { kind: dto.kind, ...payload }, documentId: dto.documentId ?? null, detail: { fundamento: reason } });
    return this.prisma.vacationProposal.findUniqueOrThrow({ where: { id } });
  }

  async decide(actor: Actor, id: string, approve: boolean, note: string | undefined, applyCollective: (tx: Prisma.TransactionClient, p: { id: string; legalEntityId: string; payload: unknown; proposedBy: string }, a: Actor) => Promise<unknown>) {
    const p = await this.prisma.vacationProposal.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Propuesta no encontrada');
    await this.gd.assertScope(this.scopeUser(actor), p.legalEntityId);
    if (p.status !== 'PROPUESTA') throw new ConflictException('La propuesta ya fue resuelta');
    if (p.proposedBy.toLowerCase() === actor.email.toLowerCase()) throw new ForbiddenException('Doble control: quien propone no puede aprobar ni rechazar su propia propuesta');
    await this.identity.assertNotSelf(actor, { email: p.proposedBy }, 'la misma persona (otra cuenta) propuso el ajuste y no puede resolverlo');
    await this.identity.assertNotOwnEmployees(actor, [p.employeeId], 'no puede resolver una propuesta que lo afecta a usted');
    if (!approve && (note ?? '').trim().length < 5) throw new BadRequestException('Indica el fundamento del rechazo');
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.vacationProposal.update({ where: { id }, data: { status: approve ? 'APROBADA' : 'RECHAZADA', decidedBy: actor.email, decidedAt: new Date(), decisionNote: note?.trim() || null } });
      let outcome: unknown = null;
      if (approve) {
        const pl = p.payload as Record<string, unknown>;
        if (p.kind === 'RECONOCIMIENTO_ANIOS') {
          outcome = await tx.vacationRecognition.create({ data: { id: randomUUID(), employeeId: p.employeeId!, legalEntityId: p.legalEntityId, previousYears: Number(pl.previousYears), documentId: p.documentId!, proposalId: p.id, createdBy: p.proposedBy, approvedBy: actor.email } });
        } else if (p.kind === 'FERIADO_COLECTIVO') {
          outcome = await applyCollective(tx, p, actor);
        } else {
          outcome = await tx.vacationMovement.create({ data: {
            id: randomUUID(), employeeId: p.employeeId!, legalEntityId: p.legalEntityId, balanceKind: p.kind === 'OTORGAMIENTO_DIA_EMPRESA' ? 'DIA_EMPRESA' : 'FERIADO', kind: p.kind,
            days: Number(pl.days), effectiveDate: new Date(`${String(pl.effectiveDate)}T00:00:00Z`), reason: p.reason, proposalId: p.id, documentId: p.documentId, createdBy: p.proposedBy, approvedBy: actor.email,
          } });
        }
      }
      await this.audit.record({ channel: 'ADMIN', actorUserId: actor.userId, actorEmail: actor.email, employeeId: p.employeeId, legalEntityId: p.legalEntityId, eventType: approve ? 'VAC_PROPUESTA_APROBADA' : 'VAC_PROPUESTA_RECHAZADA', entity: 'vac_propuesta', entityId: id, before: { status: 'PROPUESTA' }, after: { status: approve ? 'APROBADA' : 'RECHAZADA', resultado: outcome }, documentId: p.documentId, detail: { propuestoPor: p.proposedBy, nota: note ?? null } }, tx);
      return outcome;
    }, { timeout: 60_000 });
    return { proposal: await this.prisma.vacationProposal.findUniqueOrThrow({ where: { id } }), result };
  }
}

export { OPEN_END };
