import type { PrismaService } from '../../prisma/prisma.service.js';
import type { PortalUser } from '../security/portal-session.guard.js';
import type { AbsenceRequestsService } from './absence-requests.service.js';
import type { CertificatesService } from './certificates.service.js';
import type { PortalNotificationsService } from './notifications.service.js';
import type { VacationService } from './vacation.service.js';

/**
 * Inicio del portal, compartido por el Portal Público y el modo asistencia del Portal Local.
 * En asistencia no se leen las notificaciones personales del colaborador.
 */
export async function buildHome(d: { prisma: PrismaService; vac: VacationService; absences: AbsenceRequestsService; certs: CertificatesService; notifications: PortalNotificationsService }, p: PortalUser) {
  const summary = await d.vac.summary(p.employeeId);
  const [requests, certificates, notifications, payslips, companies, isManager] = await Promise.all([
    d.absences.mine(p.employeeId),
    d.certs.list(p.employeeId),
    p.assist || !p.userId ? Promise.resolve([]) : d.notifications.list(p.userId),
    d.prisma.payrollResult.findMany({ where: { employeeId: p.employeeId, isCurrent: true, status: 'FINAL', isBlocked: false }, include: { payrollPeriod: { select: { year: true, month: true } } }, orderBy: [{ payrollPeriod: { year: 'desc' } }, { payrollPeriod: { month: 'desc' } }], take: 3 }),
    d.prisma.legalEntity.findMany({ where: { id: { in: p.legalEntityIds } }, select: { id: true, name: true } }),
    d.prisma.costCenter.count({ where: { managerEmployeeId: p.employeeId } }),
  ]);
  const recentLeaves = await d.prisma.medicalLeave.findMany({ where: { employeeId: p.employeeId }, select: { id: true, leaveNumber: true, startDate: true, endDate: true, days: true, adminStatus: true }, orderBy: { startDate: 'desc' }, take: 3 });
  return {
    ...summary, companies,
    pendingRequests: requests.filter((r) => ['ENVIADA', 'OBSERVADA'].includes(r.status)),
    recentRequests: requests.slice(0, 5),
    certificates: certificates.slice(0, 5),
    unreadNotifications: (notifications as Array<{ readAt: Date | null }>).filter((n) => !n.readAt).length,
    notifications: notifications.slice(0, 5),
    payslips: payslips.map((r) => ({ id: r.id, period: `${r.payrollPeriod.year}-${String(r.payrollPeriod.month).padStart(2, '0')}`, type: r.resultType, netAmount: Number(r.netAmount) })),
    // En asistencia no se ofrece la bandeja de jefatura (no se decide nada en nombre del colaborador).
    isManager: !p.assist && isManager > 0,
    recentLeaves: recentLeaves.map((l) => ({ id: l.id, number: l.leaveNumber, startDate: l.startDate.toISOString().slice(0, 10), endDate: l.endDate.toISOString().slice(0, 10), days: l.days, status: l.adminStatus })),
  };
}
