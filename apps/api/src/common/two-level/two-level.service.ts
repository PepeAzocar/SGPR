import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import type { AuthenticatedUser } from '../../auth/jwt.strategy.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { IdentityService, type IdentityRef } from '../identity/identity.service.js';
import { hasEffectivePermission } from '../security/approval-permissions.js';

export type SubjectType = 'LOTE_BANCO' | 'PAGO_EXTRA' | 'DECLARACION' | 'HON_EXTRA' | 'APS_MATRIZ_CARRERA' | 'APS_ESCALA_SUELDOS';
export interface TwoLevelSubject { type: SubjectType; id: string; cycle: number; level: 1 | 2; permission: string; requesters: IdentityRef[]; employeeIds: string[] }

/** Dos niveles con personas distintas (por RUN), distintas de quien generó y de los beneficiarios. ADMIN no tiene excepción. */
@Injectable()
export class TwoLevelApprovalService {
  constructor(private readonly prisma: PrismaService, private readonly identity: IdentityService) {}

  async history(type: SubjectType, id: string) {
    return this.prisma.twoLevelApproval.findMany({ where: { subjectType: type, subjectId: id }, orderBy: [{ cycle: 'asc' }, { level: 'asc' }] });
  }

  async reasons(s: TwoLevelSubject, user: AuthenticatedUser): Promise<string[]> {
    const out: string[] = [];
    if (!hasEffectivePermission(user, s.permission)) out.push(`Requiere el permiso ${s.permission}`);
    const me = await this.identity.resolve({ userId: user.userId, email: user.email, employeeId: user.employeeId });
    if (!me.ruts.size) out.push('Su cuenta no tiene identidad (RUN) registrada');
    for (const r of s.requesters) if (await this.identity.same({ userId: user.userId, email: user.email, employeeId: user.employeeId }, r)) { out.push('Usted generó o solicitó este registro'); break; }
    const prior = await this.prisma.twoLevelApproval.findMany({ where: { subjectType: s.type, subjectId: s.id, cycle: s.cycle } });
    if (prior.some((p) => me.userIds.has(p.userId))) out.push('Usted ya decidió otro nivel');
    try { await this.identity.assertNotOwnEmployees({ userId: user.userId, email: user.email, employeeId: user.employeeId }, s.employeeIds, 'x'); } catch { out.push('Usted es beneficiario de este registro'); }
    return out;
  }

  /** Registra la decisión dentro de la transacción del cambio de estado. Valida antes de abrirla con `assert`. */
  async assert(s: TwoLevelSubject, user: AuthenticatedUser, decision: 'APROBAR' | 'RECHAZAR', comment?: string) {
    const reasons = await this.reasons(s, user);
    if (reasons.length) throw new ForbiddenException(`Segregación de funciones: ${reasons.join('; ')}`);
    if (decision === 'RECHAZAR' && (comment ?? '').trim().length < 10) throw new BadRequestException('El rechazo requiere un motivo (mínimo 10 caracteres)');
    const taken = await this.prisma.twoLevelApproval.findFirst({ where: { subjectType: s.type, subjectId: s.id, cycle: s.cycle, level: s.level } });
    if (taken) throw new ConflictException('Este nivel ya fue decidido');
  }

  /** Dos decisiones simultáneas: la base conserva una y la otra recibe un conflicto, no un error interno. */
  async record(tx: Prisma.TransactionClient, s: TwoLevelSubject, user: AuthenticatedUser, decision: 'APROBAR' | 'RECHAZAR', comment?: string) {
    return tx.twoLevelApproval.create({ data: { id: randomUUID(), subjectType: s.type, subjectId: s.id, cycle: s.cycle, level: s.level, decision: decision === 'APROBAR' ? 'APROBADA' : 'RECHAZADA', comment: comment?.trim() || null, userId: user.userId, userEmail: user.email } }).catch((err: { code?: string }) => { if (err.code === 'P2002') throw new ConflictException('Este nivel ya fue decidido'); throw err; });
  }
}
