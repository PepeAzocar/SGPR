import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { AuthenticatedUser } from '../../auth/jwt.strategy.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { PortalUser } from '../security/portal-session.guard.js';
import { PortalAuditService } from './portal-audit.service.js';

/** Vigencia de una sesión de asistencia (minutos). */
export const ASSIST_MINUTES = Number(process.env.PORTAL_ASSIST_MINUTES ?? 30);
export const ASSIST_PERMISSION = 'portal.assist';

type StartDetail = { motivo: string; expiraEn: string; ip?: string | null; userAgent?: string | null; colaborador: string };

/**
 * Modo asistencia del Portal del Colaborador (solo lectura).
 *
 * Un operador autorizado (permiso portal.assist) abre una sesión de asistencia sobre un colaborador
 * indicando el motivo. La sesión no tiene tabla propia: se registra como evento ASISTENCIA_INICIO en
 * la bitácora encadenada e inmutable del portal (col_auditoria) y termina con ASISTENCIA_FIN o al
 * expirar. Cada consulta hecha en asistencia queda en la misma bitácora con el operador como actor.
 *
 * Límites: no hay operaciones de escritura, no se exponen credenciales, sesiones, MFA ni
 * notificaciones del colaborador, y el operador solo puede atender colaboradores cuyos contratos
 * estén todos dentro de su alcance por empresa (UserLegalEntityScope).
 */
@Injectable()
export class PortalAssistService {
  constructor(private readonly prisma: PrismaService, private readonly audit: PortalAuditService) {}

  /** Empresas del operador (null = sin restricción: administradores o usuarios sin alcance definido). */
  private async scope(user: AuthenticatedUser): Promise<string[] | null> {
    if (user.role === 'ADMIN') return null;
    const rows = await this.prisma.userLegalEntityScope.findMany({ where: { userId: user.userId }, select: { legalEntityId: true } });
    return rows.length ? rows.map((r) => r.legalEntityId) : null;
  }

  /** Colaboradores atendibles: con contrato y todos sus contratos dentro del alcance del operador. */
  async searchEmployees(user: AuthenticatedUser, q: string) {
    const term = (q ?? '').trim();
    if (term.length < 2) return [];
    const scope = await this.scope(user);
    const digits = term.replace(/[^\dkK]/g, '');
    const rows = await this.prisma.employee.findMany({
      where: {
        contracts: { some: scope ? { legalEntityId: { in: scope } } : {} },
        ...(scope ? { NOT: { contracts: { some: { legalEntityId: { notIn: scope } } } } } : {}),
        OR: [
          { firstName: { contains: term, mode: 'insensitive' } }, { lastName: { contains: term, mode: 'insensitive' } }, { secondLastName: { contains: term, mode: 'insensitive' } },
          ...(digits.length >= 3 ? [{ rut: { contains: digits } }] : []), { rut: { contains: term } },
        ],
      },
      select: { id: true, rut: true, firstName: true, lastName: true, secondLastName: true, contracts: { select: { legalEntity: { select: { name: true } } }, distinct: ['legalEntityId'] } },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }], take: 20,
    });
    return rows
      .filter((r) => r.id !== user.employeeId)
      .map((r) => ({ id: r.id, rut: r.rut, name: [r.firstName, r.lastName, r.secondLastName].filter(Boolean).join(' '), companies: r.contracts.map((c) => c.legalEntity.name) }));
  }

  private async assertAttendable(user: AuthenticatedUser, employeeId: string) {
    if (user.employeeId && user.employeeId === employeeId) throw new ForbiddenException('No puedes abrir una asistencia sobre tu propio registro: usa tu Portal del Colaborador');
    const contracts = await this.prisma.contract.findMany({ where: { employeeId }, select: { legalEntityId: true }, distinct: ['legalEntityId'] });
    if (!contracts.length) throw new NotFoundException('Colaborador no encontrado o sin contratos registrados');
    const scope = await this.scope(user);
    if (scope && contracts.some((c) => !scope.includes(c.legalEntityId))) throw new ForbiddenException('El colaborador tiene contratos con empresas fuera de tu alcance');
    return contracts.map((c) => c.legalEntityId);
  }

  async start(user: AuthenticatedUser, employeeId: string, reason: string, client: { ip: string | null; userAgent: string | null }) {
    const motivo = (reason ?? '').trim();
    if (motivo.length < 10 || motivo.length > 300) throw new BadRequestException('Indica el motivo de la consulta (entre 10 y 300 caracteres, sin datos de salud)');
    const les = await this.assertAttendable(user, employeeId);
    const e = await this.prisma.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { rut: true, firstName: true, lastName: true, secondLastName: true } });
    const id = randomUUID();
    const expiresAt = new Date(Date.now() + ASSIST_MINUTES * 60_000);
    const name = [e.firstName, e.lastName, e.secondLastName].filter(Boolean).join(' ');
    const detail: StartDetail = { motivo, expiraEn: expiresAt.toISOString(), ip: client.ip, userAgent: client.userAgent, colaborador: name };
    await this.audit.record({ channel: 'ADMIN', actorUserId: user.userId, actorEmail: user.email, employeeId, legalEntityId: les.length === 1 ? les[0] : null, eventType: 'ASISTENCIA_INICIO', entity: 'asistencia', entityId: id, detail });
    return { id, employee: { id: employeeId, name, rut: e.rut }, reason: motivo, operator: user.email, startedAt: new Date().toISOString(), expiresAt: expiresAt.toISOString(), readOnly: true };
  }

  private async startEvent(id: string) {
    return this.prisma.portalAudit.findFirst({ where: { eventType: 'ASISTENCIA_INICIO', entity: 'asistencia', entityId: id } });
  }

  /** Valida la sesión de asistencia y entrega el contexto de solo lectura del colaborador atendido. */
  async resolve(user: AuthenticatedUser, id: string): Promise<PortalUser & { assist: NonNullable<PortalUser['assist']> } & { expiresAt: string; employeeName: string; rut: string | null }> {
    if (!/^[0-9a-f-]{36}$/i.test(id ?? '')) throw new NotFoundException('Sesión de asistencia no encontrada');
    const ev = await this.startEvent(id);
    if (!ev || ev.actorUserId !== user.userId || !ev.employeeId) throw new NotFoundException('Sesión de asistencia no encontrada');
    const d = ev.detail as StartDetail;
    if (new Date(d.expiraEn).getTime() <= Date.now()) throw new ForbiddenException('La sesión de asistencia expiró. Abre una nueva indicando el motivo');
    const ended = await this.prisma.portalAudit.count({ where: { eventType: 'ASISTENCIA_FIN', entity: 'asistencia', entityId: id } });
    if (ended) throw new ForbiddenException('La sesión de asistencia ya fue cerrada');
    const les = await this.assertAttendable(user, ev.employeeId);
    const account = await this.prisma.user.findFirst({ where: { employeeId: ev.employeeId }, select: { id: true, email: true } });
    const emp = await this.prisma.employee.findUniqueOrThrow({ where: { id: ev.employeeId }, select: { rut: true } });
    return {
      sessionId: `asistencia:${id}`, userId: account?.id ?? '', email: account?.email ?? '', employeeId: ev.employeeId, legalEntityIds: les, mfaEnabled: false,
      assist: { id, operatorUserId: user.userId, operatorEmail: user.email, reason: d.motivo }, expiresAt: d.expiraEn, employeeName: d.colaborador, rut: emp.rut,
    };
  }

  async end(user: AuthenticatedUser, id: string) {
    const ev = await this.startEvent(id);
    if (!ev || ev.actorUserId !== user.userId) throw new NotFoundException('Sesión de asistencia no encontrada');
    const ended = await this.prisma.portalAudit.count({ where: { eventType: 'ASISTENCIA_FIN', entity: 'asistencia', entityId: id } });
    if (!ended) await this.audit.record({ channel: 'ADMIN', actorUserId: user.userId, actorEmail: user.email, employeeId: ev.employeeId, eventType: 'ASISTENCIA_FIN', entity: 'asistencia', entityId: id, detail: { modo: 'ASISTENCIA', asistenciaId: id } });
    return { ok: true };
  }

  /** Historial de asistencias: las propias (los administradores ven todas). Incluye cuántas consultas se hicieron. */
  async history(user: AuthenticatedUser) {
    const starts = await this.prisma.portalAudit.findMany({ where: { eventType: 'ASISTENCIA_INICIO', ...(user.role === 'ADMIN' ? {} : { actorUserId: user.userId }) }, orderBy: { id: 'desc' }, take: 50 });
    const ids = starts.map((s) => s.entityId!).filter(Boolean);
    const [ends, uses] = await Promise.all([
      this.prisma.portalAudit.findMany({ where: { eventType: 'ASISTENCIA_FIN', entityId: { in: ids } }, select: { entityId: true, occurredAt: true } }),
      this.prisma.$queryRaw<Array<{ id: string; n: bigint }>>`SELECT detail->>'asistenciaId' AS id, COUNT(*) AS n FROM col_auditoria WHERE detail->>'modo' = 'ASISTENCIA' AND "eventType" NOT IN ('ASISTENCIA_INICIO','ASISTENCIA_FIN') AND detail->>'asistenciaId' = ANY(${ids}) GROUP BY 1`,
    ]);
    return starts.map((s) => {
      const d = s.detail as StartDetail;
      const end = ends.find((e) => e.entityId === s.entityId);
      return { id: s.entityId, operator: s.actorEmail, employeeId: s.employeeId, employeeName: d.colaborador, reason: d.motivo, startedAt: s.occurredAt, expiresAt: d.expiraEn, endedAt: end?.occurredAt ?? null, active: !end && new Date(d.expiraEn) > new Date(), queries: Number(uses.find((u) => u.id === s.entityId)?.n ?? 0) };
    });
  }
}
