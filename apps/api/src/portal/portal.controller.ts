import { Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Query, Req, Res, UseGuards, ConflictException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../common/decorators/public.decorator.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { readStoredFile, sha256Of } from '../medical-leaves/private-storage.js';
import { AllowMfaPending, CurrentPortalUser, PortalSessionGuard, type PortalUser } from './security/portal-session.guard.js';
import { limiters } from './security/rate-limit.js';
import { portalConfig } from './portal-config.js';
import { PortalAuthService, type ClientInfo, type NewSession } from './services/portal-auth.service.js';
import { AbsenceRequestsService, type Actor } from './services/absence-requests.service.js';
import { VacationService, todayDay } from './services/vacation.service.js';
import { CompensatoryService } from './services/compensatory.service.js';
import { CertificatesService } from './services/certificates.service.js';
import { VacationValuationService } from './services/valuation.service.js';
import { PortalNotificationsService } from './services/notifications.service.js';
import { PortalAuditService } from './services/portal-audit.service.js';
import { EmployeeRecordsService } from './services/employee-records.service.js';
import { AbsenceRequestDto, CommentDto, DecisionDto, IssueCertificateDto, PortalChangePasswordDto, PortalLoginDto, PortalMfaDisableDto, PortalMfaDto, PortalRecoverDto, PortalResetDto, VerifyDto } from './dto.js';

const client = (req: Request): ClientInfo => ({ ip: (req.ip ?? req.socket.remoteAddress ?? null)?.slice(0, 64) ?? null, userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300) || null });
const CSRF_COOKIE = 'gpr_portal_csrf';

function setSessionCookies(res: Response, s: NewSession) {
  const cfg = portalConfig();
  res.cookie(cfg.cookieName, s.token, { httpOnly: true, secure: cfg.cookieSecure, sameSite: 'strict', path: cfg.cookiePath, maxAge: s.maxAgeMs });
  // Doble envío CSRF: legible solo por páginas del mismo sitio; el servidor compara con el hash de la sesión.
  res.cookie(CSRF_COOKIE, s.csrfToken, { httpOnly: false, secure: cfg.cookieSecure, sameSite: 'strict', path: '/', maxAge: s.maxAgeMs });
}
function clearSessionCookies(res: Response) {
  const cfg = portalConfig();
  res.clearCookie(cfg.cookieName, { httpOnly: true, secure: cfg.cookieSecure, sameSite: 'strict', path: cfg.cookiePath });
  res.clearCookie(CSRF_COOKIE, { secure: cfg.cookieSecure, sameSite: 'strict', path: '/' });
}
const actorOf = (p: PortalUser): Actor => ({ channel: 'PORTAL', userId: p.userId, email: p.email, employeeId: p.employeeId });
const sendPdf = (res: Response, buffer: Buffer, fileName: string, inline = false) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${fileName.replace(/[^\w.\-]/g, '_')}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(buffer);
};

/** Autenticación del portal (pública: sin sesión). */
@Public()
@Controller('portal/auth')
export class PortalAuthController {
  constructor(private readonly auth: PortalAuthService) {}

  @Get('capabilities') capabilities() { return this.auth.capabilities(); }

  @Post('login') @HttpCode(200)
  async login(@Body() dto: PortalLoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const s = await this.auth.login(dto.email, dto.password, client(req));
    setSessionCookies(res, s);
    return { mfaRequired: s.mfaRequired, csrfToken: s.csrfToken };
  }

  @Post('recover') @HttpCode(202) recover(@Body() dto: PortalRecoverDto, @Req() req: Request) { return this.auth.recover(dto.email, client(req)); }
  @Post('reset') @HttpCode(200) reset(@Body() dto: PortalResetDto, @Req() req: Request) { return this.auth.reset(dto.token, dto.password, client(req)); }
}

/** Sesión del portal (cookie + CSRF). */
@Public()
@UseGuards(PortalSessionGuard)
@Controller('portal/auth')
export class PortalSessionController {
  constructor(private readonly auth: PortalAuthService) {}

  @Get('session') @AllowMfaPending()
  async session(@CurrentPortalUser() p: PortalUser, @Req() req: Request) {
    return { email: p.email, mfaEnabled: p.mfaEnabled, mfaPending: await this.auth.mfaPending(p.sessionId), ip: client(req).ip, ...this.auth.capabilities() };
  }

  @Post('mfa') @HttpCode(200) @AllowMfaPending() mfa(@CurrentPortalUser() p: PortalUser, @Body() dto: PortalMfaDto, @Req() req: Request) { return this.auth.verifyMfa(p, dto.code, client(req)); }

  @Post('logout') @HttpCode(200) @AllowMfaPending()
  async logout(@CurrentPortalUser() p: PortalUser, @Res({ passthrough: true }) res: Response) { await this.auth.logout(p); clearSessionCookies(res); return { ok: true }; }

  @Post('password') @HttpCode(200) password(@CurrentPortalUser() p: PortalUser, @Body() dto: PortalChangePasswordDto) { return this.auth.changePassword(p, dto.currentPassword, dto.newPassword); }
  @Post('mfa/setup') @HttpCode(200) mfaSetup(@CurrentPortalUser() p: PortalUser) { return this.auth.mfaSetup(p); }
  @Post('mfa/enable') @HttpCode(200) mfaEnable(@CurrentPortalUser() p: PortalUser, @Body() dto: PortalMfaDto) { return this.auth.mfaEnable(p, dto.code); }
  @Post('mfa/disable') @HttpCode(200) mfaDisable(@CurrentPortalUser() p: PortalUser, @Body() dto: PortalMfaDisableDto) { return this.auth.mfaDisable(p, dto.password, dto.code); }
  @Get('sessions') sessions(@CurrentPortalUser() p: PortalUser) { return this.auth.sessions(p); }
  @Post('sessions/:id/revoke') @HttpCode(200) revoke(@CurrentPortalUser() p: PortalUser, @Param('id') id: string) { return this.auth.revokeSession(p, id); }
}

/**
 * Portal del Colaborador. Todo dato se resuelve desde la sesión (employeeId del usuario autenticado):
 * ningún identificador de otro trabajador recibido en la URL abre información ajena.
 */
@Public()
@UseGuards(PortalSessionGuard)
@Controller('portal')
export class PortalController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vac: VacationService,
    private readonly absences: AbsenceRequestsService,
    private readonly comp: CompensatoryService,
    private readonly certs: CertificatesService,
    private readonly valuation: VacationValuationService,
    private readonly notifications: PortalNotificationsService,
    private readonly audit: PortalAuditService,
    private readonly records: EmployeeRecordsService,
  ) {}

  // ── Mis datos, contrato, liquidaciones y licencias (solo del colaborador de la sesión) ─────────
  @Get('me/personal') personal(@CurrentPortalUser() p: PortalUser) { return this.records.personal(p); }
  @Get('me/contracts') contracts(@CurrentPortalUser() p: PortalUser) { return this.records.contracts(p); }
  @Get('payslips') payslipList(@CurrentPortalUser() p: PortalUser, @Query('year') year?: string, @Query('month') month?: string, @Query('legalEntityId') le?: string) { return this.records.payslips(p, { year: year ? Number(year) : undefined, month: month ? Number(month) : undefined, legalEntityId: le }); }
  @Get('payslips/report') async payslipReport(@CurrentPortalUser() p: PortalUser, @Query('from') from: string, @Query('to') to: string, @Query('legalEntityId') le: string | undefined, @Res() res: Response) { const f = await this.records.payslipReport(p, { from, to, legalEntityId: le }); sendPdf(res, f.buffer, f.fileName); }
  @Get('payslips/:id') payslipOne(@CurrentPortalUser() p: PortalUser, @Param('id') id: string) { return this.records.payslip(p, id); }
  @Get('payslips/:id/pdf') async payslipPdf(@CurrentPortalUser() p: PortalUser, @Param('id') id: string, @Query('inline') inline: string | undefined, @Res() res: Response) { const f = await this.records.payslipPdf(p, id); sendPdf(res, f.buffer, f.fileName, inline === '1'); }
  @Get('medical-leaves') leaves(@CurrentPortalUser() p: PortalUser, @Query('from') from?: string, @Query('to') to?: string, @Query('status') status?: string) { return this.records.medicalLeaves(p, { from: from ? VacationService.day(from, 'Desde') : undefined, to: to ? VacationService.day(to, 'Hasta') : undefined, status }); }
  @Get('medical-leaves/report') async leavesReport(@CurrentPortalUser() p: PortalUser, @Query('from') from: string, @Query('to') to: string, @Query('status') status: string | undefined, @Res() res: Response) { const f = await this.records.medicalLeavesReport(p, { from, to, status }); sendPdf(res, f.buffer, f.fileName); }
  @Get('medical-leaves/:id') leave(@CurrentPortalUser() p: PortalUser, @Param('id') id: string) { return this.records.medicalLeave(p, id); }
  @Get('medical-leaves/:id/pdf') async leavePdf(@CurrentPortalUser() p: PortalUser, @Param('id') id: string, @Res() res: Response) { const f = await this.records.medicalLeavePdf(p, id); sendPdf(res, f.buffer, f.fileName); }

  @Get('home')
  async home(@CurrentPortalUser() p: PortalUser) {
    const summary = await this.vac.summary(p.employeeId);
    const [requests, certificates, notifications, payslips, companies, isManager] = await Promise.all([
      this.absences.mine(p.employeeId),
      this.certs.list(p.employeeId),
      this.notifications.list(p.userId),
      this.prisma.payrollResult.findMany({ where: { employeeId: p.employeeId, isCurrent: true, status: 'FINAL', isBlocked: false }, include: { payrollPeriod: { select: { year: true, month: true } } }, orderBy: [{ payrollPeriod: { year: 'desc' } }, { payrollPeriod: { month: 'desc' } }], take: 3 }),
      this.prisma.legalEntity.findMany({ where: { id: { in: p.legalEntityIds } }, select: { id: true, name: true } }),
      this.prisma.costCenter.count({ where: { managerEmployeeId: p.employeeId } }),
    ]);
    const recentLeaves = await this.prisma.medicalLeave.findMany({ where: { employeeId: p.employeeId }, select: { id: true, leaveNumber: true, startDate: true, endDate: true, days: true, adminStatus: true }, orderBy: { startDate: 'desc' }, take: 3 });
    return {
      ...summary, companies,
      pendingRequests: requests.filter((r) => ['ENVIADA', 'OBSERVADA'].includes(r.status)),
      recentRequests: requests.slice(0, 5),
      certificates: certificates.slice(0, 5),
      unreadNotifications: notifications.filter((n) => !n.readAt).length,
      notifications: notifications.slice(0, 5),
      payslips: payslips.map((r) => ({ id: r.id, period: `${r.payrollPeriod.year}-${String(r.payrollPeriod.month).padStart(2, '0')}`, type: r.resultType, netAmount: Number(r.netAmount) })),
      isManager: isManager > 0,
      recentLeaves: recentLeaves.map((l) => ({ id: l.id, number: l.leaveNumber, startDate: l.startDate.toISOString().slice(0, 10), endDate: l.endDate.toISOString().slice(0, 10), days: l.days, status: l.adminStatus })),
    };
  }

  @Get('vacations') vacations(@CurrentPortalUser() p: PortalUser, @Query('legalEntityId') le?: string) { return this.vac.summary(p.employeeId, this.ownLe(p, le)); }
  @Get('vacations/movements') movements(@CurrentPortalUser() p: PortalUser, @Query('legalEntityId') le?: string) { return this.vac.movements(p.employeeId, this.ownLe(p, le)); }
  @Get('vacations/settlement-preview') preview(@CurrentPortalUser() p: PortalUser) { return this.valuation.daysOnly(p.employeeId, todayDay()); }
  @Get('calendar')
  async calendar(@Query('from') from: string, @Query('to') to: string) {
    const f = VacationService.day(from, 'Desde'), t = VacationService.day(to, 'Hasta');
    return { holidays: await this.vac.holidays(f, t), years: await this.vac.calendarStatus(f, t) };
  }

  @Get('absence-types') types() { return this.absences.types(true); }
  @Post('absences/simulate') @HttpCode(200) simulate(@CurrentPortalUser() p: PortalUser, @Body() dto: AbsenceRequestDto) { return this.absences.simulate(p.employeeId, { ...dto, legalEntityId: this.ownLe(p, dto.legalEntityId) }, 'PORTAL'); }
  @Post('absences') create(@CurrentPortalUser() p: PortalUser, @Body() dto: AbsenceRequestDto) { return this.absences.create(p.employeeId, { ...dto, legalEntityId: this.ownLe(p, dto.legalEntityId) }, actorOf(p)); }
  @Get('absences') mine(@CurrentPortalUser() p: PortalUser) { return this.absences.mine(p.employeeId); }
  @Get('absences/:id') one(@CurrentPortalUser() p: PortalUser, @Param('id') id: string) { return this.absences.mineOne(p.employeeId, id); }
  @Post('absences/:id/respond') @HttpCode(200) respond(@CurrentPortalUser() p: PortalUser, @Param('id') id: string, @Body() dto: CommentDto) { return this.absences.respond(p.employeeId, id, dto.comment ?? '', actorOf(p)); }
  @Post('absences/:id/withdraw') @HttpCode(200) withdraw(@CurrentPortalUser() p: PortalUser, @Param('id') id: string, @Body() dto: CommentDto) { return this.absences.withdraw(p.employeeId, id, dto.comment, actorOf(p)); }

  @Get('compensatory') compensatory(@CurrentPortalUser() p: PortalUser) { return this.comp.detail(p.employeeId).then(({ pacts, requests: _r, ...rest }) => ({ ...rest, pacts: pacts.map((x) => ({ id: x.id, agreedAt: x.agreedAt, validFrom: x.validFrom, validTo: x.validTo, status: x.status })) })); }

  @Get('team/absences') team(@CurrentPortalUser() p: PortalUser) { return this.absences.team(p.employeeId); }
  @Post('team/absences/:id/decision') @HttpCode(200) decide(@CurrentPortalUser() p: PortalUser, @Param('id') id: string, @Body() dto: DecisionDto) { return this.absences.decide(id, dto.decision, dto.comment, actorOf(p)); }

  @Get('certificates/types') certTypes() { return this.certs.types(true); }
  @Get('certificates') certList(@CurrentPortalUser() p: PortalUser) { return this.certs.list(p.employeeId); }
  @Post('certificates') issue(@CurrentPortalUser() p: PortalUser, @Body() dto: IssueCertificateDto) { return this.certs.issue(p.employeeId, dto.typeCode, { ...dto, legalEntityId: this.ownLe(p, dto.legalEntityId) }, actorOf(p)); }
  @Get('certificates/:id/download')
  async certDownload(@CurrentPortalUser() p: PortalUser, @Param('id') id: string, @Res() res: Response) {
    const f = await this.certs.file(id, actorOf(p), p.employeeId);
    sendPdf(res, f.buffer, f.fileName);
  }

  /** Documentos del propio expediente (oficiales, no simulaciones) para consulta y descarga. */
  @Get('documents')
  async documents(@CurrentPortalUser() p: PortalUser) {
    const docs = await this.prisma.employeeDocument.findMany({
      where: { employeeId: p.employeeId, isSimulation: false, isOfficial: true, category: { sensitive: false } },
      include: { category: { select: { name: true, documentKind: true } }, legalEntity: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, take: 200,
    });
    return docs.map((d) => ({ id: d.id, number: d.number, title: d.title, category: d.category.name, kind: d.category.documentKind, company: d.legalEntity.name, status: d.status, version: d.currentVersionNumber, createdAt: d.createdAt }));
  }

  @Get('documents/:id/download')
  async documentDownload(@CurrentPortalUser() p: PortalUser, @Param('id') id: string, @Res() res: Response) {
    const d = await this.prisma.employeeDocument.findFirst({ where: { id, employeeId: p.employeeId, isSimulation: false, isOfficial: true, category: { sensitive: false } } });
    if (!d) throw new NotFoundException('Documento no encontrado');
    const v = await this.prisma.employeeDocumentVersion.findFirst({ where: { documentId: id, signedRequests: { none: { isSimulation: true } } }, orderBy: { versionNumber: 'desc' } });
    if (!v) throw new NotFoundException('Documento sin versión disponible');
    const buffer = readStoredFile(v.storageKey);
    if (sha256Of(buffer) !== v.sha256) throw new ConflictException('El archivo no coincide con su huella registrada');
    await this.prisma.employeeDocumentAudit.create({ data: { documentId: id, versionId: v.id, employeeId: p.employeeId, legalEntityId: d.legalEntityId, action: 'DESCARGA', performedBy: `portal:${p.email}`, detail: { canal: 'PORTAL', version: v.versionNumber } } });
    await this.audit.record({ channel: 'PORTAL', actorUserId: p.userId, actorEmail: p.email, employeeId: p.employeeId, legalEntityId: d.legalEntityId, eventType: 'DOCUMENTO_DESCARGADO', entity: 'gd_documento', entityId: id, documentId: id, detail: { version: v.versionNumber } });
    res.setHeader('Content-Type', v.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${(d.status === 'ANULADO' ? 'ANULADO_' : '') + v.originalName.replace(/[^\w.\-]/g, '_')}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(buffer);
  }

  @Get('notifications') notificationsList(@CurrentPortalUser() p: PortalUser) { return this.notifications.list(p.userId); }
  @Post('notifications/:id/read') @HttpCode(200) read(@CurrentPortalUser() p: PortalUser, @Param('id') id: string) { return this.notifications.markRead(p.userId, id); }

  /** Una empresa solo puede elegirse si el colaborador tiene contratos con ella. */
  private ownLe(p: PortalUser, le?: string) {
    if (!le) return null;
    if (!p.legalEntityIds.includes(le)) throw new NotFoundException('Empresa no encontrada');
    return le;
  }
}

/** Verificación pública limitada de certificados (sin sesión, sin datos sensibles). */
@Public()
@Controller('public/certificates')
export class PublicCertificatesController {
  constructor(private readonly certs: CertificatesService) {}

  @Get(':code')
  verify(@Param('code') code: string, @Query() q: VerifyDto, @Req() req: Request) {
    limiters.verifyByIp.hit(`ip:${client(req).ip}`);
    return this.certs.verify(code, q.sha256);
  }
}
