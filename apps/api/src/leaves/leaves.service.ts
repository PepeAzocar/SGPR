import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import type { Leave, Prisma } from '../generated/prisma/client.js';
import { CreateLeafDto } from './dto/create-leaf.dto.js';
import { UpdateLeafDto } from './dto/update-leaf.dto.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';

type Decision = 'APPROVED' | 'REJECTED';

@Injectable()
export class LeavesService {
  constructor(
    private prisma: PrismaService,
    private outbox: IntegrationOutboxService,
  ) {}

  /**
   * CD-001: las licencias médicas alimentan la Clase de Datos LIC. Todo cambio de una
   * licencia médica (antes o después del cambio) genera su evento de integración.
   */
  emit(tx: Prisma.TransactionClient, row: Leave, operation: 'CREATE' | 'UPDATE' | 'DELETE', before?: Leave) {
    if (row.type !== 'SICK_LEAVE' && before?.type !== 'SICK_LEAVE') return Promise.resolve(0);
    const from = before && before.startDate < row.startDate ? before.startDate : row.startDate;
    const to = before && before.endDate > row.endDate ? before.endDate : row.endDate;
    return this.outbox.record(tx, { aggregateId: row.employeeId, sourceType: 'LEAVE', sourceTable: 'Leave', sourceId: row.id, operation, effectiveFrom: from, effectiveTo: to, version: row.updatedAt, payload: { status: row.status } });
  }

  /** LM-2b: la ausencia vinculada a una licencia médica solo se gestiona desde Licencias Médicas. */
  private async assertNotLinked(id: string) {
    const ml = await this.prisma.medicalLeave.findUnique({ where: { leaveId: id }, select: { leaveNumber: true } });
    if (ml) throw new BadRequestException(`Ausencia vinculada a la licencia médica ${ml.leaveNumber}: gestiónela desde Licencias Médicas`);
  }

  private async write(id: string, data: Prisma.LeaveUpdateInput) {
    await this.assertNotLinked(id);
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.leave.findUniqueOrThrow({ where: { id } });
      const after = await tx.leave.update({ where: { id }, data });
      await this.emit(tx, after, 'UPDATE', before);
      return after;
    });
  }

  create(dto: CreateLeafDto) {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.leave.create({ data: dto });
      await this.emit(tx, created, 'CREATE');
      return created;
    });
  }

  findAll() { return this.prisma.leave.findMany({ include: { employee: true }, orderBy: { startDate: 'desc' } }); }

  async findOne(id: string) {
    const leave = await this.prisma.leave.findUnique({ where: { id }, include: { employee: true } });
    if (!leave) throw new NotFoundException('Ausencia no encontrada');
    return leave;
  }

  private async responsibleManager(employeeId: string): Promise<string | null> {
    const rows = await this.prisma.$queryRaw<Array<{ managerEmployeeId: string | null }>>`
      SELECT cc."managerEmployeeId" AS "managerEmployeeId"
      FROM "Contract" c
      JOIN "Position" p ON p.id=c."positionId"
      LEFT JOIN "CostCenter" cc ON cc.id=p."costCenterId"
      WHERE c."employeeId"=${employeeId} AND c."isActive"=true
        AND c."startDate" <= CURRENT_TIMESTAMP
        AND (c."endDate" IS NULL OR c."endDate" >= CURRENT_TIMESTAMP)
      ORDER BY c."startDate" DESC LIMIT 1
    `;
    return rows[0]?.managerEmployeeId ?? null;
  }

  async findTeamRequests(user: AuthenticatedUser) {
    if (!user.employeeId) throw new ForbiddenException('El usuario no está vinculado a un colaborador');
    return this.prisma.$queryRaw<Array<Record<string, unknown>>>`
      SELECT l.*, e."firstName", e."lastName", e."secondLastName",
             (SELECT a.decision FROM "RequestReviewAudit" a WHERE a."leaveId"=l.id AND a.stage='MANAGER'
              ORDER BY a."createdAt" DESC LIMIT 1) AS "managerDecision"
      FROM "Leave" l
      JOIN "Employee" e ON e.id=l."employeeId"
      JOIN "Contract" c ON c."employeeId"=e.id AND c."isActive"=true
      JOIN "Position" p ON p.id=c."positionId"
      JOIN "CostCenter" cc ON cc.id=p."costCenterId"
      WHERE cc."managerEmployeeId"=${user.employeeId} AND e.id<>${user.employeeId}
        AND c."startDate" <= CURRENT_TIMESTAMP
        AND (c."endDate" IS NULL OR c."endDate" >= CURRENT_TIMESTAMP)
      ORDER BY l."createdAt" DESC
    `;
  }

  private async audit(leaveId: string, stage: 'MANAGER' | 'HR', decision: Decision, user: AuthenticatedUser, comment?: string) {
    await this.prisma.$executeRaw`
      INSERT INTO "RequestReviewAudit" ("id","leaveId","stage","decision","reviewerUserId","reviewerEmployeeId","comment","createdAt")
      VALUES (${randomUUID()},${leaveId},${stage},${decision},${user.userId},${user.employeeId},${comment ?? null},CURRENT_TIMESTAMP)
    `;
  }

  async managerReview(id: string, status: Decision, user: AuthenticatedUser, comment?: string) {
    const leave = await this.findOne(id);
    if (leave.status !== 'PENDING') throw new BadRequestException('La solicitud ya fue resuelta');
    if (!user.employeeId) throw new ForbiddenException('El usuario no está vinculado a un colaborador');
    const managerId = await this.responsibleManager(leave.employeeId);
    if (!managerId || managerId !== user.employeeId) throw new ForbiddenException('La solicitud no pertenece al ámbito de esta jefatura');
    const prior = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "RequestReviewAudit" WHERE "leaveId"=${id} AND stage='MANAGER' LIMIT 1
    `;
    if (prior.length) throw new BadRequestException('La jefatura ya resolvió esta solicitud');
    await this.audit(id, 'MANAGER', status, user, comment);
    if (status === 'REJECTED') return this.write(id, { status: 'REJECTED' });
    return this.findOne(id);
  }

  async review(id: string, status: Decision, user: AuthenticatedUser, comment?: string) {
    const leave = await this.findOne(id);
    if (leave.status !== 'PENDING') throw new BadRequestException('Solo una solicitud pendiente puede ser aprobada o rechazada');
    const managerId = await this.responsibleManager(leave.employeeId);
    if (managerId) {
      const managerDecision = await this.prisma.$queryRaw<Array<{ decision: string }>>`
        SELECT decision FROM "RequestReviewAudit" WHERE "leaveId"=${id} AND stage='MANAGER' ORDER BY "createdAt" DESC LIMIT 1
      `;
      if (!managerDecision.length) throw new BadRequestException('La solicitud requiere revisión previa de su jefatura');
      if (managerDecision[0].decision !== 'APPROVED') throw new BadRequestException('La solicitud fue rechazada por la jefatura');
    }
    await this.audit(id, 'HR', status, user, comment);
    return this.write(id, { status });
  }

  async reviewHistory(id: string) {
    await this.findOne(id);
    return this.prisma.$queryRaw<Array<Record<string, unknown>>>`
      SELECT a.*, u.email AS "reviewerEmail"
      FROM "RequestReviewAudit" a JOIN "User" u ON u.id=a."reviewerUserId"
      WHERE a."leaveId"=${id} ORDER BY a."createdAt" ASC
    `;
  }

  async update(id: string, dto: UpdateLeafDto) { await this.findOne(id); return this.write(id, dto); }
  async remove(id: string) {
    await this.findOne(id);
    await this.assertNotLinked(id);
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.leave.findUniqueOrThrow({ where: { id } });
      await this.emit(tx, before, 'DELETE');
      return tx.leave.delete({ where: { id } });
    });
  }
}
