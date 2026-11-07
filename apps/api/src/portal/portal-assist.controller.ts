import { Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { IsString, Length } from 'class-validator';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { client, sendFile, sendPdf } from './portal.controller.js';
import { ASSIST_PERMISSION, PortalAssistService } from './services/portal-assist.service.js';
import { EmployeeRecordsService } from './services/employee-records.service.js';
import { VacationService, todayDay } from './services/vacation.service.js';
import { AbsenceRequestsService } from './services/absence-requests.service.js';
import { CompensatoryService } from './services/compensatory.service.js';
import { CertificatesService } from './services/certificates.service.js';
import { VacationValuationService } from './services/valuation.service.js';
import { PortalNotificationsService } from './services/notifications.service.js';
import { buildHome } from './services/portal-home.js';
import type { PortalUser } from './security/portal-session.guard.js';

class StartAssistDto {
  @IsString() @Length(1, 40) employeeId!: string;
  @IsString() @Length(10, 300) reason!: string;
}

/**
 * Portal Local — modo asistencia (solo lectura). Mismas respuestas que el Portal Público, con la
 * autenticación administrativa (JWT) del operador, el permiso portal.assist y una sesión de
 * asistencia vigente. Solo hay rutas de consulta: ninguna solicitud, aprobación, emisión ni cambio
 * de credenciales se puede hacer en nombre del colaborador.
 */
@Permissions(ASSIST_PERMISSION)
@Controller('portal-assist')
export class PortalAssistController {
  constructor(
    private readonly assist: PortalAssistService,
    private readonly prisma: PrismaService,
    private readonly records: EmployeeRecordsService,
    private readonly vac: VacationService,
    private readonly absences: AbsenceRequestsService,
    private readonly comp: CompensatoryService,
    private readonly certs: CertificatesService,
    private readonly valuation: VacationValuationService,
    private readonly notifications: PortalNotificationsService,
  ) {}

  @Get('employees') employees(@CurrentUser() u: AuthenticatedUser, @Query('q') q: string) { return this.assist.searchEmployees(u, q); }
  @Get('sessions') history(@CurrentUser() u: AuthenticatedUser) { return this.assist.history(u); }
  @Post('sessions') start(@CurrentUser() u: AuthenticatedUser, @Body() dto: StartAssistDto, @Req() req: Request) { return this.assist.start(u, dto.employeeId, dto.reason, client(req)); }
  @Post('sessions/:aid/end') @HttpCode(200) end(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string) { return this.assist.end(u, aid); }

  private ctx(u: AuthenticatedUser, aid: string) { return this.assist.resolve(u, aid); }
  private ownLe(p: PortalUser, le?: string) {
    if (!le) return null;
    if (!p.legalEntityIds.includes(le)) throw new NotFoundException('Empresa no encontrada');
    return le;
  }

  /** Equivalente a /portal/auth/session: identifica el modo asistencia (sin datos de credenciales). */
  @Get('s/:aid/session')
  async session(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string) {
    const p = await this.ctx(u, aid);
    return { email: p.email || '(sin cuenta de portal)', mfaEnabled: false, mfaPending: false, passwordRecovery: false, mfa: false, emailNotifications: false, assist: { id: aid, operator: p.assist.operatorEmail, reason: p.assist.reason, employeeName: p.employeeName, rut: p.rut, expiresAt: p.expiresAt, readOnly: true } };
  }

  @Get('s/:aid/home') async home(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string) {
    const p = await this.ctx(u, aid);
    const h = await buildHome({ prisma: this.prisma, vac: this.vac, absences: this.absences, certs: this.certs, notifications: this.notifications }, p);
    await this.records.trace(p, 'CONSULTA_INICIO');
    return h;
  }

  @Get('s/:aid/me/personal') async personal(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string) { return this.records.personal(await this.ctx(u, aid)); }
  @Get('s/:aid/me/contracts') async contracts(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string) { return this.records.contracts(await this.ctx(u, aid)); }

  @Get('s/:aid/payslips') async payslips(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string, @Query('year') year?: string, @Query('month') month?: string, @Query('legalEntityId') le?: string) {
    return this.records.payslips(await this.ctx(u, aid), { year: year ? Number(year) : undefined, month: month ? Number(month) : undefined, legalEntityId: le });
  }
  @Get('s/:aid/payslips/report') async payslipReport(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string, @Query('from') from: string, @Query('to') to: string, @Query('legalEntityId') le: string | undefined, @Res() res: Response) {
    const f = await this.records.payslipReport(await this.ctx(u, aid), { from, to, legalEntityId: le }); sendPdf(res, f.buffer, f.fileName);
  }
  @Get('s/:aid/payslips/:id') async payslip(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string, @Param('id') id: string) { return this.records.payslip(await this.ctx(u, aid), id); }
  @Get('s/:aid/payslips/:id/pdf') async payslipPdf(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string, @Param('id') id: string, @Res() res: Response) {
    const f = await this.records.payslipPdf(await this.ctx(u, aid), id); sendPdf(res, f.buffer, f.fileName);
  }

  @Get('s/:aid/medical-leaves') async leaves(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string, @Query('from') from?: string, @Query('to') to?: string, @Query('status') status?: string, @Query('year') year?: string) {
    return this.records.medicalLeaves(await this.ctx(u, aid), { from: from ? VacationService.day(from, 'Desde') : undefined, to: to ? VacationService.day(to, 'Hasta') : undefined, status, year: year ? Number(year) : undefined });
  }
  @Get('s/:aid/medical-leaves/report') async leavesReport(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string, @Query('from') from: string, @Query('to') to: string, @Query('status') status: string | undefined, @Res() res: Response) {
    const f = await this.records.medicalLeavesReport(await this.ctx(u, aid), { from, to, status }); sendPdf(res, f.buffer, f.fileName);
  }
  @Get('s/:aid/medical-leaves/:id') async leave(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string, @Param('id') id: string) { return this.records.medicalLeave(await this.ctx(u, aid), id); }
  @Get('s/:aid/medical-leaves/:id/pdf') async leavePdf(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string, @Param('id') id: string, @Res() res: Response) {
    const f = await this.records.medicalLeavePdf(await this.ctx(u, aid), id); sendPdf(res, f.buffer, f.fileName);
  }

  @Get('s/:aid/vacations') async vacations(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string, @Query('legalEntityId') le?: string) {
    const p = await this.ctx(u, aid); const r = await this.vac.summary(p.employeeId, this.ownLe(p, le)); await this.records.trace(p, 'CONSULTA_SALDOS'); return r;
  }
  @Get('s/:aid/vacations/movements') async movements(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string, @Query('legalEntityId') le?: string) {
    const p = await this.ctx(u, aid); return this.vac.movements(p.employeeId, this.ownLe(p, le));
  }
  @Get('s/:aid/vacations/ledger') async ledger(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string, @Query('legalEntityId') le?: string) {
    const p = await this.ctx(u, aid); const l = await this.vac.ledger(p.employeeId, this.ownLe(p, le)); await this.records.trace(p, 'CONSULTA_FERIADOS', { empresa: l.legalEntity.id, movimientos: l.rows.length }); return l;
  }
  @Get('s/:aid/vacations/ledger/report') async ledgerReport(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string, @Query('legalEntityId') le: string | undefined, @Query('year') year: string | undefined, @Res() res: Response) {
    const p = await this.ctx(u, aid); const f = await this.records.vacationLedgerReport(p, await this.vac.ledger(p.employeeId, this.ownLe(p, le)), year ? Number(year) : undefined); sendPdf(res, f.buffer, f.fileName);
  }
  @Get('s/:aid/vacations/settlement-preview') async preview(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string) { const p = await this.ctx(u, aid); return this.valuation.daysOnly(p.employeeId, todayDay()); }
  @Get('s/:aid/calendar') async calendar(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string, @Query('from') from: string, @Query('to') to: string) {
    await this.ctx(u, aid); const f = VacationService.day(from, 'Desde'), t = VacationService.day(to, 'Hasta');
    return { holidays: await this.vac.holidays(f, t), years: await this.vac.calendarStatus(f, t) };
  }

  @Get('s/:aid/compensatory') async compensatory(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string) {
    const p = await this.ctx(u, aid);
    const { pacts, requests: _r, ...rest } = await this.comp.detail(p.employeeId);
    await this.records.trace(p, 'CONSULTA_DESCANSOS');
    return { ...rest, pacts: pacts.map((x) => ({ id: x.id, agreedAt: x.agreedAt, validFrom: x.validFrom, validTo: x.validTo, status: x.status })) };
  }
  @Get('s/:aid/absence-types') async types(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string) { await this.ctx(u, aid); return this.absences.types(true); }
  @Get('s/:aid/absences') async mine(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string) { const p = await this.ctx(u, aid); const r = await this.absences.mine(p.employeeId); await this.records.trace(p, 'CONSULTA_SOLICITUDES'); return r; }
  @Get('s/:aid/absences/:id') async one(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string, @Param('id') id: string) { const p = await this.ctx(u, aid); return this.absences.mineOne(p.employeeId, id); }
  @Get('s/:aid/certificates/types') async certTypes(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string) { await this.ctx(u, aid); return this.certs.types(true); }
  @Get('s/:aid/certificates') async certList(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string) { const p = await this.ctx(u, aid); const r = await this.certs.list(p.employeeId); await this.records.trace(p, 'CONSULTA_CERTIFICADOS'); return r; }
  @Get('s/:aid/documents') async documents(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string) { return this.records.documents(await this.ctx(u, aid)); }
  @Get('s/:aid/documents/:id/download') async documentDownload(@CurrentUser() u: AuthenticatedUser, @Param('aid') aid: string, @Param('id') id: string, @Res() res: Response) {
    sendFile(res, await this.records.documentFile(await this.ctx(u, aid), id));
  }
}
