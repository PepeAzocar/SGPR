import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, ParseIntPipe, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { DocumentManagementService } from '../document-management/document-management.service.js';
import { AbsenceRequestsService, type Actor } from './services/absence-requests.service.js';
import { VacationService } from './services/vacation.service.js';
import { CompensatoryService, VacationProposalsService } from './services/compensatory.service.js';
import { CertificatesService } from './services/certificates.service.js';
import { VacationValuationService } from './services/valuation.service.js';
import { PortalAuditorService } from './services/auditor.service.js';
import { PortalAuditService } from './services/portal-audit.service.js';
import { AdminAbsenceRequestDto, AdminIssueCertificateDto, CalendarValidateDto, CompanyConfigDto, CreditDto, DecisionDto, HolidayDto, NormVersionDto, PactDto, ProposalDecisionDto, ProposalDto, ReasonDto, ValuationQueryDto } from './dto.js';

const actorOf = (u: AuthenticatedUser): Actor => ({ channel: 'ADMIN', userId: u.userId, email: u.email, employeeId: u.employeeId, role: u.role, permissions: u.permissions });

/**
 * Administración interna de feriados, descansos, certificados y auditoría (API administrativa, JWT +
 * permisos RBAC). No se publica en el dominio del portal (ver deploy/portal).
 */
@Controller('vacations')
export class VacationsAdminController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vac: VacationService,
    private readonly absences: AbsenceRequestsService,
    private readonly comp: CompensatoryService,
    private readonly proposals: VacationProposalsService,
    private readonly certs: CertificatesService,
    private readonly valuation: VacationValuationService,
    private readonly auditor: PortalAuditorService,
    private readonly audit: PortalAuditService,
    private readonly gd: DocumentManagementService,
  ) {}

  private async scopeEmployee(u: AuthenticatedUser, employeeId: string, legalEntityId?: string) {
    const ctx = await this.vac.context(employeeId, legalEntityId ?? null);
    await this.gd.assertScope(u, ctx.legalEntity.id);
    return ctx;
  }

  // ── Saldos ──────────────────────────────────────────────────────────────────────────────────
  @Get('employees/:id/summary') @Permissions('vacations.view')
  async summary(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string, @Query('legalEntityId') le?: string) {
    const ctx = await this.scopeEmployee(u, id, le);
    return this.vac.summary(id, ctx.legalEntity.id);
  }
  @Get('employees/:id/movements') @Permissions('vacations.view')
  async movements(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string, @Query('legalEntityId') le?: string) {
    const ctx = await this.scopeEmployee(u, id, le);
    return this.vac.movements(id, ctx.legalEntity.id);
  }
  @Get('employees') @Permissions('vacations.view')
  async employees(@CurrentUser() u: AuthenticatedUser) {
    const scope = await this.gd.scope(u);
    const rows = await this.prisma.contract.findMany({ where: scope ? { legalEntityId: { in: scope } } : {}, select: { employeeId: true, legalEntityId: true, employee: { select: { firstName: true, lastName: true, secondLastName: true, rut: true } }, legalEntity: { select: { name: true } } }, distinct: ['employeeId', 'legalEntityId'] });
    return rows.map((r) => ({ employeeId: r.employeeId, legalEntityId: r.legalEntityId, name: [r.employee.firstName, r.employee.lastName, r.employee.secondLastName].filter(Boolean).join(' '), rut: r.employee.rut, company: r.legalEntity.name }));
  }

  // ── Solicitudes ─────────────────────────────────────────────────────────────────────────────
  @Get('types') @Permissions('vacations.view') types() { return this.absences.types(false); }
  @Get('requests') @Permissions('vacations.view') list(@CurrentUser() u: AuthenticatedUser, @Query('status') status?: string, @Query('legalEntityId') le?: string, @Query('employeeId') employeeId?: string) { return this.absences.adminList(actorOf(u), { status, legalEntityId: le, employeeId }); }
  @Get('requests/:id') @Permissions('vacations.view') one(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string) { return this.absences.adminDetail(actorOf(u), id); }
  @Post('requests/simulate') @HttpCode(200) @Permissions('vacations.manage')
  async simulate(@CurrentUser() u: AuthenticatedUser, @Body() dto: AdminAbsenceRequestDto) { await this.scopeEmployee(u, dto.employeeId, dto.legalEntityId); return this.absences.simulate(dto.employeeId, dto, 'ADMIN'); }
  /** Registro por RR.HH. en nombre del trabajador (por ejemplo, sin acceso al portal); sigue el mismo circuito. */
  @Post('requests') @Permissions('vacations.manage')
  async create(@CurrentUser() u: AuthenticatedUser, @Body() dto: AdminAbsenceRequestDto) { await this.scopeEmployee(u, dto.employeeId, dto.legalEntityId); return this.absences.create(dto.employeeId, dto, actorOf(u)); }
  @Post('requests/:id/decision') @HttpCode(200) @Permissions('vacations.review') decide(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string, @Body() dto: DecisionDto) { return this.absences.decide(id, dto.decision, dto.comment, actorOf(u)); }
  @Post('requests/:id/annul') @HttpCode(200) @Permissions('vacations.review') annul(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string, @Body() dto: ReasonDto) { return this.absences.annul(id, dto.reason, actorOf(u)); }
  @Get('circuits') @Permissions('vacations.view')
  async circuits() {
    const [c, s] = await Promise.all([this.prisma.absenceCircuit.findMany({ orderBy: { createdAt: 'asc' } }), this.prisma.absenceCircuitStep.findMany({ orderBy: { stepOrder: 'asc' } })]);
    return c.map((x) => ({ ...x, steps: s.filter((y) => y.circuitId === x.id) }));
  }

  // ── Calendario, normas y configuración ───────────────────────────────────────────────────────
  @Get('calendar') @Permissions('vacations.view')
  async calendar(@Query('year', ParseIntPipe) year: number) {
    const [holidays, status] = await Promise.all([
      this.prisma.calendarHoliday.findMany({ where: { date: { gte: new Date(`${year}-01-01T00:00:00Z`), lte: new Date(`${year}-12-31T00:00:00Z`) } }, orderBy: { date: 'asc' } }),
      this.prisma.calendarYear.findUnique({ where: { year } }),
    ]);
    return { year, status: status ?? { year, status: 'SIN_CALENDARIO' }, holidays };
  }
  @Post('calendar/holidays') @Permissions('vacations.manage')
  async addHoliday(@CurrentUser() u: AuthenticatedUser, @Body() dto: HolidayDto) {
    const date = VacationService.day(dto.date, 'Fecha');
    const year = Number(date.slice(0, 4));
    const y = await this.prisma.calendarYear.findUnique({ where: { year } });
    if (y?.status === 'VALIDADO') throw new ConflictException('El calendario de ese año ya fue validado: un feriado nuevo exige reabrirlo con una versión nueva (no implementado: registre el antecedente y contacte a soporte)');
    const id = randomUUID();
    try { await this.prisma.calendarHoliday.create({ data: { id, date: new Date(`${date}T00:00:00Z`), name: dto.name.trim(), legalBasis: dto.legalBasis.trim(), origin: 'REGISTRO_MANUAL', createdBy: u.email } }); }
    catch { throw new ConflictException('Ya existe un feriado nacional en esa fecha'); }
    if (!y) await this.prisma.calendarYear.create({ data: { year, status: 'PENDIENTE', notes: 'Creado al registrar un feriado' } });
    await this.audit.record({ channel: 'ADMIN', actorUserId: u.userId, actorEmail: u.email, eventType: 'CALENDARIO_FERIADO_REGISTRADO', entity: 'cal_feriado', entityId: id, after: { date, name: dto.name, legalBasis: dto.legalBasis } });
    return this.prisma.calendarHoliday.findUniqueOrThrow({ where: { id } });
  }
  @Post('calendar/:year/validate') @HttpCode(200) @Permissions('vacations.manage')
  async validateYear(@CurrentUser() u: AuthenticatedUser, @Param('year', ParseIntPipe) year: number, @Body() dto: CalendarValidateDto) {
    const n = await this.prisma.calendarHoliday.count({ where: { date: { gte: new Date(`${year}-01-01T00:00:00Z`), lte: new Date(`${year}-12-31T00:00:00Z`) }, active: true } });
    if (!n) throw new BadRequestException('El año no tiene feriados registrados');
    const before = await this.prisma.calendarYear.findUnique({ where: { year } });
    await this.prisma.calendarYear.upsert({ where: { year }, update: { status: 'VALIDADO', validatedBy: u.email, validatedAt: new Date(), notes: dto.notes ?? before?.notes ?? null }, create: { year, status: 'VALIDADO', validatedBy: u.email, validatedAt: new Date(), notes: dto.notes ?? null } });
    await this.audit.record({ channel: 'ADMIN', actorUserId: u.userId, actorEmail: u.email, eventType: 'CALENDARIO_VALIDADO', entity: 'cal_anio', entityId: String(year), before: before ? { status: before.status } : null, after: { status: 'VALIDADO', feriados: n } });
    return this.prisma.calendarYear.findUniqueOrThrow({ where: { year } });
  }
  @Get('norms') @Permissions('vacations.view') norms() { return this.vac.normsCatalog(); }
  /** Nueva versión de una norma (las anteriores no se reescriben; la vigente es la de mayor versión). */
  @Post('norms') @Permissions('vacations.manage')
  async addNorm(@CurrentUser() u: AuthenticatedUser, @Body() dto: NormVersionDto) {
    const prev = await this.prisma.legalNorm.findFirst({ where: { code: dto.code }, orderBy: { version: 'desc' } });
    if (!prev) throw new NotFoundException('Norma desconocida');
    const id = randomUUID();
    const row = await this.prisma.legalNorm.create({ data: { id, code: dto.code, version: prev.version + 1, name: prev.name, numericValue: dto.numericValue ?? null, unit: prev.unit, article: dto.article, sourceName: dto.sourceName, sourceUrl: dto.sourceUrl ?? null, effectiveFrom: new Date(`${VacationService.day(dto.effectiveFrom, 'Vigencia')}T00:00:00Z`), status: dto.status, notes: dto.notes ?? null, createdBy: u.email } });
    await this.audit.record({ channel: 'ADMIN', actorUserId: u.userId, actorEmail: u.email, eventType: 'NORMA_NUEVA_VERSION', entity: 'nl_norma', entityId: id, before: { version: prev.version, valor: prev.numericValue, estado: prev.status }, after: { version: row.version, valor: row.numericValue, estado: row.status, fuente: row.sourceName } });
    return row;
  }
  @Get('config/:legalEntityId') @Permissions('vacations.view')
  async config(@CurrentUser() u: AuthenticatedUser, @Param('legalEntityId') le: string) {
    await this.gd.assertScope(u, le);
    return (await this.prisma.vacationCompanyConfig.findUnique({ where: { legalEntityId: le } })) ?? { legalEntityId: le, extremeZone: false, art74Applies: false, advanceAllowed: true, minNoticeDays: 0, updatedBy: null };
  }
  @Put('config/:legalEntityId') @Permissions('vacations.manage')
  async setConfig(@CurrentUser() u: AuthenticatedUser, @Param('legalEntityId') le: string, @Body() dto: CompanyConfigDto) {
    await this.gd.assertScope(u, le);
    if (!(await this.prisma.legalEntity.findUnique({ where: { id: le } }))) throw new NotFoundException('Empresa no encontrada');
    const before = await this.prisma.vacationCompanyConfig.findUnique({ where: { legalEntityId: le } });
    const row = await this.prisma.vacationCompanyConfig.upsert({ where: { legalEntityId: le }, update: { ...dto, updatedBy: u.email, updatedAt: new Date() }, create: { legalEntityId: le, ...dto, updatedBy: u.email } });
    await this.audit.record({ channel: 'ADMIN', actorUserId: u.userId, actorEmail: u.email, legalEntityId: le, eventType: 'VAC_CONFIGURACION_EMPRESA', entity: 'vac_config_empresa', entityId: le, before, after: row });
    return row;
  }

  // ── Propuestas con doble control ─────────────────────────────────────────────────────────────
  @Get('proposals') @Permissions('vacations.view') proposalsList(@CurrentUser() u: AuthenticatedUser, @Query('status') status?: string) { return this.proposals.list(actorOf(u), status); }
  @Post('proposals') @Permissions('vacations.manage') propose(@CurrentUser() u: AuthenticatedUser, @Body() dto: ProposalDto) { return this.proposals.propose(actorOf(u), dto); }
  @Post('proposals/:id/decision') @HttpCode(200) @Permissions('vacations.adjust.approve')
  decideProposal(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string, @Body() dto: ProposalDecisionDto) {
    return this.proposals.decide(actorOf(u), id, dto.approve, dto.note, (tx, p, a) => this.absences.applyCollective(tx, p, a));
  }

  // ── Descansos compensatorios ─────────────────────────────────────────────────────────────────
  @Get('compensatory/pacts') @Permissions('vacations.view') pacts(@CurrentUser() u: AuthenticatedUser, @Query('employeeId') employeeId?: string) { return this.comp.pacts(actorOf(u), employeeId); }
  @Post('compensatory/pacts') @Permissions('vacations.manage') createPact(@CurrentUser() u: AuthenticatedUser, @Body() dto: PactDto) { return this.comp.createPact(actorOf(u), dto); }
  @Post('compensatory/pacts/:id/terminate') @HttpCode(200) @Permissions('vacations.manage') terminatePact(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string, @Body() dto: ReasonDto) { return this.comp.terminatePact(actorOf(u), id, dto.reason); }
  @Get('compensatory/employees/:id') @Permissions('vacations.view')
  async compEmployee(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string) { const ctx = await this.scopeEmployee(u, id); return this.comp.detail(id, ctx.legalEntity.id); }
  @Get('compensatory/employees/:id/eligible-overtime') @Permissions('vacations.view')
  async eligible(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string) { await this.scopeEmployee(u, id); return this.comp.eligibleOvertime(id); }
  @Post('compensatory/credits') @Permissions('vacations.manage') credit(@CurrentUser() u: AuthenticatedUser, @Body() dto: CreditDto) { return this.comp.credit(actorOf(u), dto.workRequestId); }

  // ── Valorización (interna) ───────────────────────────────────────────────────────────────────
  @Get('employees/:id/valuation') @Permissions('vacations.valuation')
  async valuationGet(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string, @Query() q: ValuationQueryDto) {
    const ctx = await this.scopeEmployee(u, id, q.legalEntityId);
    return this.valuation.compute(id, ctx.legalEntity.id, VacationService.day(q.terminationDate, 'Fecha de término'), true);
  }
  @Post('employees/:id/valuation') @Permissions('vacations.valuation')
  async valuationSave(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string, @Body() q: ValuationQueryDto) {
    const ctx = await this.scopeEmployee(u, id, q.legalEntityId);
    return this.valuation.snapshot(id, ctx.legalEntity.id, VacationService.day(q.terminationDate, 'Fecha de término'), actorOf(u));
  }

  // ── Certificados ─────────────────────────────────────────────────────────────────────────────
  @Get('certificates/types') @Permissions('certificates.manage') certTypes() { return this.certs.types(false); }
  @Get('certificates') @Permissions('certificates.manage') certList(@CurrentUser() u: AuthenticatedUser, @Query('employeeId') employeeId?: string) { return this.certs.adminList(actorOf(u), employeeId); }
  @Post('certificates') @Permissions('certificates.manage') certIssue(@CurrentUser() u: AuthenticatedUser, @Body() dto: AdminIssueCertificateDto) { return this.certs.issue(dto.employeeId, dto.typeCode, dto, actorOf(u)); }
  @Post('certificates/:id/annul') @HttpCode(200) @Permissions('certificates.manage') certAnnul(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string, @Body() dto: ReasonDto) { return this.certs.annul(id, dto.reason, actorOf(u)); }
  @Get('certificates/:id/download') @Permissions('certificates.manage')
  async certDownload(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string, @Res() res: Response) {
    const f = await this.certs.file(id, actorOf(u));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${f.fileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(f.buffer);
  }

  // ── Licencias médicas: avisos explícitos al trabajador (lo único de texto libre que ve el portal) ──
  @Get('medical-leaves/:id/notices') @Permissions('medical_leaves.view')
  async notices(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string) {
    const l = await this.prisma.medicalLeave.findUnique({ where: { id }, select: { legalEntityId: true } });
    if (!l) throw new NotFoundException('Licencia no encontrada');
    await this.gd.assertScope(u, l.legalEntityId);
    return this.prisma.$queryRaw`SELECT id, message, "createdBy", "createdAt" FROM "lm_aviso_colaborador" WHERE "leaveId" = ${id} ORDER BY "createdAt" DESC`;
  }
  @Post('medical-leaves/:id/notices') @Permissions('medical_leaves.manage')
  async addNotice(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string, @Body() dto: ReasonDto) {
    const l = await this.prisma.medicalLeave.findUnique({ where: { id }, select: { legalEntityId: true, employeeId: true, leaveNumber: true } });
    if (!l) throw new NotFoundException('Licencia no encontrada');
    await this.gd.assertScope(u, l.legalEntityId);
    const nid = randomUUID();
    await this.prisma.$executeRaw`INSERT INTO "lm_aviso_colaborador" (id, "leaveId", message, "createdBy") VALUES (${nid}, ${id}, ${dto.reason.trim()}, ${u.email})`;
    await this.audit.record({ channel: 'ADMIN', actorUserId: u.userId, actorEmail: u.email, employeeId: l.employeeId, legalEntityId: l.legalEntityId, eventType: 'LICENCIA_AVISO_COLABORADOR', entity: 'MedicalLeave', entityId: id, after: { aviso: dto.reason.trim() } });
    const owner = await this.prisma.user.findFirst({ where: { employeeId: l.employeeId, isActive: true }, select: { id: true } });
    if (owner) await this.prisma.portalNotification.create({ data: { id: randomUUID(), userId: owner.id, employeeId: l.employeeId, kind: 'LICENCIA_AVISO', title: `Aviso sobre tu licencia ${l.leaveNumber}`, body: 'Recursos Humanos dejó un aviso sobre tu licencia médica. Revísalo en Mis licencias médicas.', link: '/colaborador/licencias' } });
    return { id: nid };
  }

  // ── Agente Auditor y trazabilidad ────────────────────────────────────────────────────────────
  @Post('auditor/run') @HttpCode(200) @Permissions('portal.audit') runAuditor(@CurrentUser() u: AuthenticatedUser, @Body() body: { legalEntityId?: string }) { return this.auditor.run(actorOf(u), body?.legalEntityId ?? null); }
  @Get('auditor/runs') @Permissions('portal.audit') runs() { return this.auditor.runs(); }
  @Get('auditor/runs/:id') @Permissions('portal.audit') run(@Param('id') id: string) { return this.auditor.run1(id); }
  @Get('audit-trail') @Permissions('portal.audit')
  async trail(@Query('employeeId') employeeId?: string, @Query('eventType') eventType?: string) {
    const rows = await this.prisma.portalAudit.findMany({ where: { ...(employeeId ? { employeeId } : {}), ...(eventType ? { eventType } : {}) }, orderBy: { id: 'desc' }, take: 300 });
    return rows.map((r) => ({ ...r, id: r.id.toString() }));
  }
  @Get('audit-trail/verify') @Permissions('portal.audit') verify() { return this.audit.verifyChain(); }
}
