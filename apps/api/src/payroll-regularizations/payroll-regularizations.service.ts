import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { IntegrationProcessorService } from '../integration/integration-processor.service.js';
import { IdentityService } from '../common/identity/identity.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { recordMaintainerAudit } from '../common/maintainer-audit/maintainer-audit.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';
import { blockingLocks, describeLocks, employeeLocks, locksIn } from '../common/maintainer-audit/payroll-locks.js';
import { closedPeriodsIn, type Day, dayOf, parseDay, toDate } from '../employee-afp/afp-rules.js';
import { EmployeeAfpService } from '../employee-afp/employee-afp.service.js';
import { termsErrors } from '../employee-pension-savings/employee-pension-savings.service.js';
import { RegularPayrollService } from '../payroll-run/regular-payroll.service.js';
import { CorrectionWizardService } from '../payroll-run/correction-wizard.service.js';
import { hasPermission } from '../payroll-run/correction-workflow.js';
import type { CalcContext, Outcome } from '../payroll-run/calculation-types.js';
import { todayDay } from '../portal/services/vacation.service.js';
import { antiquityLevel, assertWholeMonths, type Category, changedValues, monthsOld, reconcileAmounts, type SourceType, splitRange } from './regularization-rules.js';
import type { ConfigDto, CreateRegularizationDto, DecisionDto, ImpactDto, ReasonDto, SupportDto } from './dto.js';

type Tx = Prisma.TransactionClient;
type Row = Record<string, unknown> & { id: string; employeeId: string; effectiveFrom: Date; effectiveTo: Date | null; status: string; updatedAt: Date };
type Delegate = { findUnique(a: { where: { id: string } }): Promise<Row | null>; update(a: { where: { id: string }; data: Record<string, unknown> }): Promise<Row>; create(a: { data: Record<string, unknown> }): Promise<Row> };
type Reg = Prisma.PayrollRegularizationGetPayload<object>;

const ENTITY = 'PayrollRegularization';
const P = { request: 'payroll.regularization.request', reconcile: 'payroll.regularization.reconcile', config: 'payroll.regularization.config' };
const OPEN_CORRECTION = ['DRAFT', 'CALCULATED', 'APPROVED'] as const;
const SOURCE: Record<SourceType, { delegate: string; table: string; outbox: string }> = {
  EMPLOYEE_AFP: { delegate: 'employeeAfp', table: 'EmployeeAfp', outbox: 'EMPLOYEE_AFP' },
  HEALTH_AFFILIATION: { delegate: 'healthAffiliation', table: 'HealthAffiliation', outbox: 'HEALTH_AFFILIATION' },
  PENSION_SAVING: { delegate: 'employeePensionSaving', table: 'EmployeePensionSaving', outbox: 'PENSION_SAVING' },
};
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const FIELDS: Record<SourceType, (r: Row) => Record<string, unknown>> = {
  EMPLOYEE_AFP: (r) => ({ afpId: r.afpId, fundType: r.fundType, additionalContributionPct: num(r.additionalContributionPct) }),
  HEALTH_AFFILIATION: (r) => ({ healthInstitutionId: r.healthInstitutionId, planUfValue: num(r.planUfValue) }),
  PENSION_SAVING: (r) => ({ institutionId: r.institutionId, taxRegime: r.taxRegime, contributionMode: r.contributionMode, amount: num(r.amount), percentage: num(r.percentage), currency: r.currency, fundType: r.fundType }),
};
const actorOf = (u: AuthenticatedUser) => ({ userId: u.userId, email: u.email, role: u.role, permissions: u.permissions ?? [] });
const lim = (d: Day | null) => (d ? toDate(d) : null);
const sumBy = (rows: Array<{ conceptCode: string; amount: number }>, code: string) => rows.filter((r) => r.conceptCode === code).reduce((t, r) => t + r.amount, 0);

/**
 * Regularización autorizada de antecedentes (AFP, Salud, APV y cotización voluntaria) alcanzados por nóminas
 * aprobadas o cerradas. Las liquidaciones nunca se tocan: la solicitud aprobada crea una versión nueva del
 * antecedente, genera retroactividad y la diferencia se paga o recupera por una nómina de corrección nueva.
 */
@Injectable()
export class PayrollRegularizationsService {
  private readonly log = new Logger(PayrollRegularizationsService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: IntegrationOutboxService,
    private readonly processor: IntegrationProcessorService,
    private readonly identity: IdentityService,
    private readonly scope: EmployerScopeService,
    private readonly payroll: RegularPayrollService,
    private readonly wizard: CorrectionWizardService,
    private readonly afp: EmployeeAfpService,
  ) {}

  private require(user: AuthenticatedUser, code: string, label: string) {
    if (!hasPermission(actorOf(user), code)) throw new ForbiddenException(`${label} requiere el permiso ${code}`);
  }

  private audit(db: Pick<Tx, 'maintainerAudit'>, r: { id: string; employeeId: string }, action: string, user: AuthenticatedUser | string, before: unknown, after: unknown, reason: string | null) {
    return recordMaintainerAudit(db, { entity: ENTITY, entityId: r.id, employeeId: r.employeeId, action, before, after, reason, performedBy: typeof user === 'string' ? user : user.email });
  }

  private delegate(db: Tx | PrismaService, type: SourceType) {
    return (db as unknown as Record<string, Delegate>)[SOURCE[type].delegate];
  }

  private async load(id: string) {
    const r = await this.prisma.payrollRegularization.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('Solicitud de regularización no encontrada');
    await this.scope.assert([r.legalEntityId]);
    return r;
  }

  private range(r: Pick<Reg, 'periodFrom' | 'periodTo'>) {
    return { from: dayOf(r.periodFrom), to: r.periodTo ? dayOf(r.periodTo) : null };
  }

  /** Nóminas regulares cerradas del colaborador dentro del rango: son las que originan corrección. */
  private async regulars(employeeId: string, range: { from: Day; to: Day | null }) {
    const rows = await this.prisma.payrollResult.findMany({
      where: { employeeId, process: { type: 'REGULAR', status: 'CLOSED' }, status: 'FINAL' },
      select: { processId: true, payrollPeriod: { select: { year: true, month: true } }, process: { select: { id: true, legalEntityId: true, laborRegimeId: true, payrollPeriodId: true } } },
      distinct: ['processId'],
    });
    return rows.filter((r) => closedPeriodsIn(range, [r.payrollPeriod]).length > 0)
      .map((r) => ({ ...r.process!, period: `${r.payrollPeriod.year}-${String(r.payrollPeriod.month).padStart(2, '0')}` }))
      .sort((a, b) => a.period.localeCompare(b.period));
  }

  // ── Consulta y configuración ─────────────────────────────────────────────
  async config() {
    const [levels, policies] = await Promise.all([this.prisma.regularizationLevel.findMany({ orderBy: { level: 'asc' } }), this.prisma.regularizationPolicy.findMany({ orderBy: { category: 'asc' } })]);
    return { levels, policies };
  }

  async saveConfig(dto: ConfigDto, user: AuthenticatedUser) {
    this.require(user, P.config, 'Configurar regularizaciones');
    const before = await this.config();
    const codes = new Set((await this.prisma.accessPermission.findMany({ select: { code: true } })).map((p) => p.code));
    for (const l of dto.levels ?? []) if (!codes.has(l.permissionCode)) throw new BadRequestException(`El permiso ${l.permissionCode} no existe`);
    if ((dto.levels?.length ?? 2) !== 2 || (dto.levels && new Set(dto.levels.map((l) => l.level)).size !== 2)) throw new BadRequestException('Deben configurarse los dos niveles');
    for (const p of dto.policies ?? []) if (p.blockMonths !== null && p.blockMonths !== undefined && p.blockMonths < p.warnMonths) throw new BadRequestException(`${p.category}: el bloqueo no puede ser anterior a la advertencia`);
    await this.prisma.$transaction(async (tx) => {
      for (const l of dto.levels ?? []) await tx.regularizationLevel.update({ where: { level: l.level }, data: { label: l.label, permissionCode: l.permissionCode, responsibleUserIds: l.responsibleUserIds ?? [], updatedBy: user.email, updatedAt: new Date() } });
      for (const p of dto.policies ?? []) await tx.regularizationPolicy.update({ where: { category: p.category }, data: { warnMonths: p.warnMonths, blockMonths: p.blockMonths ?? null, legalReference: p.legalReference ?? null, validated: p.validated ?? false, updatedBy: user.email, updatedAt: new Date() } });
      await recordMaintainerAudit(tx, { entity: ENTITY, entityId: 'CONFIGURACION', action: 'CONFIGURACION', before, after: dto, performedBy: user.email });
    });
    return this.config();
  }

  async list(status?: string) {
    const scope = await this.scope.where('legalEntityId');
    const rows = await this.prisma.payrollRegularization.findMany({ where: { ...(status ? { status } : {}), ...scope }, include: { employee: { select: { firstName: true, lastName: true, rut: true } } }, orderBy: { createdAt: 'desc' }, take: 200 });
    return rows.map((r) => ({ id: r.id, number: r.number, status: r.status, category: r.category, period: this.range(r), employee: `${r.employee.firstName} ${r.employee.lastName}`.trim(), rut: r.employee.rut, requestedBy: r.requestedBy, createdAt: r.createdAt }));
  }

  /** Estado completo: acciones habilitadas para este usuario, nunca acciones inexistentes. */
  async state(id: string, user: AuthenticatedUser) {
    const r = await this.load(id);
    const [approvals, corrections, reconciliations, impacts, employee, levels, policy, doc, audit] = await Promise.all([
      this.prisma.payrollRegularizationApproval.findMany({ where: { solicitudId: id }, orderBy: { level: 'asc' } }),
      this.prisma.payrollRegularizationCorrection.findMany({ where: { solicitudId: id }, orderBy: { period: 'asc' } }),
      this.prisma.payrollRegularizationReconciliation.findMany({ where: { solicitudId: id }, orderBy: { performedAt: 'desc' } }),
      this.prisma.payrollRegularizationImpact.findMany({ where: { solicitudId: id }, orderBy: [{ period: 'asc' }, { kind: 'asc' }] }),
      this.prisma.employee.findUnique({ where: { id: r.employeeId }, select: { firstName: true, lastName: true, rut: true } }),
      this.prisma.regularizationLevel.findMany({ orderBy: { level: 'asc' } }),
      this.prisma.regularizationPolicy.findUnique({ where: { category: r.category } }),
      r.supportDocumentId ? this.prisma.employeeDocument.findUnique({ where: { id: r.supportDocumentId }, select: { id: true, number: true, title: true } }) : null,
      this.prisma.maintainerAudit.findMany({ where: { entity: ENTITY, entityId: id }, orderBy: { performedAt: 'asc' } }),
    ]);
    const processes = corrections.length ? await this.prisma.payrollProcess.findMany({ where: { id: { in: corrections.map((c) => c.correctionProcessId) } }, select: { id: true, status: true, correctionNumber: true } }) : [];
    const blockers = r.status === 'APROBADA' ? await this.applyBlockers(r) : [];
    const canRequest = hasPermission(actorOf(user), P.request);
    const canReconcile = hasPermission(actorOf(user), P.reconcile);
    const decide = await this.decisionReasons(r, user, approvals);
    const latestByCorrection = new Map<string, (typeof reconciliations)[number]>();
    for (const c of reconciliations) if (!latestByCorrection.has(c.correctionProcessId)) latestByCorrection.set(c.correctionProcessId, c);
    return {
      id: r.id, number: r.number, status: r.status, category: r.category, sourceType: r.sourceType, sourceId: r.sourceId, employeeId: r.employeeId, employee: employee ? `${employee.firstName} ${employee.lastName}`.trim() : '', rut: employee?.rut ?? null,
      period: this.range(r), before: r.before, proposed: r.proposed, reason: r.reason, antiquityMonths: r.antiquityMonths, antiquityAck: r.antiquityAck, policy, support: doc, simulation: r.simulation, simulatedAt: r.simulatedAt,
      requestedBy: r.requestedBy, appliedAt: r.appliedAt, appliedBy: r.appliedBy, newRecordIds: r.newRecordIds, retroactivityIds: r.retroactivityIds, createdAt: r.createdAt,
      levels: levels.map((l) => ({ level: l.level, label: l.label })), approvals, blockers,
      corrections: corrections.map((c) => { const p = processes.find((x) => x.id === c.correctionProcessId); return { ...c, status: p?.status ?? null, correctionNumber: p?.correctionNumber ?? null }; }),
      conciliacion: [...latestByCorrection.values()], impacts, audit,
      can: {
        edit: r.status === 'BORRADOR' && canRequest,
        submit: r.status === 'BORRADOR' && canRequest && !!r.simulation && !!r.supportDocumentId,
        decide: decide.length === 0, decideReasons: decide,
        apply: r.status === 'APROBADA' && blockers.length === 0,
        corrections: r.status === 'APLICADA' && canRequest,
        reconcile: (r.status === 'EN_CORRECCION' || r.status === 'EN_CONCILIACION') && canReconcile,
        resolveImpact: !['BORRADOR', 'PENDIENTE_N1', 'PENDIENTE_N2', 'APROBADA', 'RECHAZADA', 'ANULADA', 'CONCILIADA'].includes(r.status) && canReconcile,
        cancel: ['BORRADOR', 'PENDIENTE_N1', 'PENDIENTE_N2', 'APROBADA'].includes(r.status) && canRequest,
      },
    };
  }

  // ── Solicitud ────────────────────────────────────────────────────────────
  async create(dto: CreateRegularizationDto, user: AuthenticatedUser) {
    this.require(user, P.request, 'Solicitar una regularización');
    const type = dto.sourceType as SourceType;
    const cur = await this.delegate(this.prisma, type).findUnique({ where: { id: dto.sourceId } });
    if (!cur) throw new NotFoundException('Antecedente no encontrado');
    if (!['ACTIVE', 'FINISHED', 'SUSPENDED'].includes(cur.status)) throw new ConflictException('Un antecedente anulado o ya regularizado no se regulariza');
    let category: Category = type === 'EMPLOYEE_AFP' ? 'AFP' : 'SALUD';
    if (type === 'PENSION_SAVING') {
      if (cur.productType !== 'APV' && cur.productType !== 'COTIZACION_VOLUNTARIA') throw new BadRequestException('Solo se regularizan APV y cotización voluntaria');
      category = cur.productType as Category;
    }
    await this.identity.assertNotOwnEmployees(user, [cur.employeeId], 'no puede solicitar una regularización de sus propios antecedentes; debe hacerlo otra persona');
    const from = parseDay(dto.periodFrom, 'Desde'), to = dto.periodTo ? parseDay(dto.periodTo, 'Hasta') : null;
    assertWholeMonths(from, to);
    splitRange({ from: dayOf(cur.effectiveFrom), to: cur.effectiveTo ? dayOf(cur.effectiveTo) : null }, from, to);
    const before = FIELDS[type](cur);
    const proposed = changedValues(type, before, dto.proposed);
    await this.validateProposal(type, cur, before, proposed);
    const locks = blockingLocks(locksIn(await employeeLocks(this.prisma, cur.employeeId), { from, to }));
    if (!locks.length) throw new ConflictException('El período no tiene nóminas aprobadas ni cerradas: corrija el antecedente directamente, sin regularización');
    const regs = await this.regulars(cur.employeeId, { from, to });
    if (!regs.length) throw new ConflictException('No hay nómina regular cerrada en el período');
    await this.scope.assert([...new Set(regs.map((x) => x.legalEntityId))]);
    const policy = await this.prisma.regularizationPolicy.findUniqueOrThrow({ where: { category } });
    const months = monthsOld(from, todayDay());
    const level = antiquityLevel(months, policy);
    if (level === 'BLOQUEADA') throw new ConflictException(`El período tiene ${months} meses de antigüedad y supera el máximo configurado (${policy.blockMonths})${policy.legalReference ? `: ${policy.legalReference}` : ''}`);
    if (level === 'ADVERTENCIA' && !dto.acknowledgeAntiquity) throw new ConflictException(`El período tiene ${months} meses de antigüedad (advertencia desde ${policy.warnMonths}). Revise el plazo aplicable y confirme para continuar.`);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.payrollRegularization.create({
          data: { id: randomUUID(), employeeId: cur.employeeId, legalEntityId: regs[0].legalEntityId, sourceType: type, sourceId: cur.id, category, periodFrom: toDate(from), periodTo: lim(to), before: before as Prisma.InputJsonValue, proposed: proposed as Prisma.InputJsonValue, reason: dto.reason.trim(), antiquityMonths: months, antiquityAck: level === 'ADVERTENCIA', sourceVersion: cur.updatedAt.toISOString(), requestedBy: user.email, requestedByUserId: user.userId },
        });
        await this.audit(tx, created, 'SOLICITUD', user, null, { before, proposed, periodo: { from, to }, nominas: describeLocks(locks) }, dto.reason.trim());
        return { id: created.id, number: created.number, status: created.status, locks };
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Este antecedente ya tiene una regularización en curso');
      rethrowAsHttpError(e);
    }
  }

  private async validateProposal(type: SourceType, cur: Row, before: Record<string, unknown>, proposed: Record<string, unknown>) {
    const next = { ...before, ...proposed };
    if (type === 'EMPLOYEE_AFP' && proposed.afpId && !(await this.prisma.afpEntity.findUnique({ where: { id: String(proposed.afpId) } }))) throw new BadRequestException('La AFP indicada no existe');
    if (type === 'HEALTH_AFFILIATION' && proposed.healthInstitutionId && !(await this.prisma.healthInstitution.findUnique({ where: { id: String(proposed.healthInstitutionId) } }))) throw new BadRequestException('La institución indicada no existe');
    if (type === 'PENSION_SAVING') {
      if (proposed.institutionId && !(await this.prisma.afpEntity.findUnique({ where: { id: String(proposed.institutionId) } }))) throw new BadRequestException('La institución indicada no existe');
      if (next.taxRegime !== null && next.taxRegime !== 'A' && next.taxRegime !== 'B') throw new BadRequestException('Régimen inválido');
      const errs = termsErrors({ productType: String(cur.productType), taxRegime: next.taxRegime as string | null, contributionMode: String(next.contributionMode), amount: next.contributionMode === 'MONTO' ? (next.amount as number | null) : null, percentage: next.contributionMode === 'PORCENTAJE' ? (next.percentage as number | null) : null });
      if (errs.length) throw new BadRequestException(errs);
    }
  }

  async setSupport(id: string, dto: SupportDto, user: AuthenticatedUser) {
    this.require(user, P.request, 'Adjuntar respaldo');
    const r = await this.load(id);
    if (r.status !== 'BORRADOR') throw new ConflictException('El respaldo se adjunta en borrador');
    const doc = await this.prisma.employeeDocument.findUnique({ where: { id: dto.documentId }, select: { id: true, employeeId: true, number: true, title: true, isSimulation: true } });
    if (!doc || doc.employeeId !== r.employeeId || doc.isSimulation) throw new BadRequestException('El documento debe ser del Expediente Digital de este colaborador');
    await this.prisma.$transaction(async (tx) => {
      await tx.payrollRegularization.update({ where: { id }, data: { supportDocumentId: doc.id, updatedAt: new Date() } });
      await this.audit(tx, r, 'RESPALDO', user, null, { documento: doc.number, titulo: doc.title }, null);
    });
    return this.state(id, user);
  }

  // ── Simulación ───────────────────────────────────────────────────────────
  private whatIf(r: Reg): CalcContext['whatIf'] {
    const p = r.proposed as Record<string, unknown>;
    const has = (k: string) => Object.prototype.hasOwnProperty.call(p, k);
    const S = (v: unknown) => (v === null || v === undefined ? null : String(v));
    if (r.sourceType === 'EMPLOYEE_AFP') return { employee: { ...(has('afpId') ? { 'PRE.AFP': { kind: 'ref', value: String(p.afpId) } } : {}), ...(has('fundType') ? { 'PRE.FONDO': p.fundType ? { kind: 'text', value: String(p.fundType) } : null } : {}) } };
    if (r.sourceType === 'HEALTH_AFFILIATION') return { employee: { ...(has('healthInstitutionId') ? { 'SAL.INSTITUCION': { kind: 'ref', value: String(p.healthInstitutionId) } } : {}), ...(has('planUfValue') ? { 'SAL.PLAN_UF': p.planUfValue === null ? null : { kind: 'numeric', value: String(p.planUfValue) } } : {}) } };
    const map: Record<string, string> = { taxRegime: 'APV.REGIMEN_TRIBUTARIO', contributionMode: 'APV.MODALIDAD', amount: 'APV.MONTO', percentage: 'APV.PORCENTAJE', currency: 'APV.MONEDA' };
    return { apv: { [r.sourceId]: Object.fromEntries(Object.entries(map).filter(([k]) => has(k)).map(([k, code]) => [code, S(p[k])])) } };
  }

  /** Ejecuta el motor real por cada nómina afectada, sin persistir, y compara con lo oficial. */
  async simulate(id: string, user: AuthenticatedUser) {
    this.require(user, P.request, 'Simular una regularización');
    const r = await this.load(id);
    if (r.status !== 'BORRADOR') throw new ConflictException('Solo se simula en borrador');
    const cur = await this.delegate(this.prisma, r.sourceType as SourceType).findUnique({ where: { id: r.sourceId } });
    if (!cur) throw new NotFoundException('Antecedente no encontrado');
    if (cur.updatedAt.toISOString() !== r.sourceVersion) throw new ConflictException('El antecedente cambió después de crear la solicitud: anule y cree una nueva');
    const regs = await this.regulars(r.employeeId, this.range(r));
    const asOf = new Date();
    const periods: Array<{ period: string; diferenciaRemuneracion: number; [k: string]: unknown }> = [];
    for (const reg of regs) {
      const loaded = await this.payroll.loadProcess(reg.id);
      const req = { employeeIds: [r.employeeId] };
      const [cu] = await this.payroll.calculateScope(loaded, req, asOf);
      const [pr] = await this.payroll.calculateScope(loaded, req, asOf, undefined, this.whatIf(r));
      const read = (o: Outcome | undefined) => {
        if (o?.kind !== 'CALCULATED') throw new ConflictException(`${reg.period}: no se pudo calcular (${o && 'message' in o ? o.message : 'colaborador fuera del proceso'})`);
        const lines = o.lines.filter((l) => !l.employerCost && !l.informative).map((l) => ({ conceptCode: l.conceptCode, amount: Number(l.amount) }));
        return { baseTributable: Number(o.totals.totalTaxable), impuestoUnico: sumBy(lines, 'IMPUESTO_UNICO'), liquido: Number(o.totals.netAmount), lines, blocks: o.blocks ?? [] };
      };
      const c = read(cu?.outcome), s = read(pr?.outcome);
      if (s.blocks.length) throw new ConflictException(`${reg.period}: el escenario queda bloqueado (${s.blocks.join('; ')})`);
      const results = await this.prisma.payrollResult.findMany({
        where: { employeeId: r.employeeId, process: { OR: [{ id: reg.id }, { regularProcessId: reg.id }], status: { not: 'CANCELLED' } }, OR: [{ status: 'FINAL' }, { isCurrent: true }] },
        include: { details: { select: { conceptCode: true, amount: true, employerCost: true, informative: true } }, paymentInstructions: { select: { status: true, amount: true, confirmedAmount: true } } },
      });
      const off = results.flatMap((x) => x.details.filter((d) => !d.employerCost && !d.informative).map((d) => ({ conceptCode: d.conceptCode, amount: Number(d.amount) })));
      const net = results.reduce((t, x) => t + Number(x.netAmount), 0);
      const concepts = [...new Set([...off.map((l) => l.conceptCode), ...s.lines.map((l) => l.conceptCode)])];
      const lineas = concepts.map((k) => ({ concepto: k, oficial: sumBy(off, k), propuesto: sumBy(s.lines, k), diferencia: sumBy(s.lines, k) - sumBy(off, k) })).filter((l) => l.diferencia !== 0);
      const pagos = results.flatMap((x) => x.paymentInstructions.map((p) => ({ status: p.status, amount: Number(p.amount), confirmed: num(p.confirmedAmount) })));
      const pagado = pagos.filter((p) => p.status !== 'REJECTED').reduce((t, p) => t + (p.status === 'PAID' ? p.confirmed ?? p.amount : p.amount), 0);
      periods.push({
        period: reg.period, regularProcessId: reg.id,
        oficial: { liquido: net, impuestoUnico: sumBy(off, 'IMPUESTO_UNICO') },
        vigente: { baseTributable: c.baseTributable, impuestoUnico: c.impuestoUnico, liquido: c.liquido },
        propuesto: { baseTributable: s.baseTributable, impuestoUnico: s.impuestoUnico, liquido: s.liquido },
        diferenciaRemuneracion: s.liquido - net,
        pagosRegistrados: pagado,
        diferenciaPendienteEstimada: s.liquido - pagado,
        lineas,
      });
    }
    const simulation = { asOf: asOf.toISOString(), persisted: false, sourceVersion: r.sourceVersion, periods };
    await this.prisma.$transaction(async (tx) => {
      await tx.payrollRegularization.update({ where: { id }, data: { simulation: simulation as unknown as Prisma.InputJsonValue, simulatedAt: asOf, updatedAt: new Date() } });
      await this.audit(tx, r, 'SIMULACION', user, null, { periodos: periods.map((p) => ({ periodo: p.period, diferencia: p.diferenciaRemuneracion })) }, 'Simulación obligatoria; sin efecto en la nómina');
    });
    return this.state(id, user);
  }

  async submit(id: string, user: AuthenticatedUser) {
    this.require(user, P.request, 'Enviar una regularización');
    const r = await this.load(id);
    if (r.status !== 'BORRADOR') throw new ConflictException('Solo se envía una solicitud en borrador');
    if (!r.simulation) throw new ConflictException('La simulación es obligatoria antes de enviar');
    if (!r.supportDocumentId) throw new ConflictException('El respaldo documental es obligatorio antes de enviar');
    await this.prisma.$transaction(async (tx) => {
      await tx.payrollRegularization.update({ where: { id }, data: { status: 'PENDIENTE_N1', updatedAt: new Date() } });
      await this.audit(tx, r, 'ENVIO', user, { status: 'BORRADOR' }, { status: 'PENDIENTE_N1' }, null);
    });
    return this.state(id, user);
  }

  // ── Aprobación en dos niveles ────────────────────────────────────────────
  private async decisionReasons(r: Reg, user: AuthenticatedUser, approvals: Array<{ userId: string; level: number }>) {
    const level = r.status === 'PENDIENTE_N1' ? 1 : r.status === 'PENDIENTE_N2' ? 2 : null;
    if (!level) return ['La solicitud no está pendiente de aprobación'];
    const cfg = await this.prisma.regularizationLevel.findUniqueOrThrow({ where: { level } });
    const reasons: string[] = [];
    if (!hasPermission(actorOf(user), cfg.permissionCode)) reasons.push(`Requiere el permiso ${cfg.permissionCode} (${cfg.label})`);
    if (cfg.responsibleUserIds.length && !cfg.responsibleUserIds.includes(user.userId)) reasons.push(`Usted no es responsable designado del nivel ${level}`);
    const me = await this.identity.resolve({ userId: user.userId, email: user.email, employeeId: user.employeeId });
    if (!me.ruts.size) reasons.push('Su cuenta no tiene identidad (RUN) registrada');
    if (me.userIds.has(r.requestedByUserId) || me.emails.has(r.requestedBy.toLowerCase())) reasons.push('Usted solicitó esta regularización');
    if (approvals.some((a) => me.userIds.has(a.userId))) reasons.push('Usted ya decidió otro nivel de esta solicitud');
    try { await this.identity.assertNotOwnEmployees(user, [r.employeeId], 'x'); } catch { reasons.push('Usted es el colaborador regularizado'); }
    return reasons;
  }

  async decide(id: string, dto: DecisionDto, user: AuthenticatedUser) {
    const r = await this.load(id);
    const approvals = await this.prisma.payrollRegularizationApproval.findMany({ where: { solicitudId: id } });
    const reasons = await this.decisionReasons(r, user, approvals);
    if (r.status !== 'PENDIENTE_N1' && r.status !== 'PENDIENTE_N2') throw new ConflictException(reasons[0]);
    if (reasons.length) throw new ForbiddenException(`Segregación de funciones: ${reasons.join('; ')}`);
    const reject = dto.decision === 'RECHAZAR';
    if (reject && (dto.comment ?? '').trim().length < 10) throw new BadRequestException('El rechazo requiere un motivo (mínimo 10 caracteres)');
    const level = r.status === 'PENDIENTE_N1' ? 1 : 2;
    const next = reject ? 'RECHAZADA' : level === 1 ? 'PENDIENTE_N2' : 'APROBADA';
    await this.prisma.$transaction(async (tx) => {
      await tx.payrollRegularizationApproval.create({ data: { id: randomUUID(), solicitudId: id, level, decision: reject ? 'RECHAZADA' : 'APROBADA', comment: dto.comment?.trim() || null, userId: user.userId, userEmail: user.email } });
      await tx.payrollRegularization.update({ where: { id }, data: { status: next, updatedAt: new Date() } });
      await this.audit(tx, r, reject ? 'RECHAZO' : `APROBACION_N${level}`, user, { status: r.status }, { status: next }, dto.comment?.trim() || null);
    });
    return this.state(id, user);
  }

  async cancel(id: string, dto: ReasonDto, user: AuthenticatedUser) {
    this.require(user, P.request, 'Anular una regularización');
    const r = await this.load(id);
    if (!['BORRADOR', 'PENDIENTE_N1', 'PENDIENTE_N2', 'APROBADA'].includes(r.status)) throw new ConflictException('Una regularización ya aplicada no se anula');
    await this.prisma.$transaction(async (tx) => {
      await tx.payrollRegularization.update({ where: { id }, data: { status: 'ANULADA', updatedAt: new Date() } });
      await this.audit(tx, r, 'ANULACION', user, { status: r.status }, { status: 'ANULADA' }, dto.reason.trim());
    });
    return this.state(id, user);
  }

  // ── Aplicación: versión nueva del antecedente y retroactividad ───────────
  private async applyBlockers(r: Reg) {
    const out: string[] = [];
    const cur = await this.delegate(this.prisma, r.sourceType as SourceType).findUnique({ where: { id: r.sourceId } });
    if (!cur || cur.updatedAt.toISOString() !== r.sourceVersion) out.push('El antecedente cambió después de simular: anule y cree una solicitud nueva');
    const regs = await this.regulars(r.employeeId, this.range(r));
    const open = await this.prisma.payrollProcess.findMany({ where: { regularProcessId: { in: regs.map((x) => x.id) }, type: 'CORRECTION', status: { in: [...OPEN_CORRECTION] } }, select: { correctionNumber: true, status: true } });
    for (const c of open) out.push(c.status === 'APPROVED' ? `La Corrección N° ${c.correctionNumber} sigue abierta (Aprobada): debe cerrarse antes de aplicar` : `La Corrección N° ${c.correctionNumber} sigue abierta (${c.status === 'CALCULATED' ? 'Calculada' : 'Borrador'}): debe cerrarse o anularse antes de aplicar`);
    return out;
  }

  async apply(id: string, user: AuthenticatedUser) {
    this.require(user, P.request, 'Aplicar una regularización');
    const r = await this.load(id);
    if (r.status !== 'APROBADA') throw new ConflictException('Solo se aplica una regularización aprobada en sus dos niveles');
    const blockers = await this.applyBlockers(r);
    if (blockers.length) throw new ConflictException(blockers.join('; '));
    const type = r.sourceType as SourceType;
    const cfg = SOURCE[type];
    const { from, to } = this.range(r);
    const proposed = r.proposed as Record<string, unknown>;
    const startedAt = new Date();
    const regs = await this.regulars(r.employeeId, { from, to });
    const created = await this.prisma.$transaction(async (tx) => {
      // Bloqueo de la fila: dos aplicaciones simultáneas no pueden duplicar la versión nueva.
      const [fresh] = await tx.$queryRaw<Array<{ status: string }>>`select status from "regularizacion_solicitud" where id = ${id} for update`;
      if (fresh.status !== 'APROBADA') throw new ConflictException('La solicitud ya fue aplicada');
      const db = this.delegate(tx, type);
      const R = (await db.findUnique({ where: { id: r.sourceId } }))!;
      const rFrom = dayOf(R.effectiveFrom), rTo = R.effectiveTo ? dayOf(R.effectiveTo) : null;
      const parts = splitRange({ from: rFrom, to: rTo }, from, to);
      const { id: _i, createdAt: _c, updatedAt: _u, effectiveFrom: _f, effectiveTo: _t, status: rStatus, ...base } = R as Row & { createdAt: unknown };
      void _i; void _c; void _u; void _f; void _t;
      const openStatus = rStatus === 'FINISHED' ? 'ACTIVE' : rStatus;
      const statusFor = (end: Day | null) => (end ? 'FINISHED' : openStatus);
      const emit = (row: Row, op: 'CREATE' | 'UPDATE' | 'DELETE', since?: Date) => this.outbox.record(tx, { aggregateId: row.employeeId, sourceType: cfg.outbox as never, sourceTable: cfg.table, sourceId: row.id, operation: op, effectiveFrom: since && since < row.effectiveFrom ? since : row.effectiveFrom, effectiveTo: row.effectiveTo, version: row.updatedAt });
      const log = (rowId: string, action: string, before: unknown, after: unknown) => recordMaintainerAudit(tx, { entity: cfg.table, entityId: rowId, employeeId: R.employeeId, action, before, after, reason: `Regularización N° ${r.number}: ${r.reason}`.slice(0, 500), performedBy: user.email });
      const beforeR = { ...FIELDS[type](R), effectiveFrom: rFrom, effectiveTo: rTo, status: rStatus };
      let upd: Row;
      if (parts.head) upd = await db.update({ where: { id: R.id }, data: { effectiveTo: toDate(parts.head.to!), status: 'FINISHED' } });
      else upd = await db.update({ where: { id: R.id }, data: { status: 'REGULARIZED' } });
      await log(R.id, 'REGULARIZACION_ORIGEN', beforeR, { effectiveTo: upd.effectiveTo ? dayOf(upd.effectiveTo) : null, status: upd.status });
      await emit(upd, parts.head ? 'UPDATE' : 'DELETE', R.effectiveFrom);
      const extra = type === 'EMPLOYEE_AFP' && proposed.afpId ? await this.afp.rates(String(proposed.afpId), from).then((x) => ({ mandatoryContributionPct: x.mandatory?.value ?? null, afpCommissionPct: x.commission?.value ?? null })) : {};
      const N = await db.create({ data: { ...base, ...proposed, ...extra, effectiveFrom: toDate(parts.target.from), effectiveTo: lim(parts.target.to), status: statusFor(parts.target.to) } });
      await log(N.id, 'REGULARIZACION_VERSION', null, { ...FIELDS[type](N), effectiveFrom: from, effectiveTo: parts.target.to, origen: R.id });
      await emit(N, 'CREATE');
      const ids = [N.id];
      if (parts.tail) {
        const T = await db.create({ data: { ...base, effectiveFrom: toDate(parts.tail.from), effectiveTo: lim(parts.tail.to), status: statusFor(parts.tail.to) } });
        await log(T.id, 'REGULARIZACION_TRAMO', null, { ...FIELDS[type](T), effectiveFrom: parts.tail.from, effectiveTo: parts.tail.to, origen: R.id });
        await emit(T, 'CREATE');
        ids.push(T.id);
      }
      if (type === 'EMPLOYEE_AFP') {
        const afpLog = (afpId: string, action: string, b: unknown, a: unknown) => tx.employeeAfpAudit.create({ data: { id: randomUUID(), employeeAfpId: afpId, employeeId: R.employeeId, action, before: (b ?? undefined) as Prisma.InputJsonValue, after: (a ?? undefined) as Prisma.InputJsonValue, reason: `Regularización N° ${r.number}: ${r.reason}`.slice(0, 500), performedBy: user.email } });
        await afpLog(R.id, 'CORRECCION', beforeR, { status: upd.status, effectiveTo: upd.effectiveTo ? dayOf(upd.effectiveTo) : null });
        for (const n of ids) await afpLog(n, 'ALTA', null, { origen: R.id, regularizacion: r.number });
      }
      await tx.payrollRegularization.update({ where: { id }, data: { status: 'APLICADA', appliedAt: new Date(), appliedBy: user.email, newRecordIds: ids, updatedAt: new Date() } });
      await this.audit(tx, r, 'APLICACION', user, beforeR, { versiones: ids, periodo: { from, to } }, null);
      // Impactos externos: GPR no genera estas declaraciones; quedan como control obligatorio.
      const sim = (r.simulation as { periods: Array<{ period: string; regularProcessId: string; lineas: Array<{ concepto: string }>; propuesto: { impuestoUnico: number }; oficial: { impuestoUnico: number } }> }).periods;
      const impact = (period: string, kind: string, reference: string) => tx.payrollRegularizationImpact.create({ data: { id: randomUUID(), solicitudId: id, period, kind, reference } });
      for (const p of sim) {
        await impact(p.period, 'DECLARACION_PREVISIONAL', 'Revisar declaración y pago previsional del período');
        if (p.propuesto.impuestoUnico !== p.oficial.impuestoUnico) await impact(p.period, 'DECLARACION_TRIBUTARIA', 'Revisar impuesto único declarado y certificados anuales');
        if (type === 'PENSION_SAVING') await impact(p.period, 'INSTITUCION_APV', 'Revisar mandato y certificación ante la institución');
        const resultIds = (await tx.payrollResult.findMany({ where: { employeeId: r.employeeId, process: { OR: [{ id: p.regularProcessId }, { regularProcessId: p.regularProcessId }] } }, select: { id: true } })).map((x) => x.id);
        const docs = await tx.employeeDocument.findMany({ where: { employeeId: r.employeeId, isSimulation: false, payrollResultId: { in: resultIds } }, select: { number: true, title: true } });
        for (const d of docs) await impact(p.period, 'DOCUMENTO_EMITIDO', `${d.number} · ${d.title}`.slice(0, 200));
      }
      return ids;
    }).catch((e) => { if (e instanceof ConflictException || e instanceof BadRequestException) throw e; return rethrowAsHttpError(e); });
    // Integración: el antecedente corregido genera la retroactividad; si falla, reintenta la cola automática.
    try { await this.processor.processAggregate('EMPLOYEE', r.employeeId, true); }
    catch (e) { this.log.error(`Integración de la regularización ${id}: ${(e as Error).message}`); }
    const retro = await this.prisma.integrationRetroactivity.findMany({ where: { employeeId: r.employeeId, processId: { in: regs.map((x) => x.id) }, status: 'PENDING_CORRECTION', createdAt: { gte: startedAt } }, select: { id: true } });
    await this.prisma.payrollRegularization.update({ where: { id }, data: { retroactivityIds: retro.map((x) => x.id), updatedAt: new Date() } });
    await this.audit(this.prisma, r, 'RETROACTIVIDAD', user, null, { versiones: created, retroactividades: retro.length }, null);
    return this.state(id, user);
  }

  /** Crea una corrección NUEVA por cada nómina afectada y le incorpora al colaborador. */
  async createCorrections(id: string, user: AuthenticatedUser) {
    this.require(user, P.request, 'Generar la corrección');
    const r = await this.load(id);
    if (r.status !== 'APLICADA') throw new ConflictException('La corrección se genera una vez aplicada la regularización');
    const regs = await this.regulars(r.employeeId, this.range(r));
    const open = await this.prisma.payrollProcess.findMany({ where: { regularProcessId: { in: regs.map((x) => x.id) }, type: 'CORRECTION', status: { in: [...OPEN_CORRECTION] } }, select: { id: true } });
    if (open.length) throw new ConflictException('Ya hay una corrección abierta en una nómina afectada: ciérrela antes de generar la nueva, para no mezclar ejecuciones');
    // Un período sin diferencia no origina corrección: no hay nada que pagar ni recuperar.
    const sim = (r.simulation as { periods: Array<{ regularProcessId: string; lineas: unknown[] }> }).periods;
    const conDiferencia = regs.filter((reg) => (sim.find((p) => p.regularProcessId === reg.id)?.lineas.length ?? 1) > 0);
    const sinDiferencia = regs.filter((reg) => !conDiferencia.includes(reg));
    for (const reg of conDiferencia) {
      const c = await this.wizard.create({ payrollPeriodId: reg.payrollPeriodId, legalEntityId: reg.legalEntityId, laborRegimeId: reg.laborRegimeId, reason: `Regularización N° ${r.number}: ${r.reason}`.slice(0, 500) }, user);
      await this.wizard.addEmployees(c.id, { employeeIds: [r.employeeId] }, user);
      await this.prisma.payrollRegularizationCorrection.create({ data: { id: randomUUID(), solicitudId: id, regularProcessId: reg.id, correctionProcessId: c.id, period: reg.period } });
    }
    await this.prisma.$transaction(async (tx) => {
      const status = conDiferencia.length ? 'EN_CORRECCION' : 'EN_CONCILIACION';
      if (sinDiferencia.length && r.retroactivityIds.length) await tx.integrationRetroactivity.updateMany({ where: { id: { in: r.retroactivityIds }, processId: { in: sinDiferencia.map((x) => x.id) }, status: 'PENDING_CORRECTION' }, data: { status: 'SIN_DIFERENCIA' } });
      await tx.payrollRegularization.update({ where: { id }, data: { status, updatedAt: new Date() } });
      await this.audit(tx, r, 'CORRECCION_GENERADA', user, { status: 'APLICADA' }, { status, nominas: conDiferencia.map((x) => x.period), sinDiferencia: sinDiferencia.map((x) => x.period) }, null);
    });
    return this.state(id, user);
  }

  // ── Conciliación e impactos ──────────────────────────────────────────────
  async resolveImpact(id: string, impactId: string, dto: ImpactDto, user: AuthenticatedUser) {
    this.require(user, P.reconcile, 'Gestionar impactos');
    const r = await this.load(id);
    const i = await this.prisma.payrollRegularizationImpact.findFirst({ where: { id: impactId, solicitudId: id } });
    if (!i) throw new NotFoundException('Impacto no encontrado');
    if (r.status === 'CONCILIADA') throw new ConflictException('La regularización ya está conciliada');
    await this.prisma.$transaction(async (tx) => {
      await tx.payrollRegularizationImpact.update({ where: { id: impactId }, data: { status: dto.status, note: dto.note.trim(), resolvedBy: user.email, resolvedAt: new Date() } });
      await this.audit(tx, r, 'IMPACTO', user, { kind: i.kind, status: i.status }, { kind: i.kind, status: dto.status }, dto.note.trim());
    });
    return this.state(id, user);
  }

  /** Corte de conciliación por corrección. Concluye solo sin pendientes, sin excedentes y con los impactos atendidos. */
  async reconcile(id: string, user: AuthenticatedUser) {
    this.require(user, P.reconcile, 'Conciliar');
    const r = await this.load(id);
    if (r.status !== 'EN_CORRECCION' && r.status !== 'EN_CONCILIACION') throw new ConflictException('La solicitud no está en etapa de conciliación');
    const links = await this.prisma.payrollRegularizationCorrection.findMany({ where: { solicitudId: id } });
    const processes = await this.prisma.payrollProcess.findMany({ where: { id: { in: links.map((l) => l.correctionProcessId) } }, select: { id: true, status: true, correctionNumber: true } });
    const pending = processes.filter((p) => p.status !== 'CLOSED');
    if (pending.length) throw new ConflictException(`Faltan por cerrar: ${pending.map((p) => `Corrección N° ${p.correctionNumber}`).join(', ')}`);
    const results = await this.prisma.payrollResult.findMany({
      where: { employeeId: r.employeeId, processId: { in: links.map((l) => l.correctionProcessId) }, isCurrent: true },
      include: { paymentInstructions: { select: { status: true, amount: true, confirmedAmount: true } }, receivable: { select: { amount: true, status: true } } },
    });
    const cuts = links.map((l) => {
      const rs = results.filter((x) => x.processId === l.correctionProcessId);
      const diff = rs.reduce((t, x) => t + Number(x.netAmount), 0);
      const pagos = rs.flatMap((x) => x.paymentInstructions.map((p) => ({ status: p.status, amount: Number(p.amount), confirmed: num(p.confirmedAmount) })));
      const receivable = rs.reduce((t, x) => t + (x.receivable && x.receivable.status === 'PENDING' ? Number(x.receivable.amount) : 0), 0);
      return { link: l, ...reconcileAmounts(diff, pagos, receivable) };
    });
    const impacts = await this.prisma.payrollRegularizationImpact.count({ where: { solicitudId: id, status: 'PENDIENTE' } });
    const settled = cuts.every((c) => c.pendientePago === 0 && c.pendienteRecuperacion === 0 && c.excedente === 0) && impacts === 0;
    const next = settled ? 'CONCILIADA' : 'EN_CONCILIACION';
    await this.prisma.$transaction(async (tx) => {
      for (const c of cuts) await tx.payrollRegularizationReconciliation.create({ data: { id: randomUUID(), solicitudId: id, correctionProcessId: c.link.correctionProcessId, period: c.link.period, diferenciaRemuneracion: c.diferenciaRemuneracion, pagado: c.pagado, enProceso: c.enProceso, pendientePago: c.pendientePago, pendienteRecuperacion: c.pendienteRecuperacion, excedente: c.excedente, performedBy: user.email } });
      if (r.status !== next) await tx.payrollRegularization.update({ where: { id }, data: { status: next, updatedAt: new Date() } });
      await this.audit(tx, r, 'CONCILIACION', user, { status: r.status }, { status: next, impactosPendientes: impacts, cortes: cuts.map(({ link, ...x }) => ({ periodo: link.period, ...x })) }, null);
    });
    return this.state(id, user);
  }

  /** Documentos del expediente elegibles como respaldo. */
  async supportOptions(id: string, user: AuthenticatedUser) {
    this.require(user, P.request, 'Consultar respaldos');
    const r = await this.load(id);
    return this.prisma.employeeDocument.findMany({ where: { employeeId: r.employeeId, isSimulation: false }, select: { id: true, number: true, title: true }, orderBy: { createdAt: 'desc' }, take: 100 });
  }
}
