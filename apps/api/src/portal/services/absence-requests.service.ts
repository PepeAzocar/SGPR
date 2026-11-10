import { hasEffectivePermission } from '../../common/security/approval-permissions.js';
import { IdentityService } from '../../common/identity/identity.service.js';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { buildPdf, type PdfLine } from '../../common/pdf/simple-pdf.js';
import { DocumentManagementService, identHeader } from '../../document-management/document-management.service.js';
import { countBusinessDays } from '../engine/calendar.js';
import { addDays, type Day, dayOf, diffDays, round2 } from '../engine/days.js';
import { imputeFifo, annualities } from '../engine/vacation-engine.js';
import { FERIADO_TYPES, todayDay, VacationService, type EmploymentContext } from './vacation.service.js';
import { PortalAuditService } from './portal-audit.service.js';
import { PortalNotificationsService } from './notifications.service.js';
import { IDEMPOTENCY_CONFLICT, sameOperation, validKey } from './idempotency.js';

type Tx = Prisma.TransactionClient;
export interface Actor { channel: 'PORTAL' | 'ADMIN'; userId: string; email: string; employeeId: string | null; role?: string; permissions?: string[] }
export interface RequestInput { typeCode: string; startDate: string; endDate: string; comment?: string; legalEntityId?: string | null; idempotencyKey?: string }

const STATUS_LABEL: Record<string, string> = { ENVIADA: 'En revisión', OBSERVADA: 'Con observaciones', APROBADA: 'Aprobada', RECHAZADA: 'Rechazada', DESISTIDA: 'Desistida', ANULADA: 'Anulada' };
const fmt = (d: Day) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
const MAX_SPAN_DAYS = 90;

@Injectable()
export class AbsenceRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vac: VacationService,
    private readonly gd: DocumentManagementService,
    private readonly audit: PortalAuditService,
    private readonly notifications: PortalNotificationsService,
    private readonly identity: IdentityService,
  ) {}

  types(portalOnly: boolean) {
    const today = new Date(`${todayDay()}T00:00:00Z`);
    return this.prisma.absenceType.findMany({ where: { active: true, effectiveFrom: { lte: today }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: today } }], ...(portalOnly ? { portalRequestable: true } : {}) }, orderBy: { name: 'asc' } });
  }

  // ── Circuito ────────────────────────────────────────────────────────────────────────────────
  async circuitFor(legalEntityId: string, typeCode: string) {
    const all = await this.prisma.absenceCircuit.findMany({ where: { active: true, OR: [{ legalEntityId }, { legalEntityId: null }] } });
    const rank = (c: (typeof all)[number]) => (c.legalEntityId ? 2 : 0) + (c.typeCode ? 1 : 0);
    const circuit = all.filter((c) => !c.typeCode || c.typeCode === typeCode).sort((a, b) => rank(b) - rank(a))[0];
    if (!circuit) throw new BadRequestException('No existe un circuito de autorización configurado');
    const steps = await this.prisma.absenceCircuitStep.findMany({ where: { circuitId: circuit.id }, orderBy: { stepOrder: 'asc' } });
    if (!steps.length) throw new BadRequestException('El circuito de autorización no tiene pasos');
    return { circuit, steps };
  }

  /** Jefatura directa: responsable del centro de costo del contrato (misma regla que Solicitudes de equipo). */
  async managerOf(contractId: string): Promise<string | null> {
    const rows = await this.prisma.$queryRaw<Array<{ m: string | null }>>`
      SELECT cc."managerEmployeeId" AS m FROM "Contract" c JOIN "Position" p ON p.id = c."positionId"
      LEFT JOIN "CostCenter" cc ON cc.id = COALESCE(c."costCenterId", p."costCenterId") WHERE c.id = ${contractId} LIMIT 1`;
    return rows[0]?.m ?? null;
  }

  /** Primer paso aplicable desde `from` (omite la jefatura si no existe o si es el propio solicitante). */
  private async nextStep(steps: Awaited<ReturnType<AbsenceRequestsService['circuitFor']>>['steps'], from: number, contractId: string, employeeId: string) {
    const skipped: Array<{ order: number; label: string; reason: string }> = [];
    for (const s of steps.filter((x) => x.stepOrder >= from)) {
      if (s.approverType === 'JEFATURA_DIRECTA') {
        const m = await this.managerOf(contractId);
        if (!m || m === employeeId) {
          if (s.skipIfMissing) { skipped.push({ order: s.stepOrder, label: s.label, reason: !m ? 'Sin jefatura directa registrada' : 'La jefatura es el propio solicitante' }); continue; }
          throw new BadRequestException('La solicitud requiere una jefatura directa registrada distinta del solicitante');
        }
      }
      return { step: s, skipped };
    }
    return { step: null, skipped };
  }

  // ── Simulación y validación (misma lógica para simular y para registrar) ────────────────────────
  async evaluate(employeeId: string, input: RequestInput, channel: 'PORTAL' | 'ADMIN', excludeRequestId?: string) {
    const errors: string[] = [];
    const warnings: string[] = [];
    const type = await this.prisma.absenceType.findUnique({ where: { code: input.typeCode } });
    const today = todayDay();
    if (!type || !type.active || dayOf(type.effectiveFrom) > today || (type.effectiveTo && dayOf(type.effectiveTo) < today)) throw new BadRequestException('Tipo de ausencia no disponible');
    if (channel === 'PORTAL' && !type.portalRequestable) throw new BadRequestException('Este tipo de ausencia no se solicita desde el portal');
    const start = VacationService.day(input.startDate, 'Fecha inicial');
    const end = VacationService.day(input.endDate, 'Fecha final');
    if (end < start) throw new BadRequestException('La fecha final no puede ser anterior a la inicial');
    if (diffDays(start, end) + 1 > MAX_SPAN_DAYS) throw new BadRequestException(`El período no puede superar ${MAX_SPAN_DAYS} días corridos; registra solicitudes separadas`);
    const ctx = await this.vac.context(employeeId, input.legalEntityId ?? null);
    if (channel === 'PORTAL' && start < today) errors.push('La fecha inicial no puede ser anterior a hoy');
    if (channel === 'PORTAL' && ctx.config.minNoticeDays > 0 && diffDays(today, start) < ctx.config.minNoticeDays) errors.push(`Tu empresa solicita presentar la solicitud con al menos ${ctx.config.minNoticeDays} días de anticipación`);
    if (!ctx.regimeSupported && type.balanceKind !== 'NINGUNO') errors.push(ctx.regimeNotice!);
    if (ctx.terminated) errors.push('Tu contrato con esta empresa ya terminó');
    const c = ctx.contract;
    if (start < c.startDate || (c.endDate && end > c.endDate)) errors.push(`El período debe estar dentro de la vigencia de tu contrato (${fmt(c.startDate)}${c.endDate ? ` al ${fmt(c.endDate)}` : ', indefinido'})`);

    const holidays = await this.vac.holidays(start, end);
    const counted = countBusinessDays(start, end, holidays);
    const businessDays = type.countingRule === 'CORRIDOS' ? counted.calendarDays : counted.businessDays;
    if (businessDays <= 0) errors.push('El período elegido no contiene días hábiles');
    const calendar = await this.vac.calendarStatus(start, end);
    for (const y of calendar.filter((x) => x.status !== 'VALIDADO')) warnings.push(`El calendario de feriados ${y.year} está ${y.status === 'PENDIENTE' ? 'pendiente de validación por RR.HH.' : 'sin registrar'}; el conteo de días hábiles podría ajustarse.`);

    const medical = await this.vac.medicalOverlaps(employeeId, start, end);
    if (medical.length) errors.push(`El período se superpone con ${medical.map((m) => `${m.ref} (${fmt(m.from)} al ${fmt(m.to)})`).join(', ')}`);
    const overlap = await this.prisma.absenceRequest.findFirst({ where: { employeeId, status: { in: ['ENVIADA', 'OBSERVADA', 'APROBADA'] }, startDate: { lte: new Date(`${end}T00:00:00Z`) }, endDate: { gte: new Date(`${start}T00:00:00Z`) }, ...(excludeRequestId ? { id: { not: excludeRequestId } } : {}) }, select: { number: true } });
    if (overlap) errors.push(`Ya tienes la solicitud ${overlap.number} en ese período`);

    let balanceBefore: number | null = null;
    let balanceAfter: number | null = null;
    let requiresSplitAgreement = false;
    let normsUsed: unknown[] = [];
    if (ctx.regimeSupported && type.balanceKind === 'FERIADO') {
      if (ctx.config.art74Applies) errors.push('Tu empresa declaró interrupción anual de actividades (art. 74): el feriado legal no se solicita individualmente');
      const { balance, normsUsed: n } = await this.vac.vacationBalance(ctx, today, excludeRequestId);
      normsUsed = n;
      balanceBefore = balance.available;
      balanceAfter = round2(balance.available - businessDays);
      if (input.typeCode === 'FERIADO_LEGAL' && businessDays > Math.max(balance.available, 0)) {
        errors.push(`Saldo insuficiente: tienes ${balance.available} días disponibles.${ctx.config.advanceAllowed && balance.advanceCapacity > 0 ? ` Puedes solicitar hasta ${balance.advanceCapacity} días como vacaciones anticipadas, si tu empleador lo acepta.` : ''}`);
      }
      if (input.typeCode === 'FERIADO_LEGAL' && businessDays < 10) {
        requiresSplitAgreement = true;
        warnings.push('El feriado es continuo; los períodos menores a diez días hábiles son fracciones que requieren acuerdo con tu empleador (art. 70). Si se aprueba, ese acuerdo queda registrado.');
      }
    }
    if (ctx.regimeSupported && type.balanceKind === 'FERIADO_ANTICIPADO') {
      const { balance, normsUsed: n } = await this.vac.vacationBalance(ctx, today, excludeRequestId);
      normsUsed = n;
      balanceBefore = balance.available;
      balanceAfter = round2(balance.available - businessDays);
      if (!ctx.config.advanceAllowed) errors.push('Tu empresa no tiene habilitadas las vacaciones anticipadas');
      const limit = round2(Math.max(balance.available, 0) + balance.advanceCapacity);
      if (businessDays > limit) errors.push(`Puedes anticipar como máximo ${limit} días (días disponibles más los devengados en tu anualidad en curso)`);
      if (balance.available >= businessDays) warnings.push('Tienes días disponibles suficientes: te conviene solicitar «Vacaciones legales».');
      warnings.push('Los días anticipados se descontarán de las vacaciones que adquieras al cumplir tu próxima anualidad.');
    }
    if (type.balanceKind === 'DESCANSO_COMPENSATORIO') {
      const comp = await this.vac.compensatoryBalance(ctx, excludeRequestId);
      const { norms, used } = await this.vac.compensatoryNorms(today);
      normsUsed = used;
      balanceBefore = comp.availableDays;
      balanceAfter = round2(comp.availableDays - businessDays);
      if (!comp.pact) errors.push('No tienes un pacto escrito vigente de compensación de horas extraordinarias');
      if (businessDays > comp.availableDays) errors.push(`Saldo insuficiente: tienes ${comp.availableDays} jornadas completas de descanso compensatorio`);
      if (norms.noticeDays !== null && channel === 'PORTAL' && diffDays(today, start) < norms.noticeDays) errors.push(`El descanso compensatorio debe solicitarse con al menos ${norms.noticeDays} días de anticipación`);
      warnings.push('Este descanso no se descuenta de tus vacaciones legales.');
    }
    if (type.balanceKind === 'DIA_EMPRESA') {
      const b = await this.vac.companyDaysBalance(employeeId, ctx.legalEntity.id, excludeRequestId);
      balanceBefore = b.available;
      balanceAfter = round2(b.available - businessDays);
      if (businessDays > b.available) errors.push(`Saldo insuficiente: tienes ${b.available} días libres otorgados por la empresa`);
    }
    if (type.payrollImpact === 'SIN_GOCE') warnings.push('Los días sin goce de remuneraciones no se pagan.');
    const { circuit, steps } = await this.circuitFor(ctx.legalEntity.id, type.code);
    return {
      ok: errors.length === 0, errors, warnings, type, ctx, start, end, businessDays, calendarDays: counted.calendarDays, excluded: counted.excluded,
      holidays, calendar, balanceBefore, balanceAfter, requiresSplitAgreement, normsUsed, circuit, steps,
    };
  }

  async simulate(employeeId: string, input: RequestInput, channel: 'PORTAL' | 'ADMIN') {
    const r = await this.evaluate(employeeId, input, channel);
    // Circuito efectivo: la etapa de jefatura se informa como omitida si no hay jefatura distinta del solicitante.
    const manager = await this.managerOf(r.ctx.contract.id);
    const circuit = r.steps.map((s) => (s.approverType === 'JEFATURA_DIRECTA' && (!manager || manager === employeeId) && s.skipIfMissing ? `${s.label} (se omite: sin jefatura registrada)` : s.label));
    return {
      ok: r.ok, errors: r.errors, warnings: r.warnings, type: { code: r.type.code, name: r.type.name, countingRule: r.type.countingRule }, legalEntity: r.ctx.legalEntity.name,
      startDate: r.start, endDate: r.end, businessDays: r.businessDays, calendarDays: r.calendarDays, excluded: r.excluded, balanceBefore: r.balanceBefore, balanceAfter: r.balanceAfter,
      requiresSplitAgreement: r.requiresSplitAgreement, circuit, calendar: r.calendar,
    };
  }

  private async nextNumber(tx: Tx) {
    await tx.$executeRaw`select pg_advisory_xact_lock(hashtext('aus_solicitud_numero'))`;
    const base = `AUS-${todayDay().slice(0, 4)}-`;
    const last = await tx.absenceRequest.findFirst({ where: { number: { startsWith: base } }, orderBy: { number: 'desc' }, select: { number: true } });
    return `${base}${String((last ? Number(last.number.slice(base.length)) || 0 : 0) + 1).padStart(6, '0')}`;
  }

  // ── Registro ────────────────────────────────────────────────────────────────────────────────
  /** E-4: una clave ya usada devuelve la misma solicitud solo si es la misma operación del mismo usuario. */
  private replayOrConflict(prior: { id: string; employeeId: string; requestedByUserId: string | null; typeCode: string; startDate: Date; endDate: Date; legalEntityId: string }, employeeId: string, input: RequestInput, actor: Actor) {
    const same = sameOperation(
      { ...prior, startDate: dayOf(prior.startDate), endDate: dayOf(prior.endDate) },
      { employeeId, userId: actor.userId, typeCode: input.typeCode, startDate: String(input.startDate), endDate: String(input.endDate), legalEntityId: input.legalEntityId },
    );
    if (!same) throw new ConflictException(IDEMPOTENCY_CONFLICT);
    return prior.id;
  }

  async create(employeeId: string, input: RequestInput, actor: Actor) {
    const key = input.idempotencyKey?.trim() || null;
    if (key && !validKey(key)) throw new BadRequestException('Clave de idempotencia inválida');
    let created: { replay: string } | { req: { id: string }; typeName: string };
    try {
      created = await this.prisma.$transaction(async (tx) => {
        // E-4: la clave se resuelve DENTRO de la transacción y bajo bloqueo. Orden fijo de bloqueos
        // (clave → colaborador): peticiones simultáneas con la misma clave se serializan y la segunda
        // obtiene el resultado de la primera, sin duplicar ni volver a evaluar el saldo.
        if (key) await tx.$executeRaw`select pg_advisory_xact_lock(hashtext(${`aus-idem:${key}`}))`;
        // Serializa las solicitudes de un colaborador: dos envíos simultáneos no consumen el mismo saldo.
        await tx.$executeRaw`select pg_advisory_xact_lock(hashtext(${`aus:${employeeId}`}))`;
        if (key) {
          const prior = await tx.absenceRequest.findUnique({ where: { idempotencyKey: key } });
          if (prior) return { replay: this.replayOrConflict(prior, employeeId, input, actor) };
        }
      const ev = await this.evaluate(employeeId, input, actor.channel);
      if (!ev.ok) throw new BadRequestException(ev.errors);
      const first = await this.nextStep(ev.steps, 1, ev.ctx.contract.id, employeeId);
      const id = randomUUID();
      const number = await this.nextNumber(tx);
      const req = await tx.absenceRequest.create({
        data: {
          id, number, employeeId, legalEntityId: ev.ctx.legalEntity.id, contractId: ev.ctx.contract.id, typeCode: ev.type.code,
          startDate: new Date(`${ev.start}T00:00:00Z`), endDate: new Date(`${ev.end}T00:00:00Z`), businessDays: ev.businessDays, calendarDays: ev.calendarDays,
          balanceBefore: ev.balanceBefore, balanceAfter: ev.balanceAfter, requiresSplitAgreement: ev.requiresSplitAgreement,
          status: 'ENVIADA', circuitId: ev.circuit.id, currentStep: first.step?.stepOrder ?? null, comment: input.comment?.trim().slice(0, 500) || null,
          channel: actor.channel, requestedByUserId: actor.userId, requestedByEmail: actor.email, idempotencyKey: key,
          calendarSnapshot: { holidays: ev.holidays, excluded: ev.excluded, calendar: ev.calendar, normas: ev.normsUsed } as unknown as Prisma.InputJsonValue,
        },
      });
      await this.step(tx, req.id, null, 'Solicitud', 'ENVIO', input.comment ?? null, actor);
      for (const s of first.skipped) await this.step(tx, req.id, s.order, s.label, 'OMITIDO', s.reason, { channel: 'ADMIN', userId: '', email: 'sistema', employeeId: null }, 'SISTEMA');
      const doc = await this.gd.createWithVersion(tx, {
        employeeId, legalEntityId: req.legalEntityId, laborRegimeId: ev.ctx.contract.laborRegimeId, categoryId: 'gdcat_solicitud_ausencia',
        title: `Solicitud ${number} · ${ev.type.name}`, sourceType: 'SOLICITUD_AUSENCIA', sourceId: req.id, contractId: req.contractId, isOfficial: true,
        validFrom: ev.start, validTo: ev.end, status: 'VIGENTE',
      }, { render: (ident) => this.requestPdf(ident, req, ev.ctx, ev.type.name, ev.excluded, ev.warnings), mimeType: 'application/pdf', originalName: `${number}.pdf`, origin: 'GENERADO' }, actor.email);
      await tx.absenceRequest.update({ where: { id: req.id }, data: { documentId: doc.document.id } });
      await this.audit.record({ channel: actor.channel, actorUserId: actor.userId, actorEmail: actor.email, employeeId, legalEntityId: req.legalEntityId, eventType: 'AUSENCIA_SOLICITADA', entity: 'aus_solicitud', entityId: req.id, after: { number, tipo: ev.type.code, desde: ev.start, hasta: ev.end, diasHabiles: ev.businessDays, saldoAntes: ev.balanceBefore, saldoDespues: ev.balanceAfter }, documentId: doc.document.id, detail: { sha256: doc.version.sha256, circuito: ev.circuit.id } }, tx);
      return { req, typeName: ev.type.name };
      }, { timeout: 30_000 });
    } catch (e) {
      // Respaldo: si la unicidad de la clave igualmente choca (otra instancia, otra conexión), se relee.
      if (key && (e as { code?: string }).code === 'P2002') {
        const prior = await this.prisma.absenceRequest.findUnique({ where: { idempotencyKey: key } });
        if (prior) return this.detail(this.replayOrConflict(prior, employeeId, input, actor));
      }
      throw e;
    }
    if ('replay' in created) return this.detail(created.replay);
    await this.afterSubmit(created.req.id, created.typeName);
    return this.detail(created.req.id);
  }

  private async afterSubmit(id: string, typeName: string) {
    const req = await this.prisma.absenceRequest.findUniqueOrThrow({ where: { id } });
    const owner = await this.prisma.user.findFirst({ where: { employeeId: req.employeeId }, select: { id: true } });
    if (owner) await this.notifications.notify(this.prisma, { userId: owner.id, employeeId: req.employeeId, kind: 'SOLICITUD_RECIBIDA', title: `Solicitud ${req.number} recibida`, body: `Tu solicitud de ${typeName.toLowerCase()} del ${fmt(dayOf(req.startDate))} al ${fmt(dayOf(req.endDate))} quedó registrada y en revisión.`, link: '/colaborador/solicitudes', email: true });
    await this.notifyApprovers(req, typeName);
  }

  private async notifyApprovers(req: { id: string; number: string; employeeId: string; legalEntityId: string; circuitId: string; currentStep: number | null; contractId: string }, typeName: string) {
    if (req.currentStep === null) return;
    const step = await this.prisma.absenceCircuitStep.findUnique({ where: { circuitId_stepOrder: { circuitId: req.circuitId, stepOrder: req.currentStep } } });
    if (!step) return;
    let users: string[] = [];
    if (step.approverType === 'JEFATURA_DIRECTA') {
      const m = await this.managerOf(req.contractId);
      const u = m ? await this.prisma.user.findFirst({ where: { employeeId: m, isActive: true }, select: { id: true } }) : null;
      users = u ? [u.id] : [];
    } else users = await this.notifications.holders(step.permissionCode!, req.legalEntityId);
    const owner = await this.prisma.user.findFirst({ where: { employeeId: req.employeeId }, select: { id: true } });
    for (const u of users.filter((x) => x !== owner?.id)) {
      await this.notifications.notify(this.prisma, { userId: u, kind: 'SOLICITUD_POR_RESOLVER', title: `Solicitud ${req.number} por resolver`, body: `Hay una solicitud de ${typeName.toLowerCase()} pendiente de tu revisión (${step.label}).`, link: step.approverType === 'JEFATURA_DIRECTA' ? '/colaborador/equipo' : '/vacations/admin', email: true });
    }
  }

  private step(tx: Tx, requestId: string, order: number | null, label: string, action: string, comment: string | null, actor: Actor, channel?: 'SISTEMA') {
    return tx.absenceRequestStep.create({ data: { id: randomUUID(), requestId, stepOrder: order, stepLabel: label, action, comment: comment?.trim() || null, actorUserId: actor.userId || null, actorEmail: actor.email, actorEmployeeId: actor.employeeId, channel: channel ?? actor.channel } });
  }

  // ── Resolución ──────────────────────────────────────────────────────────────────────────────
  private hasPermission(actor: Actor, code: string) { return hasEffectivePermission(actor, code); }

  private async adminScope(actor: Actor, legalEntityId: string) {
    if (actor.channel !== 'ADMIN' || actor.role === 'ADMIN') return;
    const scope = await this.prisma.userLegalEntityScope.findMany({ where: { userId: actor.userId }, select: { legalEntityId: true } });
    if (scope.length && !scope.some((s) => s.legalEntityId === legalEntityId)) throw new ForbiddenException('No tiene acceso a las solicitudes de esta empresa');
  }

  async decide(id: string, decision: 'APROBADA' | 'RECHAZADA' | 'OBSERVADA', comment: string | undefined, actor: Actor) {
    const out = await this.prisma.$transaction(async (tx) => {
      const pre = await tx.absenceRequest.findUnique({ where: { id } });
      if (!pre) throw new NotFoundException('Solicitud no encontrada');
      await tx.$executeRaw`select pg_advisory_xact_lock(hashtext(${`aus:${pre.employeeId}`}))`;
      const req = await tx.absenceRequest.findUniqueOrThrow({ where: { id } });
      if (req.status !== 'ENVIADA' || req.currentStep === null) throw new ConflictException(`La solicitud está ${STATUS_LABEL[req.status]?.toLowerCase() ?? req.status}: no admite esta acción`);
      await this.adminScope(actor, req.legalEntityId);
      // Segregación de funciones: nadie resuelve su propia solicitud.
      if (actor.userId === req.requestedByUserId || (actor.employeeId && actor.employeeId === req.employeeId)) throw new ForbiddenException('No puedes resolver tu propia solicitud');
      if (await this.identity.same(actor, { userId: req.requestedByUserId, employeeId: req.employeeId })) throw new ForbiddenException('No puedes resolver tu propia solicitud (misma persona, otra cuenta)');
      const steps = await tx.absenceCircuitStep.findMany({ where: { circuitId: req.circuitId }, orderBy: { stepOrder: 'asc' } });
      const step = steps.find((s) => s.stepOrder === req.currentStep)!;
      if (step.approverType === 'JEFATURA_DIRECTA') {
        const m = await this.managerOf(req.contractId);
        if (!m || m !== actor.employeeId) throw new ForbiddenException('Esta etapa corresponde a la jefatura directa del colaborador');
      } else if (actor.channel !== 'ADMIN' || !this.hasPermission(actor, step.permissionCode!)) {
        throw new ForbiddenException(`Esta etapa requiere el permiso ${step.permissionCode}`);
      }
      // Circuito independiente: quien resolvió una etapa anterior no resuelve la siguiente.
      const prior = await tx.absenceRequestStep.findFirst({ where: { requestId: id, action: 'APROBACION', actorUserId: actor.userId } });
      if (prior) throw new ForbiddenException('Ya aprobaste una etapa anterior de esta solicitud: la siguiente debe resolverla otra persona');
      const text = comment?.trim() ?? '';
      if ((decision === 'RECHAZADA' || decision === 'OBSERVADA') && text.length < 5) throw new BadRequestException('Indica el fundamento (al menos 5 caracteres)');
      const action = decision === 'APROBADA' ? 'APROBACION' : decision === 'RECHAZADA' ? 'RECHAZO' : 'OBSERVACION';
      await this.step(tx, id, step.stepOrder, step.label, action, text || null, actor);
      const type = await tx.absenceType.findUniqueOrThrow({ where: { code: req.typeCode } });
      if (decision === 'OBSERVADA') {
        await tx.absenceRequest.update({ where: { id }, data: { status: 'OBSERVADA' } });
        await this.audit.record({ channel: actor.channel, actorUserId: actor.userId, actorEmail: actor.email, employeeId: req.employeeId, legalEntityId: req.legalEntityId, eventType: 'AUSENCIA_OBSERVADA', entity: 'aus_solicitud', entityId: id, before: { status: req.status }, after: { status: 'OBSERVADA' }, detail: { etapa: step.label } }, tx);
        return { req, final: false, decision, typeName: type.name, comment: text };
      }
      if (decision === 'APROBADA') {
        const next = await this.nextStep(steps, step.stepOrder + 1, req.contractId, req.employeeId);
        for (const s of next.skipped) await this.step(tx, id, s.order, s.label, 'OMITIDO', s.reason, { channel: 'ADMIN', userId: '', email: 'sistema', employeeId: null }, 'SISTEMA');
        if (next.step) {
          await tx.absenceRequest.update({ where: { id }, data: { currentStep: next.step.stepOrder } });
          await this.audit.record({ channel: actor.channel, actorUserId: actor.userId, actorEmail: actor.email, employeeId: req.employeeId, legalEntityId: req.legalEntityId, eventType: 'AUSENCIA_ETAPA_APROBADA', entity: 'aus_solicitud', entityId: id, detail: { etapa: step.label, siguiente: next.step.label } }, tx);
          return { req: { ...req, currentStep: next.step.stepOrder }, final: false, decision, typeName: type.name, advanced: true, comment: text };
        }
        // Aprobación final: se revalida el saldo con los datos vigentes en este momento.
        const ev = await this.evaluate(req.employeeId, { typeCode: req.typeCode, startDate: dayOf(req.startDate), endDate: dayOf(req.endDate), legalEntityId: req.legalEntityId }, 'ADMIN', id);
        const blocking = ev.errors.filter((e) => !e.startsWith('La fecha inicial'));
        if (blocking.length) throw new ConflictException(['No es posible aprobar con los antecedentes actuales:', ...blocking]);
        const imputation = await this.imputation(ev.ctx, req, ev.type.balanceKind);
        await tx.absenceRequest.update({ where: { id }, data: { status: 'APROBADA', currentStep: null, resolvedAt: new Date(), imputation: imputation as Prisma.InputJsonValue } });
      } else {
        await tx.absenceRequest.update({ where: { id }, data: { status: 'RECHAZADA', currentStep: null, resolvedAt: new Date() } });
      }
      const fresh = await tx.absenceRequest.findUniqueOrThrow({ where: { id } });
      const docId = await this.resolutionDocument(tx, fresh, type.name, actor.email);
      await this.audit.record({ channel: actor.channel, actorUserId: actor.userId, actorEmail: actor.email, employeeId: req.employeeId, legalEntityId: req.legalEntityId, eventType: decision === 'APROBADA' ? 'AUSENCIA_APROBADA' : 'AUSENCIA_RECHAZADA', entity: 'aus_solicitud', entityId: id, before: { status: req.status }, after: { status: fresh.status, imputacion: fresh.imputation }, documentId: docId, detail: { etapa: step.label, fundamento: text || null } }, tx);
      return { req: fresh, final: true, decision, typeName: type.name, comment: text };
    }, { timeout: 30_000 });
    await this.afterDecision(out.req.id, out.decision, out.final, out.typeName);
    return this.detail(id);
  }

  private async imputation(ctx: EmploymentContext, req: { id: string; businessDays: unknown }, balanceKind: string) {
    if (balanceKind !== 'FERIADO' && balanceKind !== 'FERIADO_ANTICIPADO') return { tipo: balanceKind, dias: Number(req.businessDays) };
    const today = todayDay();
    const { norms } = await this.vac.vacationNorms(today);
    const { balance, movements } = await this.vac.vacationBalance(ctx, today, req.id);
    const priorUsed = round2(balance.enjoyed + balance.committed);
    const adj = movements.reduce((s, m) => s + Number(m.days), 0);
    const annual = annualities(ctx.referenceDate, today, ctx.chainEnd, ctx.previousYears, norms, ctx.config.extremeZone);
    return { tipo: 'FERIADO', partes: imputeFifo(annual, adj, priorUsed, Number(req.businessDays)), calculadoEl: today };
  }

  private async afterDecision(id: string, decision: string, final: boolean, typeName: string) {
    const req = await this.prisma.absenceRequest.findUniqueOrThrow({ where: { id } });
    const owner = await this.prisma.user.findFirst({ where: { employeeId: req.employeeId }, select: { id: true } });
    if (decision === 'OBSERVADA' && owner) await this.notifications.notify(this.prisma, { userId: owner.id, employeeId: req.employeeId, kind: 'SOLICITUD_OBSERVADA', title: `Solicitud ${req.number} con observaciones`, body: 'Tu solicitud tiene observaciones. Revísalas en el portal y respóndelas o desiste de la solicitud.', link: '/colaborador/solicitudes', email: true });
    else if (final && owner) await this.notifications.notify(this.prisma, { userId: owner.id, employeeId: req.employeeId, kind: decision === 'APROBADA' ? 'SOLICITUD_APROBADA' : 'SOLICITUD_RECHAZADA', title: `Solicitud ${req.number} ${decision === 'APROBADA' ? 'aprobada' : 'rechazada'}`, body: decision === 'APROBADA' ? `Tu solicitud de ${typeName.toLowerCase()} del ${fmt(dayOf(req.startDate))} al ${fmt(dayOf(req.endDate))} fue aprobada. El comprobante está en Mis trámites.` : 'Tu solicitud fue rechazada. Revisa el fundamento en Mis trámites.', link: '/colaborador/solicitudes', email: true });
    else if (!final) await this.notifyApprovers(req, typeName);
  }

  async respond(employeeId: string, id: string, comment: string, actor: Actor) {
    const text = comment?.trim() ?? '';
    if (text.length < 2) throw new BadRequestException('Escribe tu respuesta a la observación');
    await this.prisma.$transaction(async (tx) => {
      const req = await tx.absenceRequest.findFirst({ where: { id, employeeId } });
      if (!req) throw new NotFoundException('Solicitud no encontrada');
      if (req.status !== 'OBSERVADA') throw new ConflictException('La solicitud no tiene observaciones pendientes');
      await this.step(tx, id, req.currentStep, 'Respuesta del colaborador', 'RESPUESTA', text, actor);
      await tx.absenceRequest.update({ where: { id }, data: { status: 'ENVIADA' } });
      await this.audit.record({ channel: actor.channel, actorUserId: actor.userId, actorEmail: actor.email, employeeId, legalEntityId: req.legalEntityId, eventType: 'AUSENCIA_OBSERVACION_RESPONDIDA', entity: 'aus_solicitud', entityId: id, before: { status: 'OBSERVADA' }, after: { status: 'ENVIADA' } }, tx);
    });
    const req = await this.prisma.absenceRequest.findUniqueOrThrow({ where: { id } });
    const type = await this.prisma.absenceType.findUniqueOrThrow({ where: { code: req.typeCode } });
    await this.notifyApprovers(req, type.name);
    return this.detail(id);
  }

  async withdraw(employeeId: string, id: string, comment: string | undefined, actor: Actor) {
    await this.prisma.$transaction(async (tx) => {
      const req = await tx.absenceRequest.findFirst({ where: { id, employeeId } });
      if (!req) throw new NotFoundException('Solicitud no encontrada');
      if (!['ENVIADA', 'OBSERVADA'].includes(req.status)) throw new ConflictException('Solo puedes desistir de una solicitud que aún está en revisión');
      await this.step(tx, id, req.currentStep, 'Desistimiento del colaborador', 'DESISTIMIENTO', comment ?? null, actor);
      await tx.absenceRequest.update({ where: { id }, data: { status: 'DESISTIDA', currentStep: null, resolvedAt: new Date() } });
      await this.audit.record({ channel: actor.channel, actorUserId: actor.userId, actorEmail: actor.email, employeeId, legalEntityId: req.legalEntityId, eventType: 'AUSENCIA_DESISTIDA', entity: 'aus_solicitud', entityId: id, before: { status: req.status }, after: { status: 'DESISTIDA' } }, tx);
    });
    return this.detail(id);
  }

  /** Anulación de una solicitud aprobada que aún no comienza (RR.HH., con fundamento). */
  async annul(id: string, reason: string, actor: Actor) {
    const text = reason?.trim() ?? '';
    if (text.length < 5) throw new BadRequestException('Indica el fundamento de la anulación');
    if (!this.hasPermission(actor, 'vacations.review')) throw new ForbiddenException('Requiere el permiso vacations.review');
    const out = await this.prisma.$transaction(async (tx) => {
      const req = await tx.absenceRequest.findUnique({ where: { id } });
      if (!req) throw new NotFoundException('Solicitud no encontrada');
      await this.adminScope(actor, req.legalEntityId);
      if (req.status !== 'APROBADA') throw new ConflictException('Solo se anula una solicitud aprobada');
      if (dayOf(req.startDate) <= todayDay()) throw new ConflictException('La ausencia ya comenzó: no se anula (registre un ajuste con doble control si corresponde)');
      if (actor.userId === req.requestedByUserId || actor.employeeId === req.employeeId) throw new ForbiddenException('No puedes anular tu propia solicitud');
      if (await this.identity.same(actor, { userId: req.requestedByUserId, employeeId: req.employeeId })) throw new ForbiddenException('No puedes anular tu propia solicitud (misma persona, otra cuenta)');
      await this.step(tx, id, null, 'Anulación RR.HH.', 'ANULACION', text, actor);
      await tx.absenceRequest.update({ where: { id }, data: { status: 'ANULADA' } });
      const fresh = await tx.absenceRequest.findUniqueOrThrow({ where: { id } });
      const type = await tx.absenceType.findUniqueOrThrow({ where: { code: req.typeCode } });
      if (fresh.resolutionDocumentId) {
        const steps = await tx.absenceRequestStep.findMany({ where: { requestId: id }, orderBy: { createdAt: 'asc' } });
        await this.gd.addVersion(tx, fresh.resolutionDocumentId, { render: (ident) => this.resolutionPdf(ident, fresh, type.name, steps), mimeType: 'application/pdf', originalName: `${fresh.number}_resolucion.pdf`, origin: 'GENERADO', changeReason: `Anulación: ${text}` }, `Anulación: ${text}`, actor.email);
      }
      await this.audit.record({ channel: actor.channel, actorUserId: actor.userId, actorEmail: actor.email, employeeId: req.employeeId, legalEntityId: req.legalEntityId, eventType: 'AUSENCIA_ANULADA', entity: 'aus_solicitud', entityId: id, before: { status: 'APROBADA' }, after: { status: 'ANULADA' }, documentId: fresh.resolutionDocumentId, detail: { fundamento: text } }, tx);
      return { fresh, typeName: type.name };
    });
    const owner = await this.prisma.user.findFirst({ where: { employeeId: out.fresh.employeeId }, select: { id: true } });
    if (owner) await this.notifications.notify(this.prisma, { userId: owner.id, employeeId: out.fresh.employeeId, kind: 'SOLICITUD_ANULADA', title: `Solicitud ${out.fresh.number} anulada`, body: 'Recursos Humanos anuló una solicitud aprobada que aún no comenzaba. Revisa el fundamento en Mis trámites; los días vuelven a tu saldo.', link: '/colaborador/solicitudes', email: true });
    return this.detail(id);
  }

  // ── Documentos (evidencia electrónica en Gestión Documental) ──────────────────────────────────
  private async resolutionDocument(tx: Tx, req: Awaited<ReturnType<Tx['absenceRequest']['findUniqueOrThrow']>>, typeName: string, by: string) {
    const steps = await tx.absenceRequestStep.findMany({ where: { requestId: req.id }, orderBy: { createdAt: 'asc' } });
    const contract = await tx.contract.findUniqueOrThrow({ where: { id: req.contractId }, select: { laborRegimeId: true } });
    const doc = await this.gd.createWithVersion(tx, {
      employeeId: req.employeeId, legalEntityId: req.legalEntityId, laborRegimeId: contract.laborRegimeId, categoryId: 'gdcat_resolucion_ausencia',
      title: `Resolución ${req.number} · ${STATUS_LABEL[req.status]}`, sourceType: 'RESOLUCION_AUSENCIA', sourceId: req.id, contractId: req.contractId, isOfficial: true, status: 'VIGENTE',
    }, { render: (ident) => this.resolutionPdf(ident, req, typeName, steps), mimeType: 'application/pdf', originalName: `${req.number}_resolucion.pdf`, origin: 'GENERADO' }, by);
    await tx.absenceRequest.update({ where: { id: req.id }, data: { resolutionDocumentId: doc.document.id } });
    return doc.document.id;
  }

  private requestPdf(ident: Parameters<typeof identHeader>[0], req: { number: string; typeCode: string; startDate: Date; endDate: Date; businessDays: unknown; calendarDays: number; balanceBefore: unknown; balanceAfter: unknown; requiresSplitAgreement: boolean; comment: string | null; requestedByEmail: string; createdAt: Date; channel: string }, ctx: EmploymentContext, typeName: string, excluded: Array<{ date: Day; reason: string; name?: string }>, warnings: string[]) {
    const lines: Array<PdfLine | string> = [
      { text: `Empleador: ${ctx.legalEntity.legalName ?? ctx.legalEntity.name}${ctx.legalEntity.rut ? ` · RUT ${ctx.legalEntity.rut}` : ''}` },
      `Trabajador: ${ctx.employee.fullName}${ctx.employee.rut ? ` · RUT ${ctx.employee.rut}` : ''}`,
      `Contrato: ${ctx.contract.number} (${ctx.contract.typeName}) · ingreso de referencia ${fmt(ctx.referenceDate)}`,
      { text: `Solicitud ${req.number}`, bold: true, gap: 10 },
      `Tipo: ${typeName} (${req.typeCode})`,
      `Período: ${fmt(dayOf(req.startDate))} al ${fmt(dayOf(req.endDate))}`,
      `Días hábiles: ${Number(req.businessDays)} · días corridos: ${req.calendarDays}`,
      ...(req.balanceBefore !== null ? [`Saldo disponible antes: ${Number(req.balanceBefore)} · saldo resultante: ${Number(req.balanceAfter)}`] : []),
      ...(req.requiresSplitAgreement ? ['Fraccionamiento: requiere acuerdo de las partes (art. 70 del Código del Trabajo)'] : []),
      ...(excluded.length ? [{ text: 'Días no hábiles comprendidos:', gap: 6 }, ...excluded.map((e) => `  ${fmt(e.date)} ${e.reason === 'FERIADO' ? `feriado: ${e.name}` : e.reason.toLowerCase()}`)] : []),
      ...(req.comment ? [{ text: `Comentario del trabajador: ${req.comment}`, gap: 6 }] : []),
      ...(warnings.length ? [{ text: 'Avisos informados al trabajador:', gap: 6 }, ...warnings.map((w) => `  - ${w}`)] : []),
      { text: `Presentada el ${req.createdAt.toISOString().slice(0, 19).replace('T', ' ')} UTC por ${req.requestedByEmail} (canal ${req.channel}).`, gap: 10 },
      'Este comprobante electrónico se conserva en el expediente digital del trabajador con su huella SHA-256.',
    ];
    return buildPdf({ title: 'SOLICITUD DE FERIADO, DESCANSO O PERMISO', header: identHeader(ident, req.number), lines, footer: `GPR · ${req.number} · documento generado automáticamente` });
  }

  private resolutionPdf(ident: Parameters<typeof identHeader>[0], req: { number: string; typeCode: string; status: string; startDate: Date; endDate: Date; businessDays: unknown; imputation: unknown; resolvedAt: Date | null }, typeName: string, steps: Array<{ action: string; stepLabel: string | null; actorEmail: string; createdAt: Date; comment: string | null }>) {
    const imp = req.imputation as { partes?: Array<{ bucket: string; annuality: number | null; days: number; anticipated: boolean }> } | null;
    const lines: Array<PdfLine | string> = [
      { text: `Solicitud ${req.number} · ${typeName}`, bold: true },
      `Período: ${fmt(dayOf(req.startDate))} al ${fmt(dayOf(req.endDate))} · ${Number(req.businessDays)} días hábiles`,
      { text: `Estado: ${STATUS_LABEL[req.status] ?? req.status}`, bold: true, gap: 6 },
      ...(imp?.partes?.length ? [{ text: 'Imputación del feriado:', gap: 6 }, ...imp.partes.map((p) => `  ${p.anticipated ? 'Días anticipados' : p.bucket === 'SALDO_INICIAL_Y_AJUSTES' ? 'Saldo inicial y ajustes' : `Anualidad ${p.annuality} (${p.bucket === 'PROGRESIVO' ? 'progresivo' : 'base'})`}: ${p.days} días`)] : []),
      { text: 'Cadena de actuaciones:', gap: 8, bold: true },
      ...steps.map((s) => `  ${s.createdAt.toISOString().slice(0, 16).replace('T', ' ')} UTC · ${s.stepLabel ?? ''} · ${s.action} · ${s.actorEmail}${s.comment ? ` · «${s.comment}»` : ''}`),
      { text: 'Resolución electrónica registrada en GPR; su huella SHA-256 queda en el expediente digital.', gap: 10 },
    ];
    return buildPdf({ title: 'RESOLUCIÓN DE SOLICITUD DE AUSENCIA', header: identHeader(ident, req.number), lines, footer: `GPR · ${req.number}` });
  }

  // ── Consultas ───────────────────────────────────────────────────────────────────────────────
  async detail(id: string) {
    const req = await this.prisma.absenceRequest.findUnique({ where: { id } });
    if (!req) throw new NotFoundException('Solicitud no encontrada');
    const [steps, type, circuitSteps, employee] = await Promise.all([
      this.prisma.absenceRequestStep.findMany({ where: { requestId: id }, orderBy: { createdAt: 'asc' } }),
      this.prisma.absenceType.findUnique({ where: { code: req.typeCode } }),
      this.prisma.absenceCircuitStep.findMany({ where: { circuitId: req.circuitId }, orderBy: { stepOrder: 'asc' } }),
      this.prisma.employee.findUnique({ where: { id: req.employeeId }, select: { firstName: true, lastName: true, secondLastName: true, rut: true } }),
    ]);
    const docs = await this.prisma.employeeDocument.findMany({ where: { id: { in: [req.documentId, req.resolutionDocumentId].filter((x): x is string => !!x) } }, select: { id: true, number: true, title: true, currentVersionNumber: true, versions: { select: { versionNumber: true, sha256: true }, orderBy: { versionNumber: 'desc' }, take: 1 } } });
    const { calendarSnapshot, idempotencyKey: _k, ...rest } = req;
    return {
      ...rest, businessDays: Number(req.businessDays), balanceBefore: req.balanceBefore === null ? null : Number(req.balanceBefore), balanceAfter: req.balanceAfter === null ? null : Number(req.balanceAfter),
      startDate: dayOf(req.startDate), endDate: dayOf(req.endDate), statusLabel: STATUS_LABEL[req.status] ?? req.status,
      typeName: type?.name ?? req.typeCode, employeeName: employee ? [employee.firstName, employee.lastName, employee.secondLastName].filter(Boolean).join(' ') : null, employeeRut: employee?.rut ?? null,
      excluded: (calendarSnapshot as { excluded?: unknown[] })?.excluded ?? [],
      currentStepLabel: circuitSteps.find((s) => s.stepOrder === req.currentStep)?.label ?? null,
      circuit: circuitSteps.map((s) => ({ order: s.stepOrder, label: s.label, type: s.approverType })),
      steps: steps.map((s) => ({ order: s.stepOrder, label: s.stepLabel, action: s.action, comment: s.comment, actorEmail: s.actorEmail, channel: s.channel, at: s.createdAt })),
      documents: docs.map((d) => ({ id: d.id, number: d.number, title: d.title, version: d.currentVersionNumber, sha256: d.versions[0]?.sha256 ?? null, kind: d.id === req.documentId ? 'SOLICITUD' : 'RESOLUCION' })),
    };
  }

  async mine(employeeId: string) {
    const rows = await this.prisma.absenceRequest.findMany({ where: { employeeId }, orderBy: { createdAt: 'desc' }, select: { id: true } });
    return Promise.all(rows.map((r) => this.detail(r.id)));
  }

  async mineOne(employeeId: string, id: string) {
    const r = await this.prisma.absenceRequest.findFirst({ where: { id, employeeId }, select: { id: true } });
    if (!r) throw new NotFoundException('Solicitud no encontrada');
    return this.detail(id);
  }

  /** Solicitudes en la etapa de jefatura cuya jefatura directa es el usuario del portal. */
  async team(managerEmployeeId: string) {
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT s.id FROM "aus_solicitud" s
      JOIN "aus_circuito_paso" st ON st."circuitId" = s."circuitId" AND st."stepOrder" = s."currentStep" AND st."approverType" = 'JEFATURA_DIRECTA'
      JOIN "Contract" c ON c.id = s."contractId" JOIN "Position" p ON p.id = c."positionId"
      JOIN "CostCenter" cc ON cc.id = COALESCE(c."costCenterId", p."costCenterId")
      WHERE s.status = 'ENVIADA' AND cc."managerEmployeeId" = ${managerEmployeeId} AND s."employeeId" <> ${managerEmployeeId}
      ORDER BY s."createdAt" ASC`;
    return Promise.all(rows.map((r) => this.detail(r.id)));
  }

  async adminList(actor: Actor, q: { status?: string; legalEntityId?: string; employeeId?: string }) {
    const scope = actor.role === 'ADMIN' ? [] : (await this.prisma.userLegalEntityScope.findMany({ where: { userId: actor.userId }, select: { legalEntityId: true } })).map((s) => s.legalEntityId);
    const rows = await this.prisma.absenceRequest.findMany({
      where: { ...(q.status ? { status: q.status } : {}), ...(q.employeeId ? { employeeId: q.employeeId } : {}), ...(q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}), ...(scope.length ? { legalEntityId: { in: scope } } : {}) },
      orderBy: { createdAt: 'desc' }, take: 300, select: { id: true },
    });
    return Promise.all(rows.map((r) => this.detail(r.id)));
  }

  async adminDetail(actor: Actor, id: string) {
    const req = await this.prisma.absenceRequest.findUnique({ where: { id }, select: { legalEntityId: true } });
    if (!req) throw new NotFoundException('Solicitud no encontrada');
    await this.adminScope(actor, req.legalEntityId);
    return this.detail(id);
  }

  /** Feriado colectivo (art. 76): aplicado tras doble control; quienes no tengan derecho suficiente quedan con días anticipados. */
  async applyCollective(tx: Tx, proposal: { id: string; legalEntityId: string; payload: unknown; proposedBy: string }, approver: Actor) {
    const p = proposal.payload as { startDate: string; endDate: string };
    const start = VacationService.day(p.startDate, 'Fecha inicial'), end = VacationService.day(p.endDate, 'Fecha final');
    const holidays = await this.vac.holidays(start, end);
    const counted = countBusinessDays(start, end, holidays);
    if (counted.businessDays < 15) throw new BadRequestException('El feriado colectivo debe comprender al menos quince días hábiles (art. 76)');
    const { circuit } = await this.circuitFor(proposal.legalEntityId, 'FERIADO_COLECTIVO');
    const contracts = await tx.contract.findMany({ where: { legalEntityId: proposal.legalEntityId, isActive: true, startDate: { lte: new Date(`${start}T00:00:00Z`) }, laborRegime: { code: 'CODIGO_TRABAJO' } }, select: { id: true, employeeId: true, endDate: true, laborRegimeId: true } });
    const applied: string[] = [];
    const skipped: Array<{ employeeId: string; reason: string }> = [];
    for (const c of contracts) {
      if (c.endDate && dayOf(c.endDate) < end && dayOf(c.endDate) < '9000-01-01') { skipped.push({ employeeId: c.employeeId, reason: 'Contrato termina antes del fin del feriado colectivo' }); continue; }
      const clash = await tx.absenceRequest.findFirst({ where: { employeeId: c.employeeId, status: { in: ['ENVIADA', 'OBSERVADA', 'APROBADA'] }, startDate: { lte: new Date(`${end}T00:00:00Z`) }, endDate: { gte: new Date(`${start}T00:00:00Z`) } }, select: { number: true } });
      if (clash) { skipped.push({ employeeId: c.employeeId, reason: `Superposición con ${clash.number}` }); continue; }
      const ctx = await this.vac.context(c.employeeId, proposal.legalEntityId);
      const { balance } = await this.vac.vacationBalance(ctx);
      const number = await this.nextNumber(tx);
      const id = randomUUID();
      const anticipated = round2(Math.max(counted.businessDays - Math.max(balance.available, 0), 0));
      const req = await tx.absenceRequest.create({ data: {
        id, number, employeeId: c.employeeId, legalEntityId: proposal.legalEntityId, contractId: c.id, typeCode: 'FERIADO_COLECTIVO', startDate: new Date(`${start}T00:00:00Z`), endDate: new Date(`${end}T00:00:00Z`),
        businessDays: counted.businessDays, calendarDays: counted.calendarDays, balanceBefore: balance.available, balanceAfter: round2(balance.available - counted.businessDays), status: 'ENVIADA', circuitId: circuit.id,
        channel: 'ADMIN', requestedByUserId: null, requestedByEmail: proposal.proposedBy, calendarSnapshot: { holidays, excluded: counted.excluded, propuesta: proposal.id } as unknown as Prisma.InputJsonValue,
      } });
      await this.step(tx, id, null, 'Feriado colectivo (art. 76)', 'ENVIO', `Propuesta ${proposal.id}`, { channel: 'ADMIN', userId: '', email: proposal.proposedBy, employeeId: null });
      await this.step(tx, id, null, 'Aprobación del feriado colectivo', 'APROBACION', anticipated ? `${anticipated} días se entienden anticipados` : null, approver);
      await tx.absenceRequest.update({ where: { id }, data: { status: 'APROBADA', currentStep: null, resolvedAt: new Date(), imputation: { tipo: 'FERIADO_COLECTIVO', anticipados: anticipated } as Prisma.InputJsonValue } });
      await this.resolutionDocument(tx, await tx.absenceRequest.findUniqueOrThrow({ where: { id } }), 'Feriado colectivo', approver.email);
      applied.push(req.number);
    }
    return { applied, skipped, businessDays: counted.businessDays };
  }
}

export { addDays };
